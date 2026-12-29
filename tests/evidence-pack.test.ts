// F15: purchase evidence pack API — shape, signature, privacy, 404.
import { generateKeyPairSync } from "node:crypto";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  buildEvidencePack,
  buildErc8183Evaluation,
  buildKlerosEvidence,
  klerosDescriptionForPack,
  parseEvidencePurchaseId,
} from "@/lib/observatory/evidence-pack";
import { EXPORT_CSV_COLUMNS } from "@/lib/observatory/export-columns";
import {
  getResponseSigningJwks,
  parseVet402SignatureHeader,
  resetResponseSigningCacheForTests,
  signedJson,
  verifyResponseSignature,
} from "@/lib/signing/response-signature";


// Raw payment material that must never appear in any evidence body (kept here, not in src: the
// L1 evidence test allows only the writer files in src to name those columns).
const FORBIDDEN_EVIDENCE_KEYS = ["challenge_402", "payment_payload", "paymentPayload", "raw_response_meta", "raw_settlement", "auth_nonce", "l2_body_head", "payer"];
function collectForbiddenKeys(value: unknown, found = new Set<string>()): Set<string> {
  if (value === null || typeof value !== "object") return found;
  if (Array.isArray(value)) {
    for (const v of value) collectForbiddenKeys(v, found);
    return found;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_EVIDENCE_KEYS.includes(k)) found.add(k);
    collectForbiddenKeys(v, found);
  }
  return found;
}

const SIGNING_ENV = "VET402_RESPONSE_SIGNING_KEY";

function installTestSigningKey(): void {
  const { privateKey } = generateKeyPairSync("ed25519");
  process.env[SIGNING_ENV] = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  resetResponseSigningCacheForTests();
}

const sampleRow = {
  purchase_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  observatory_endpoint_id: "11111111-2222-4333-8444-555555555555",
  resource_key: "seller.example/api",
  attempted_at: "2026-11-01T12:00:00Z",
  network: "eip155:8453",
  status: "settle_failed",
  amount_units: "1000",
  spent_units: "1000",
  confirmed_units: "1000",
  tx_hash: "0xabc",
  http_status_paid: 500,
  latency_ms: 1200,
  l2_schema: "not_checked",
  l2_detail: null,
  l2_body_head: null,
  l2_content_type: null,
  held_reason: null,
  request_body: "declared",
  request_body_sha256: "aaa",
  settlement_source: "vet402_index",
  request_query: "empty",
  request_query_sha256: "bbb",
  response_sha256: "ccc",
  response_bytes: "42",
  endpoint_id: "11111111-2222-4333-8444-555555555555",
  pay_to: "0x2222222222222222222222222222222222222222",
  payer: "0x1111111111111111111111111111111111111111",
  method: "GET",
  schema_min: null,
  declared_input: null,
  meta_min: { requestBody: "declared" },
  unpaid_status: null,
  selection: null,
  settlement_verify_reason: null,
  settlement_verified_at: null,
  asset: null,
  listing_max_timeout: 60,
  declares_headers: false,
  path_template: false,
  challenge_min: null,
  declared_amount: "1000",
  declared_pay_to: null,
  auth_nonce: "0xdeadbeef",
  has_auth_nonce: true,
  paid_content_type: "application/json",
  receipt_present: false,
  receipt_success: null,
  receipt_error_reason: null,
  payload_non_empty: false,
  settlement_confirmed: true,
  example_input: false,
};

