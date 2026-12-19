// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-mandate-review.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildMinimalExactMandate,
  buildZkRangeMandate,
  mandateTestAccount,
  signMandateV1,
} from "@/lib/mandate/test-build";
import { verifyMandate } from "@/lib/mandate/verify";
import {
  allowedOriginsHashForTargetOrigin,
  mandateEip712Digest,
  minimalBudgetCommitment,
  recoverMandateSigner,
} from "@/lib/mandate/eip712";
import type { VerifyMandateResponse } from "@/lib/mandate/types";
import {
  clearMandateRevocationCacheForTests,
  mandateRevocationCacheSizeForTests,
  setMandateRevocationClockForTests,
  setMandateRevocationFetcherForTests,
  setMandateRevocationListVerifierForTests,
} from "@/lib/mandate/revocation";
import {
  clearMandateNonceStoreForTests,
  createMemoryMandateNonceStore,
  createPgMandateNonceStore,
  setMandateNonceStoreForTests,
} from "@/lib/mandate/nonce-store";
import { setMandateIssuerVerifierForTests } from "@/lib/mandate/issuer";

function assertVerified(
  out: VerifyMandateResponse | { error: "invalid_input" },
): asserts out is VerifyMandateResponse {
  assert.equal("error" in out, false);
}

const emptyRevocations = async () => ({
  type: "vet402_mandate_revocations.v1" as const,
  revoked_nonces: [] as string[],
});

afterEach(() => {
  setMandateRevocationFetcherForTests(null);
  setMandateRevocationListVerifierForTests(null);
  setMandateRevocationClockForTests(null);
  clearMandateRevocationCacheForTests();
  setMandateIssuerVerifierForTests(null);
  setMandateNonceStoreForTests(null);
  clearMandateNonceStoreForTests();
  void import("@/lib/mandate/zk").then(({ setMandateZkRangeVerifierForTests }) => {
    setMandateZkRangeVerifierForTests(null);
  });
});

test("review high1: delegate self-signature is not mandate_valid", async () => {
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateRevocationListVerifierForTests(async () => true);
  const account = mandateTestAccount();
  const nonce = `0x${"11".repeat(32)}` as const;
  const targetOrigin = "https://seller.example";
  const selfSigned = await signMandateV1(
    {
      type: "mandate.v1",
      adapter_kind: "ap2_intent_v0",
      chain_id: "eip155:8453",
      nonce,
      principal_commitment: `0x${"22".repeat(32)}`,
      delegate_agent: `0x${account.address.slice(2).toLowerCase()}`,
      disclosure_mode: "minimal",
      proof_system: "none",
      budget_commitment: minimalBudgetCommitment(nonce, `0x${"ab".repeat(32)}`, 500_000n),
      zk_proof_hex: null,
      allowed_origins_hash: allowedOriginsHashForTargetOrigin(targetOrigin),
      requires_refundability: true,
      revocation_source: {
        kind: "https_signed_list",
        locator: "https://issuer.example/mandate-revocations.json",
      },
      issued_at: "2026-01-01T00:00:00.000Z",
      expires_at: "2027-01-01T00:00:00.000Z",
    },
    account,
  );
  const out = await verifyMandate(
    {
      mandate: selfSigned,
      requested_amount_base: "500000",
      target_origin: targetOrigin,
    },
    { revocationFetcher: emptyRevocations },
  );
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.notEqual(out.reason_code, "mandate_valid");
});

test("review high2: plaintext-cap groth16 stub proof is not mandate_valid", async () => {
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateIssuerVerifierForTests(async () => true);
  const maxAmountBase = 1_000_000n;
  const mandate = await buildZkRangeMandate({ maxAmountBase });
  const plaintextCapProof = `0x${maxAmountBase.toString(16).padStart(64, "0")}${"00".repeat(32)}`;
  const withPlaintextCap = { ...mandate, zk_proof_hex: plaintextCapProof };
  const out = await verifyMandate(
    {
      mandate: withPlaintextCap,
      requested_amount_base: "1",
      target_origin: "https://seller.example",
    },
    { revocationFetcher: emptyRevocations },
  );
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.notEqual(out.reason_code, "mandate_valid");
});

