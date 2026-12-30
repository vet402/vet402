// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-seller-attestation.test.ts
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { NextRequest } from "next/server";
import { jcsSerialize } from "@/lib/signing/jcs";
import {
  resetResponseSigningCacheForTests,
} from "@/lib/signing/response-signature";
import { verifiedEmptyAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import { aggregateProtectEvidence, type ProtectEvidence } from "@/lib/protect/evidence";
import { protectEvidencePublicV1 } from "@/lib/seller-attestation/protect-evidence-public";
import { attachSignatureEnvelope } from "@/lib/seller-attestation/signature-envelope";
import { parseSellerAttestationOrigin } from "@/lib/seller-attestation/origin";
import { buildRevokedAttestationsDocument } from "@/lib/seller-attestation/revocation-list";
import {
  sellerAttestationPaidPlanFrequencyEnabled,
  sellerAttestationApiEnabled,
  sellerAttestationTtlSeconds,
  SELLER_ATTESTATION_TTL_SECONDS,
} from "@/lib/seller-attestation/config";
import { SELLER_ATTESTATION_SIGNING_UNAVAILABLE_MESSAGE } from "@/lib/seller-attestation/unavailable";
import { checkEndpoint, type McpDeps } from "@/lib/mcp/tools";
import { checkEndpointOutput } from "@/lib/mcp/schemas";
import { buildSellerBoard } from "@/lib/sellers/board";
import { SELLER_ATTESTATION_JUDGMENT_MODULES } from "@/lib/seller-attestation/neutrality";
import { fakeDns } from "./helpers/offline-net";

// 名前引きを固定する（外の DNS に頼らない）。
after(fakeDns());

const ROOT = process.cwd();

function installTestSigningKey(): void {
  const { privateKey } = generateKeyPairSync("ed25519");
  process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  resetResponseSigningCacheForTests();
}

function resolveModule(spec: string): string {
  const base = join(ROOT, "src", spec.replace(/^@\//, "").replace(/^src\//, ""));
  for (const cand of [`${base}.ts`, `${base}.tsx`]) {
    if (existsSync(cand)) return cand;
  }
  throw new Error(`missing ${spec}`);
}

test("protectEvidencePublicV1 drops ranking-only fields from aggregateProtectEvidence", () => {
  const evidence: ProtectEvidence = {
    status: "qualified",
    count_bucket: "3-9",
    resolved_30d: 5,
    distinct_payers_30d: 4,
    pass_30d: 4,
    fail_30d: 1,
    pass_rate_30d: 0.8,
    wilson_lower_bound: 0.5,
    fail_breakdown: {
      equivocation: 0,
      body_reveal: 1,
      zktls_mismatch: 0,
      undecryptable: 0,
      declaration_mismatch: 0,
      other: 0,
    },
    blend_weight: 0.09,
    blend_applied: true,
    last_decided_at: "2026-12-01T00:00:00.000Z",
    protect_adjusted_lower_bound: 0.77,
    w_p: 0.09,
  };
  const pub = protectEvidencePublicV1(evidence);
  assert.equal("w_p" in pub, false);
  assert.equal("protect_adjusted_lower_bound" in pub, false);
  assert.equal(pub.count_bucket, "3-9");
});

test("signature_envelope signs JCS bytes with signature field excluded", async () => {
  installTestSigningKey();
  const body = { type: "seller_attestation.v1" as const, attestation_id: "att_test1234567890ab", origin: "seller.example" };
  const issuedAt = new Date("2026-12-19T00:00:00.000Z");
  const expiresAt = new Date("2026-12-26T00:00:00.000Z");
  const signed = attachSignatureEnvelope(body, { issuedAt, expiresAt });
  assert.ok(signed);
  const { signature: _s, ...envelopeNoSig } = signed.signature_envelope;
  const payload = { ...body, signature_envelope: envelopeNoSig };
  const bytes = Buffer.from(jcsSerialize(payload), "utf8");
  const sigHex = signed.signature_envelope.signature.slice(2);
  const sig = Buffer.from(sigHex, "hex");
  const { getResponseSigningJwks } = await import("@/lib/signing/response-signature");
  const jwk = getResponseSigningJwks().keys[0];
  assert.ok(jwk);
  const pubKey = createPublicKey({ key: jwk, format: "jwk" });
  assert.equal(verify(null, bytes, pubKey, sig), true);
});

test("parseSellerAttestationOrigin accepts hostname and https URL", () => {
  assert.deepEqual(parseSellerAttestationOrigin("seller.example"), { origin: "seller.example", host: "seller.example" });
  const u = parseSellerAttestationOrigin("https://Seller.Example/path");
  assert.ok(u);
  assert.equal(u.host, "seller.example");
  assert.equal(u.origin, "https://seller.example");
  assert.equal(parseSellerAttestationOrigin("http://seller.example/"), null);
});

test("revoked attestations document is signed and cached-friendly shape", () => {
  installTestSigningKey();
  const doc = buildRevokedAttestationsDocument({
    ...process.env,
    VET402_REVOKED_ATTESTATION_IDS: "att_revoked1234567890abcd",
  });
  assert.ok(doc);
  assert.equal(doc.type, "vet402_revoked_attestations.v1");
  assert.deepEqual(doc.revoked_attestation_ids, ["att_revoked1234567890abcd"]);
  assert.match(doc.signature_envelope.signature, /^0x[0-9a-fA-F]{128}$/);
});

test("neutrality: judgment modules do not import seller-plan", () => {
  for (const mod of SELLER_ATTESTATION_JUDGMENT_MODULES) {
    const file = resolveModule(mod);
    const src = readFileSync(file, "utf8");
    assert.equal(/seller-plan/.test(src), false, `${mod} must not reference seller-plan`);
  }
});

test("paid-plan frequency flag defaults off (does not change judgment paths)", () => {
  const prev = process.env.SELLER_ATTESTATION_PAID_PLAN_FREQUENCY_ENABLED;
  delete process.env.SELLER_ATTESTATION_PAID_PLAN_FREQUENCY_ENABLED;
  assert.equal(sellerAttestationPaidPlanFrequencyEnabled(), false);
  const e = aggregateProtectEvidence({
    rows: [],
    payerByUnitKey: new Map(),
    observedAt: new Date("2026-12-19T00:00:00.000Z"),
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
  });
  process.env.SELLER_ATTESTATION_PAID_PLAN_FREQUENCY_ENABLED = "true";
  assert.equal(sellerAttestationPaidPlanFrequencyEnabled(), true);
  const e2 = aggregateProtectEvidence({
    rows: [],
    payerByUnitKey: new Map(),
    observedAt: new Date("2026-12-19T00:00:00.000Z"),
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
  });
  assert.deepEqual(e, e2);
  if (prev === undefined) delete process.env.SELLER_ATTESTATION_PAID_PLAN_FREQUENCY_ENABLED;
  else process.env.SELLER_ATTESTATION_PAID_PLAN_FREQUENCY_ENABLED = prev;
});

test("GET /api/v1/seller-attestation returns seller_attestation.v1 when signing key is set", async () => {
  installTestSigningKey();
  process.env.SELLER_ATTESTATION_API_ENABLED = "true";
  const { GET } = await import("@/app/api/v1/seller-attestation/route");
  const req = new NextRequest("http://localhost/api/v1/seller-attestation?origin=seller.example");
  const res = await GET(req);
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    type: string;
    signature_envelope: { signature: string; issued_at: string; expires_at: string };
  };
  assert.equal(body.type, "seller_attestation.v1");
  assert.match(body.signature_envelope.signature, /^0x[0-9a-fA-F]{128}$/);
  const issued = Date.parse(body.signature_envelope.issued_at);
  const expires = Date.parse(body.signature_envelope.expires_at);
  const ttlSec = (expires - issued) / 1000;
  assert.ok(ttlSec > 0 && ttlSec <= SELLER_ATTESTATION_TTL_SECONDS + 2);
});

test("GET /.well-known/vet402-revoked-attestations.json uses max-age=300", async () => {
  installTestSigningKey();
  const { GET } = await import("@/app/.well-known/vet402-revoked-attestations.json/route");
  const res = await GET();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=300");
});

test("seller attestation API defaults off without touching payment modules", () => {
  const prev = process.env.SELLER_ATTESTATION_API_ENABLED;
  delete process.env.SELLER_ATTESTATION_API_ENABLED;
  assert.equal(sellerAttestationApiEnabled(), false);
  if (prev === undefined) delete process.env.SELLER_ATTESTATION_API_ENABLED;
  else process.env.SELLER_ATTESTATION_API_ENABLED = prev;
  const l1 = readFileSync(join(ROOT, "src/lib/observatory/l1-runner.ts"), "utf8");
  assert.equal(l1.includes("seller-attestation"), false);
  assert.equal(l1.includes("seller_attestation"), false);
});

test("public JSON schemas exist for seller_attestation.v1 and protect_evidence.v1", () => {
  assert.ok(existsSync(join(ROOT, "public/schemas/seller_attestation.v1.json")));
  assert.ok(existsSync(join(ROOT, "public/schemas/protect_evidence.v1.json")));
});

test("PLAN_2.1.0_candidates registers P2-3", () => {
  const plan = readFileSync(join(ROOT, "docs/PLAN_2.1.0_candidates.md"), "utf8");
  assert.match(plan, /P2-3/);
  assert.match(plan, /seller_attestation\.v1/);
});

test("sellerAttestationTtlSeconds shortens cadence only when paid frequency flag is on", () => {
  const prev = process.env.SELLER_ATTESTATION_PAID_PLAN_FREQUENCY_ENABLED;
  delete process.env.SELLER_ATTESTATION_PAID_PLAN_FREQUENCY_ENABLED;
  assert.equal(sellerAttestationTtlSeconds(), SELLER_ATTESTATION_TTL_SECONDS);
  process.env.SELLER_ATTESTATION_PAID_PLAN_FREQUENCY_ENABLED = "true";
  assert.equal(sellerAttestationTtlSeconds(), 24 * 60 * 60);
  if (prev === undefined) delete process.env.SELLER_ATTESTATION_PAID_PLAN_FREQUENCY_ENABLED;
  else process.env.SELLER_ATTESTATION_PAID_PLAN_FREQUENCY_ENABLED = prev;
});

test("buildSellerAttestation path does not reference seller-plan", () => {
  const src = readFileSync(join(ROOT, "src/lib/seller-attestation/build.ts"), "utf8");
  assert.equal(/seller-plan/.test(src), false);
});

const FETCHED = "2026-12-12T00:00:00.000Z";

function mcpDepsForCheckEndpoint(): McpDeps {
  return {
    resolve: async () => {
      throw new Error("unused");
    },
    decide: async () => {
      throw new Error("unused");
    },
    l1Purchases: async () => [],
    sellerPage: {
      board: async () => buildSellerBoard([], [], FETCHED),
      detail: async () => null,
      purchasedHosts: async () => [],
      otherChains: async () => null,
    },
    hostExtras: async () => ({ fetchedAt: FETCHED, listings: [], purchases: [] }),
    findAlternatives: async () => ({ fetchedAt: FETCHED, listings: [] }),
    findUntested: async () => [],
  };
}

test("check_my_x402_endpoint omits seller_attestation when API flag is off (main-shaped JSON)", async () => {
  const prev = process.env.SELLER_ATTESTATION_API_ENABLED;
  process.env.SELLER_ATTESTATION_API_ENABLED = "false";
  const out = await checkEndpoint(mcpDepsForCheckEndpoint(), { url: "https://seller.example/path" });
  if (prev === undefined) delete process.env.SELLER_ATTESTATION_API_ENABLED;
  else process.env.SELLER_ATTESTATION_API_ENABLED = prev;
  assert.notEqual(out, "invalid_host");
  assert.equal("seller_attestation" in (out as object), false);
  const parsed = checkEndpointOutput.safeParse(out);
  assert.equal(parsed.success, true, parsed.success ? "" : parsed.error.message);
});

test("check_my_x402_endpoint includes seller_attestation when API flag is on and signing key is set", async () => {
  installTestSigningKey();
  const prev = process.env.SELLER_ATTESTATION_API_ENABLED;
  process.env.SELLER_ATTESTATION_API_ENABLED = "true";
  const out = await checkEndpoint(mcpDepsForCheckEndpoint(), { url: "https://seller.example/path" });
  if (prev === undefined) delete process.env.SELLER_ATTESTATION_API_ENABLED;
  else process.env.SELLER_ATTESTATION_API_ENABLED = prev;
  assert.notEqual(out, "invalid_host");
  if (out === "invalid_host") return;
  assert.equal(out.seller_attestation?.type, "seller_attestation.v1");
  assert.match(out.seller_attestation?.signature_envelope.signature ?? "", /^0x[0-9a-fA-F]{128}$/);
  const parsed = checkEndpointOutput.safeParse(out);
  assert.equal(parsed.success, true, parsed.success ? "" : parsed.error.message);
});

test("check_my_x402_endpoint surfaces signing_unavailable like REST when API is on without a key", async () => {
  const prevKey = process.env.VET402_RESPONSE_SIGNING_KEY;
  const prevApi = process.env.SELLER_ATTESTATION_API_ENABLED;
  delete process.env.VET402_RESPONSE_SIGNING_KEY;
  resetResponseSigningCacheForTests();
  process.env.SELLER_ATTESTATION_API_ENABLED = "true";
  const out = await checkEndpoint(mcpDepsForCheckEndpoint(), { url: "https://seller.example/path" });
  if (prevKey === undefined) delete process.env.VET402_RESPONSE_SIGNING_KEY;
  else process.env.VET402_RESPONSE_SIGNING_KEY = prevKey;
  if (prevApi === undefined) delete process.env.SELLER_ATTESTATION_API_ENABLED;
  else process.env.SELLER_ATTESTATION_API_ENABLED = prevApi;
  assert.notEqual(out, "invalid_host");
  if (out === "invalid_host") return;
  assert.equal(out.seller_attestation, null);
  assert.equal(out.seller_attestation_unavailable, "signing_unavailable");
  assert.ok(out.notes.includes(SELLER_ATTESTATION_SIGNING_UNAVAILABLE_MESSAGE));
});