test("parseEvidencePurchaseId accepts UUID v4", () => {
  assert.equal(parseEvidencePurchaseId("AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE"), "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
  assert.equal(parseEvidencePurchaseId("not-a-uuid"), null);
});

test("buildEvidencePack: judgment and ledger fields without forbidden keys", () => {
  const pack = buildEvidencePack({
    purchaseId: sampleRow.purchase_id as string,
    issuedAt: "2026-11-29T08:00:00.000Z",
    row: sampleRow,
    monthlyFreeze: {
      month: "2026-11",
      status: "not_frozen_yet",
      summary_url: "https://vet402.com/api/v1/reports/2026-11.json",
      csv_url: "https://vet402.com/api/v1/reports/2026-11.csv",
    },
  });
  assert.equal(pack.schema, "vet402.evidence-pack/0.1");
  assert.equal(pack.host, "seller.example/api");
  assert.equal(pack.ledger.response_sha256, "ccc");
  assert.ok(pack.judgment.reason_codes.length >= 1);
  assert.equal(collectForbiddenKeys(pack).size, 0);
});

test("kleros description does not name the host in prose", () => {
  const pack = buildEvidencePack({
    purchaseId: sampleRow.purchase_id as string,
    issuedAt: "2026-11-29T08:00:00.000Z",
    row: sampleRow,
    monthlyFreeze: {
      month: "2026-11",
      status: "not_frozen_yet",
      summary_url: "https://vet402.com/api/v1/reports/2026-11.json",
      csv_url: "https://vet402.com/api/v1/reports/2026-11.csv",
    },
  });
  const desc = klerosDescriptionForPack(pack);
  assert.ok(!desc.includes("seller.example"), "prose must not name host");
  const k = buildKlerosEvidence(pack, "https://vet402.com/api/v1/evidence/x");
  assert.equal(k.draft, true);
  assert.equal(k.fileURI, "https://vet402.com/api/v1/evidence/x");
});

test("erc8183 draft carries workEvidenceUri", () => {
  const pack = buildEvidencePack({
    purchaseId: sampleRow.purchase_id as string,
    issuedAt: "2026-11-29T08:00:00.000Z",
    row: sampleRow,
    monthlyFreeze: {
      month: "2026-11",
      status: "not_frozen_yet",
      summary_url: "https://vet402.com/api/v1/reports/2026-11.json",
      csv_url: "https://vet402.com/api/v1/reports/2026-11.csv",
    },
  });
  const e = buildErc8183Evaluation(pack, "https://vet402.com/api/v1/evidence/x");
  assert.equal(e.draft, true);
  assert.equal(e.workEvidenceUri, "https://vet402.com/api/v1/evidence/x");
});

test("route: invalid purchase id → 400", async () => {
  const { GET } = await import("@/app/api/v1/evidence/[purchaseId]/route");
  const res = await GET(
    new NextRequest("http://localhost/api/v1/evidence/not-uuid"),
    { params: Promise.resolve({ purchaseId: "not-uuid" }) },
  );
  assert.equal(res.status, 400);
});

test("route: unknown id with no DB → 503", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  const { __setDbForTests } = await import("@/lib/db/client");
  __setDbForTests(null);
  const { GET } = await import("@/app/api/v1/evidence/[purchaseId]/route");
  const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const res = await GET(new NextRequest(`http://localhost/api/v1/evidence/${id}`), {
    params: Promise.resolve({ purchaseId: id }),
  });
  if (saved === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = saved;
  __setDbForTests(null);
  assert.equal(res.status, 503);
});

/** Fake db for the route: the rate-limit upsert answers no row (allowed), execute answers `rows`. */
function fakeRouteDb(rows: Record<string, unknown>[]) {
  const chain = { values: () => chain, onConflictDoUpdate: () => chain, returning: async () => [] };
  let calls = 0;
  // First execute is the purchase read. Later ones (monthly freeze lookup) find nothing.
  return { insert: () => chain, execute: async () => ({ rows: calls++ === 0 ? rows : [] }) };
}

test("route: unknown purchase id → 404 not_found", async () => {
  const { __setDbForTests } = await import("@/lib/db/client");
  __setDbForTests(fakeRouteDb([]));
  try {
    const { GET } = await import("@/app/api/v1/evidence/[purchaseId]/route");
    const id = "99999999-9999-4999-8999-999999999999";
    const res = await GET(new NextRequest(`http://localhost/api/v1/evidence/${id}`), {
      params: Promise.resolve({ purchaseId: id }),
    });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).error, "not_found");
  } finally {
    __setDbForTests(null);
  }
});