test("review high2: verify.ts does not export the plaintext-cap proof encoder", async () => {
  const verifyExports = await import("@/lib/mandate/verify");
  assert.equal("encodeGroth16RangeProofStub" in verifyExports, false);
});

test("review mid3: allowed_origins_hash null rejects every origin", async () => {
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateIssuerVerifierForTests(async () => true);
  const account = mandateTestAccount();
  const { mandateTestDelegateAccount } = await import("@/lib/mandate/test-build");
  const nonce = `0x${"11".repeat(32)}` as const;
  const mandate = await signMandateV1(
    {
      type: "mandate.v1",
      adapter_kind: "ap2_intent_v0",
      chain_id: "eip155:8453",
      nonce,
      principal_commitment: `0x${"22".repeat(32)}`,
      delegate_agent: `0x${mandateTestDelegateAccount().address.slice(2).toLowerCase()}`,
      disclosure_mode: "minimal",
      proof_system: "none",
      budget_commitment: minimalBudgetCommitment(nonce, `0x${"ab".repeat(32)}`, 10n),
      zk_proof_hex: null,
      allowed_origins_hash: null,
      requires_refundability: true,
      revocation_source: {
        kind: "https_signed_list",
        locator: "https://issuer.example/mandate-revocations.json",
      },
      issued_at: "2026-01-01T00:00:00.000Z",
      expires_at: "2027-01-01T00:00:00.000Z",
    },
    account,
  );
  const out = await verifyMandate(
    {
      mandate,
      requested_amount_base: "10",
      target_origin: "https://other.example",
    },
    { revocationFetcher: emptyRevocations },
  );
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.equal(out.origin_allowed, false);
  assert.equal(out.reason_code, "mandate_origin_disallowed");
});

test("review mid4: unsigned https_signed_list is not mandate_valid", async () => {
  setMandateIssuerVerifierForTests(async () => true);
  const mandate = await buildMinimalExactMandate({ amountBase: 10n });
  const unsigned = async () => ({ revoked_nonces: [] as string[] });
  setMandateRevocationFetcherForTests(unsigned as never);
  const out = await verifyMandate(
    {
      mandate,
      requested_amount_base: "10",
      target_origin: "https://seller.example",
    },
    { revocationFetcher: unsigned as never },
  );
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.notEqual(out.reason_code, "mandate_valid");
});

test("review r6 low1: verifying the same mandate twice does not mark the nonce reused", async () => {
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateIssuerVerifierForTests(async () => true);
  setMandateNonceStoreForTests(createMemoryMandateNonceStore());
  const { setMandateZkRangeVerifierForTests } = await import("@/lib/mandate/zk");
  setMandateZkRangeVerifierForTests(async () => ({ ok: true, within_budget: true }));
  const zkMandate = await buildZkRangeMandate({ maxAmountBase: 10n });
  const zkReq = {
    mandate: zkMandate,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  };
  const first = await verifyMandate(zkReq, { revocationFetcher: emptyRevocations });
  const second = await verifyMandate(zkReq, { revocationFetcher: emptyRevocations });
  setMandateZkRangeVerifierForTests(null);
  assertVerified(first);
  assertVerified(second);
  assert.equal(first.valid, true);
  assert.equal(first.reason_code, "mandate_valid");
  assert.notEqual(second.reason_code, "mandate_nonce_reused");
  assert.equal(second.valid, true);
  assert.equal(second.reason_code, "mandate_valid");
});

test("review mid5: second use of the same nonce is rejected", async () => {
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateIssuerVerifierForTests(async () => true);
  setMandateNonceStoreForTests(createMemoryMandateNonceStore());
  const mandate = await buildMinimalExactMandate({ amountBase: 10n });
  const req = {
    mandate,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  };
  const { setMandateZkRangeVerifierForTests } = await import("@/lib/mandate/zk");
  setMandateZkRangeVerifierForTests(async () => ({ ok: true, within_budget: true }));
  const zkMandate = await buildZkRangeMandate({ maxAmountBase: 10n });
  const zkReq = {
    mandate: zkMandate,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  };
  const { consumeMandateNonce } = await import("@/lib/mandate/nonce-store");
  const first = await verifyMandate(zkReq, { revocationFetcher: emptyRevocations });
  assert.equal(await consumeMandateNonce(zkMandate.chain_id, zkMandate.nonce), "fresh");
  const second = await verifyMandate(zkReq, { revocationFetcher: emptyRevocations });
  setMandateZkRangeVerifierForTests(null);
  assertVerified(first);
  assertVerified(second);
  assert.equal(first.valid, true);
  assert.equal(first.reason_code, "mandate_valid");
  assert.equal(second.valid, false);
  assert.notEqual(second.reason_code, "mandate_valid");
});

test("review mid5: memory nonce store accepts a nonce once", async () => {
  const store = createMemoryMandateNonceStore();
  assert.equal(await store.consume("eip155:8453", `0x${"ab".repeat(32)}`), true);
  assert.equal(await store.consume("eip155:8453", `0x${"ab".repeat(32)}`), false);
});

test("review mid5: pg nonce store SQL records a nonce once", async () => {
  const seen = new Set<string>();
  const db = {
    execute: async (q: { queryChunks?: unknown } | unknown) => {
      const text = JSON.stringify(q);
      const keyMatch = text.match(/0x[0-9a-f]{64}/i);
      const chainMatch = text.match(/eip155:[0-9]+/);
      const key = `${chainMatch?.[0] ?? ""}:${(keyMatch?.[0] ?? "").toLowerCase()}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ nonce: keyMatch?.[0] ?? "inserted" }];
    },
  };
  const store = createPgMandateNonceStore(db);
  const nonce = `0x${"cd".repeat(32)}`;
  assert.equal(await store.consume("eip155:8453", nonce), true);
  assert.equal(await store.consume("eip155:8453", nonce), false);
});

test("review mid5: migration adds mandate_used_nonces without applying it", () => {
  const sql = readFileSync(join(process.cwd(), "scripts/sql/2026-12-20-mandate-used-nonces.sql"), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS mandate_used_nonces/);
  assert.match(sql, /PRIMARY KEY \(chain_id, nonce\)/);
});

test("review mid6: expired revocation cache is refetched", async () => {
  setMandateIssuerVerifierForTests(async () => true);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateNonceStoreForTests(createMemoryMandateNonceStore());
  let fetches = 0;
  const fetcher = async () => {
    fetches += 1;
    return emptyRevocations();
  };
  setMandateRevocationFetcherForTests(fetcher);
  let now = Date.parse("2026-06-01T00:00:00.000Z");
  setMandateRevocationClockForTests(() => now);
  const mandate = await buildMinimalExactMandate({
    amountBase: 10n,
    nonce: `0x${"aa".repeat(32)}`,
  });
  const req = {
    mandate,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  };
  const first = await verifyMandate(req, { revocationFetcher: fetcher, now: new Date(now) });
  assertVerified(first);
  assert.equal(fetches, 1);
  now += 61_000;
  const mandate2 = await buildMinimalExactMandate({
    amountBase: 10n,
    nonce: `0x${"bb".repeat(32)}`,
    revocationLocator: "https://issuer.example/mandate-revocations.json",
  });
  const second = await verifyMandate(
    {
      mandate: mandate2,
      requested_amount_base: "10",
      target_origin: "https://seller.example",
    },
    { revocationFetcher: fetcher, now: new Date(now) },
  );
  assertVerified(second);
  assert.equal(fetches, 2);
});

test("review mid6: expired cache entries for other locators are dropped", async () => {
  setMandateIssuerVerifierForTests(async () => true);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateNonceStoreForTests(createMemoryMandateNonceStore());
  const fetcher = async () => emptyRevocations();
  setMandateRevocationFetcherForTests(fetcher);
  let now = Date.parse("2026-06-01T00:00:00.000Z");
  setMandateRevocationClockForTests(() => now);
  const a = await buildMinimalExactMandate({
    amountBase: 10n,
    nonce: `0x${"01".repeat(32)}`,
    revocationLocator: "https://issuer.example/r/1",
  });
  const b = await buildMinimalExactMandate({
    amountBase: 10n,
    nonce: `0x${"02".repeat(32)}`,
    revocationLocator: "https://issuer.example/r/2",
  });
  await verifyMandate(
    { mandate: a, requested_amount_base: "10", target_origin: "https://seller.example" },
    { revocationFetcher: fetcher, now: new Date(now) },
  );
  await verifyMandate(
    { mandate: b, requested_amount_base: "10", target_origin: "https://seller.example" },
    { revocationFetcher: fetcher, now: new Date(now) },
  );
  assert.equal(mandateRevocationCacheSizeForTests(), 2);
  now += 61_000;
  const c = await buildMinimalExactMandate({
    amountBase: 10n,
    nonce: `0x${"03".repeat(32)}`,
    revocationLocator: "https://issuer.example/r/3",
  });
  await verifyMandate(
    { mandate: c, requested_amount_base: "10", target_origin: "https://seller.example" },
    { revocationFetcher: fetcher, now: new Date(now) },
  );
  assert.equal(mandateRevocationCacheSizeForTests(), 1);
});

test("review low7: zk over cap returns mandate_zk_proof_invalid until a real verifier exists", async () => {
  // Until a real verifier exists, over-cap zk_range_proof stays fail-closed as mandate_zk_proof_invalid.
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateIssuerVerifierForTests(async () => true);
  const mandate = await buildZkRangeMandate({ maxAmountBase: 100_000n });
  const out = await verifyMandate({
    mandate,
    requested_amount_base: "200000",
    target_origin: "https://seller.example",
  });
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "mandate_zk_proof_invalid");
});

test("allowed origin hash still matches the target origin helper", () => {
  const hash = allowedOriginsHashForTargetOrigin("https://seller.example");
  assert.equal(hash.startsWith("0x"), true);
  assert.equal(hash.length, 66);
});

test("review r3 mid1: 400000 under a 500000 commitment is not mandate_budget_exceeded", async () => {
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateIssuerVerifierForTests(async () => true);
  setMandateNonceStoreForTests(createMemoryMandateNonceStore());
  const mandate = await buildMinimalExactMandate({ amountBase: 500_000n });
  const out = await verifyMandate(
    {
      mandate,
      requested_amount_base: "400000",
      target_origin: "https://seller.example",
    },
    { revocationFetcher: emptyRevocations },
  );
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.notEqual(out.reason_code, "mandate_budget_exceeded");
  assert.equal(out.reason_code, "mandate_budget_unverified");
  assert.equal(out.within_budget, null);
});

test("review r3 mid2: second use of the same nonce is reused, revoked false", async () => {
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateIssuerVerifierForTests(async () => true);
  setMandateNonceStoreForTests(createMemoryMandateNonceStore());
  const mandate = await buildMinimalExactMandate({ amountBase: 10n });
  const req = {
    mandate,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  };
  const { setMandateZkRangeVerifierForTests } = await import("@/lib/mandate/zk");
  setMandateZkRangeVerifierForTests(async () => ({ ok: true, within_budget: true }));
  const zkMandate = await buildZkRangeMandate({ maxAmountBase: 10n });
  const zkReq = {
    mandate: zkMandate,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  };
  const { consumeMandateNonce } = await import("@/lib/mandate/nonce-store");
  const first = await verifyMandate(zkReq, { revocationFetcher: emptyRevocations });
  assert.equal(await consumeMandateNonce(zkMandate.chain_id, zkMandate.nonce), "fresh");
  const second = await verifyMandate(zkReq, { revocationFetcher: emptyRevocations });
  setMandateZkRangeVerifierForTests(null);
  assertVerified(first);
  assertVerified(second);
  assert.equal(first.valid, true);
  assert.equal(second.valid, false);
  assert.equal(second.reason_code, "mandate_nonce_reused");
  assert.equal(second.revoked, false);
});

test("review r3 mid2: nonce store exception is retryable unavailable, revoked false", async () => {
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateIssuerVerifierForTests(async () => true);
  setMandateNonceStoreForTests({
    has: async () => {
      throw new Error("mandate_used_nonces missing");
    },
    consume: async () => {
      throw new Error("mandate_used_nonces missing");
    },
  });
  const mandate = await buildMinimalExactMandate({
    amountBase: 10n,
    nonce: `0x${"ee".repeat(32)}`,
  });
  const out = await verifyMandate(
    {
      mandate,
      requested_amount_base: "10",
      target_origin: "https://seller.example",
    },
    { revocationFetcher: emptyRevocations },
  );
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "mandate_nonce_check_unavailable");
  assert.equal(out.revoked, false);
  assert.notEqual(out.reason_code, "mandate_revoked");
});

test("review r3 low1: issued_at in 2099 is not mandate_expired", async () => {
  setMandateIssuerVerifierForTests(async () => true);
  setMandateRevocationFetcherForTests(emptyRevocations);
  const mandate = await buildMinimalExactMandate({
    amountBase: 1n,
    issuedAt: "2099-01-01T00:00:00.000Z",
    expiresAt: "2100-01-01T00:00:00.000Z",
  });
  const out = await verifyMandate(
    {
      mandate,
      requested_amount_base: "1",
      target_origin: "https://seller.example",
    },
    { now: new Date("2026-12-20T00:00:00.000Z"), revocationFetcher: emptyRevocations },
  );
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.notEqual(out.reason_code, "mandate_expired");
  assert.equal(out.reason_code, "mandate_not_yet_valid");
});

test("review r3 low1: unparseable issued_at is not mandate_expired", async () => {
  setMandateIssuerVerifierForTests(async () => true);
  setMandateRevocationFetcherForTests(emptyRevocations);
  const mandate = await buildMinimalExactMandate({
    amountBase: 1n,
    issuedAt: "not-a-datetime",
    expiresAt: "2027-01-01T00:00:00.000Z",
  });
  const out = await verifyMandate(
    {
      mandate,
      requested_amount_base: "1",
      target_origin: "https://seller.example",
    },
    { now: new Date("2026-12-20T00:00:00.000Z"), revocationFetcher: emptyRevocations },
  );
  assertVerified(out);
  assert.equal(out.valid, false);
  assert.notEqual(out.reason_code, "mandate_expired");
  assert.equal(out.reason_code, "mandate_datetime_invalid");
});

test("review r3 low2: swapping zk_proof_hex breaks EIP-712 signer recovery", async () => {
  const mandate = await buildZkRangeMandate({ maxAmountBase: 1_000_000n });
  const issuer = mandateTestAccount().address.toLowerCase();
  const original = await recoverMandateSigner(mandate);
  assert.equal(original?.toLowerCase(), issuer);
  const digestBefore = await mandateEip712Digest(mandate);
  const swapped = { ...mandate, zk_proof_hex: "0xdeadbeef" };
  const digestAfter = await mandateEip712Digest(swapped);
  assert.notEqual(digestAfter, digestBefore);
  const recovered = await recoverMandateSigner(swapped);
  assert.notEqual(recovered?.toLowerCase(), issuer);
});

test("review r3 low3: public mandate path and tests do not import the range-proof stub module", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const stubImport = /from ["'][^"']*groth16-stub["']/;
  const mandateDir = join(process.cwd(), "src/lib/mandate");
  for (const name of readdirSync(mandateDir)) {
    if (!name.endsWith(".ts")) continue;
    const src = readFileSync(join(mandateDir, name), "utf8");
    assert.equal(stubImport.test(src), false, name);
  }
  const testDir = join(process.cwd(), "tests");
  for (const name of readdirSync(testDir)) {
    if (!name.endsWith(".ts")) continue;
    const src = readFileSync(join(testDir, name), "utf8");
    assert.equal(stubImport.test(src), false, name);
  }
});

test("review r3 low3: verify_mandate description says zk_range_proof is rejected without verification", async () => {
  const { TOOL_TEXT } = await import("@/lib/mcp/text");
  const description = TOOL_TEXT.verify_mandate.description;
  assert.match(description, /zk_range_proof/);
  assert.match(description, /mandate_zk_proof_invalid/);
  assert.match(description, /does not verify/);
});

test("review r5 high1: salted budget commitment is not recovered by brute force of 1 through 5000000", async () => {
  const { encodeAbiParameters, keccak256, parseAbiParameters } = await import("viem");
  const nonce = `0x${"11".repeat(32)}` as const;
  const salt = `0x${"ab".repeat(32)}` as const;
  const cap = 5_000_000n;
  const commitment = minimalBudgetCommitment(nonce, salt, cap);
  const expected = keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, bytes32, uint256"), [nonce, salt, cap]),
  );
  assert.equal(commitment.toLowerCase(), expected.toLowerCase());
  const unsalted = (amount: bigint) =>
    keccak256(encodeAbiParameters(parseAbiParameters("bytes32, uint256"), [nonce, amount]));
  assert.notEqual(commitment.toLowerCase(), unsalted(cap).toLowerCase());
  let matched: bigint | null = null;
  for (let amount = 1n; amount <= cap; amount++) {
    if (unsalted(amount).toLowerCase() === commitment.toLowerCase()) {
      matched = amount;
      break;
    }
    const saltedGuess = minimalBudgetCommitment(nonce, `0x${"00".repeat(32)}`, amount);
    if (saltedGuess.toLowerCase() === commitment.toLowerCase()) {
      matched = amount;
      break;
    }
  }
  assert.equal(matched, null);
});

test("review r5 mid1: production without DB returns nonce unavailable and not valid", async () => {
  const env = process.env as NodeJS.ProcessEnv & { NODE_ENV?: string };
  const prevNodeEnv = env.NODE_ENV;
  const prevAppEnv = process.env.APP_ENV;
  env.NODE_ENV = "production";
  delete process.env.DATABASE_URL;
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateIssuerVerifierForTests(async () => true);
  setMandateNonceStoreForTests(null);
  clearMandateNonceStoreForTests();
  const { setMandateZkRangeVerifierForTests } = await import("@/lib/mandate/zk");
  setMandateZkRangeVerifierForTests(async () => ({ ok: true, within_budget: true }));
  try {
    const mandate = await buildZkRangeMandate({
      maxAmountBase: 10n,
      nonce: `0x${"f1".repeat(32)}`,
    });
    const out = await verifyMandate(
      {
        mandate,
        requested_amount_base: "10",
        target_origin: "https://seller.example",
      },
      { revocationFetcher: emptyRevocations },
    );
    assertVerified(out);
    assert.equal(out.valid, false);
    assert.equal(out.reason_code, "mandate_nonce_check_unavailable");
    assert.equal(out.retryable, true);
    assert.equal(out.revoked, false);
  } finally {
    setMandateZkRangeVerifierForTests(null);
    env.NODE_ENV = prevNodeEnv;
    if (prevAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = prevAppEnv;
  }
});

test("review r5 high1: proof_system none minimal never returns within_budget true", async () => {
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateIssuerVerifierForTests(async () => true);
  setMandateNonceStoreForTests(createMemoryMandateNonceStore());
  const mandate = await buildMinimalExactMandate({ amountBase: 500_000n });
  const out = await verifyMandate(
    {
      mandate,
      requested_amount_base: "500000",
      target_origin: "https://seller.example",
    },
    { revocationFetcher: emptyRevocations },
  );
  assertVerified(out);
  assert.notEqual(out.within_budget, true);
  assert.equal(out.within_budget, null);
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "mandate_budget_unverified");
  assert.equal("salt" in out, false);
  assert.equal(JSON.stringify(out).includes("salt"), false);
});

test("nonce table missing before the SQL is applied: verify answers mandate_nonce_check_unavailable, retryable, without throwing", async () => {
  const { __setDbForTests } = await import("@/lib/db/client");
  setMandateRevocationFetcherForTests(emptyRevocations);
  setMandateRevocationListVerifierForTests(async () => true);
  setMandateIssuerVerifierForTests(async () => true);
  setMandateNonceStoreForTests(null);
  const { setMandateZkRangeVerifierForTests } = await import("@/lib/mandate/zk");
  setMandateZkRangeVerifierForTests(async () => ({ ok: true, within_budget: true }));
  let executes = 0;
  __setDbForTests({
    execute: async () => {
      executes += 1;
      const err = new Error('relation "mandate_used_nonces" does not exist') as Error & { code?: string };
      err.code = "42P01";
      throw err;
    },
  });
  try {
    const zkMandate = await buildZkRangeMandate({ maxAmountBase: 10n });
    const out = await verifyMandate(
      { mandate: zkMandate, requested_amount_base: "10", target_origin: "https://seller.example" },
      { revocationFetcher: emptyRevocations },
    );
    assertVerified(out);
    assert.equal(out.valid, false);
    assert.equal(out.reason_code, "mandate_nonce_check_unavailable");
    assert.equal(out.retryable, true);
    assert.equal(out.revoked, false);
    assert.ok(executes > 0);
  } finally {
    __setDbForTests(null);
    setMandateZkRangeVerifierForTests(null);
  }
});