test("route: ledger is exactly the export.csv columns, nothing the classifier read leaks", async () => {
  const { EXPORT_CSV_COLUMNS } = await import("@/lib/observatory/export-columns");
  const { __setDbForTests } = await import("@/lib/db/client");
  const leakyRow = {
    ...sampleRow,
    l2_body_head: "BODY_EXCERPT_SECRET",
    challenge_min: [{ payTo: "0xchallenge" }],
    receipt_error_reason: "RECEIPT_ERR_SECRET",
    declared_pay_to: "0xdeclared",
  };
  __setDbForTests(fakeRouteDb([leakyRow]));
  try {
    const { GET } = await import("@/app/api/v1/evidence/[purchaseId]/route");
    const id = sampleRow.purchase_id as string;
    for (const format of ["default", "kleros", "erc8183"]) {
      __setDbForTests(fakeRouteDb([leakyRow]));
      const res = await GET(new NextRequest(`https://evil.example/api/v1/evidence/${id}?format=${format}`), {
        params: Promise.resolve({ purchaseId: id }),
      });
      assert.equal(res.status, 200, format);
      const text = await res.text();
      for (const leak of ["deadbeef", "BODY_EXCERPT_SECRET", "0xchallenge", "RECEIPT_ERR_SECRET", "0xdeclared", sampleRow.payer as string, "evil.example"]) {
        assert.ok(!text.includes(leak), `${format}: ${leak}`);
      }
      const body = JSON.parse(text);
      if (format === "default") {
        assert.deepEqual(Object.keys(body.ledger), [...EXPORT_CSV_COLUMNS]);
        assert.equal(body.pay_to, sampleRow.pay_to);
        assert.equal("payer" in body, false);
      }
      if (format === "kleros") {
        assert.equal(body.spec_url, "https://github.com/ethereum/EIPs/issues/1497");
        assert.equal(body.fileTypeExtension, "json");
        assert.match(body.fileURI, /^https:\/\/vet402\.com\/api\/v1\/evidence\//);
        assert.ok(!body.description.includes("seller.example"));
      }
      if (format === "erc8183") {
        assert.equal(body.spec_url, "https://eips.ethereum.org/EIPS/eip-8183");
        assert.equal(body.draft, true);
      }
    }
  } finally {
    __setDbForTests(null);
  }
});

test("evidence pack body is signed with Vet402-Signature when key is set", async () => {
  installTestSigningKey();
  try {
    const id = sampleRow.purchase_id as string;
    const pack = buildEvidencePack({
      purchaseId: id,
      issuedAt: "2026-11-29T08:00:00.000Z",
      row: sampleRow,
      monthlyFreeze: {
        month: "2026-11",
        status: "not_frozen_yet",
        summary_url: "https://vet402.com/api/v1/reports/2026-11.json",
        csv_url: "https://vet402.com/api/v1/reports/2026-11.csv",
      },
    });
    const req = new Request(`http://localhost/api/v1/evidence/${id}`);
    const res = signedJson(req, pack);
    const hdr = res.headers.get("Vet402-Signature");
    assert.ok(hdr);
    const body = JSON.parse(await res.text());
    assert.equal(body.schema, "vet402.evidence-pack/0.1");
    assert.ok(verifyResponseSignature(hdr, `/api/v1/evidence/${id}`, body, getResponseSigningJwks()));
  } finally {
    delete process.env[SIGNING_ENV];
    resetResponseSigningCacheForTests();
  }
});

test("readPurchaseForEvidencePack returns null when no row", async () => {
  const { readPurchaseForEvidencePack } = await import("@/lib/observatory/evidence-pack");
  const out = await readPurchaseForEvidencePack(
    { execute: async () => ({ rows: [] }) } as never,
    "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  );
  assert.equal(out, null);
});

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) {
  test("evidence-pack DB (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = TEST_DB;

  test("evidence-pack DB: settled row is returned", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { readPurchaseForEvidencePack } = await import("@/lib/observatory/evidence-pack");
    const db = getDb()!;
    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_l1_purchases`,
    );
    const [endpoint] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "evidence-pack.example/api",
        resourceUrl: "https://evidence-pack.example/api",
        method: "GET",
        network: "eip155:8453",
        payTo: "0xaa",
        status: "active",
      })
      .returning();
    const [purchase] = await db
      .insert(schema.x402L1Purchases)
      .values({
        endpointId: endpoint.id,
        status: "settled",
        amountUnits: "3000",
        spentUnits: "3000",
        txHash: "0xevidence1",
        httpStatusPaid: 200,
        latencyMs: 400,
        payloadNonEmpty: true,
        l2Schema: "match",
        payTo: "0xbb",
        payer: "0xcc",
      })
      .returning();
    const pack = await readPurchaseForEvidencePack(db, purchase.id);
    assert.ok(pack);
    assert.equal(pack!.purchase_id, purchase.id);
    assert.equal(pack!.host, "evidence-pack.example/api");
    assert.equal(collectForbiddenKeys(pack).size, 0);
    assert.equal(String(pack!.ledger.spent_units), "3000");
    assert.equal(Number(pack!.ledger.latency_ms), 400);

    // The pack and the CSV describe the same row, so every shared column has to agree.
    const { readLedgerExportRows } = await import("@/lib/observatory/ledger-export");
    const cell = (v: unknown) => (v === null || v === undefined ? "" : String(v));
    const csv = (await readLedgerExportRows(db, { kind: "rolling_days", days: 7 })).rows.find((r) => r.purchase_id === purchase.id);
    assert.ok(csv);
    assert.deepEqual(
      Object.fromEntries(EXPORT_CSV_COLUMNS.map((k) => [k, cell(pack!.ledger[k])])),
      Object.fromEntries(EXPORT_CSV_COLUMNS.map((k) => [k, cell((csv as Record<string, unknown>)[k])])),
    );

    // A value that was never recorded stays null.
    const [bare] = await db.insert(schema.x402L1Purchases).values({ endpointId: endpoint.id, status: "settle_failed", amountUnits: "3000", payTo: "0xbb", payer: "0xcc" }).returning();
    const barePack = await readPurchaseForEvidencePack(db, bare.id);
    assert.equal(barePack!.ledger.latency_ms, null);
  });
}