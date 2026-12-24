// ============================================================
// `?include=endpoint_id` — 既定 21 列は変えず、末尾に購入の listing id だけ足す（2026-12-25）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";

import { EXPORT_CSV_COLUMNS, EXPORT_CSV_COLUMNS_ENDPOINT_ID } from "@/lib/observatory/export-columns";
import {
  EXPORT_CSV_INCLUDE_ALLOWED,
  EXPORT_CSV_INCLUDE_ENDPOINT_ID,
  ledgerExportCsvShape,
} from "@/lib/observatory/export-csv-ledger-shape";
import { parseCsv } from "@/lib/surface-canary/parse";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("export: 既定は 21 列・include=endpoint_id だけ末尾に 1 列", () => {
  assert.equal(EXPORT_CSV_COLUMNS.length, 21);
  assert.equal((EXPORT_CSV_COLUMNS as readonly string[]).includes("endpoint_id"), false);
  assert.deepEqual(ledgerExportCsvShape(false).columns, EXPORT_CSV_COLUMNS);
  const s = ledgerExportCsvShape(false, false, true);
  assert.deepEqual(s.columns, [...EXPORT_CSV_COLUMNS, ...EXPORT_CSV_COLUMNS_ENDPOINT_ID]);
  assert.match(s.extraSelectSql, /AS endpoint_id$/);
  assert.deepEqual([...EXPORT_CSV_INCLUDE_ALLOWED], ["erc8004_agent", "async_result", "endpoint_id"]);
});

test("文書: methodology・openapi・llms に include=endpoint_id", () => {
  for (const file of ["docs/openapi.yaml", "public/llms-full-prose.txt", "src/app/observatory/methodology/page.tsx"]) {
    assert.ok(read(file).includes("include=endpoint_id"), file);
    assert.ok(read(file).includes("endpoint_id"), file);
  }
});

test("export route: include=endpoint_id は 308 の正規化でも落とさない", async () => {
  const savedDb = process.env.DATABASE_URL;
  const savedProxy = process.env.PROXY_HEADER_SOURCE;
  delete process.env.DATABASE_URL;
  process.env.PROXY_HEADER_SOURCE = "generic";
  try {
    const { GET } = await import("@/app/api/v1/observatory/export.csv/route");
    const res = await GET(
      new NextRequest(`https://vet402.com/api/v1/observatory/export.csv?days=0400&include=${EXPORT_CSV_INCLUDE_ENDPOINT_ID}`, {
        headers: { "x-real-ip": "203.0.113.62" },
      }),
    );
    assert.equal(res.status, 308);
    const loc = new URL(res.headers.get("location") ?? "");
    assert.equal(loc.searchParams.get("days"), "366");
    assert.equal(loc.searchParams.get("include"), EXPORT_CSV_INCLUDE_ENDPOINT_ID);
  } finally {
    if (savedDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedDb;
    if (savedProxy === undefined) delete process.env.PROXY_HEADER_SOURCE;
    else process.env.PROXY_HEADER_SOURCE = savedProxy;
  }
});

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("?include=endpoint_id の CSV 列（skipped: TEST_DATABASE_URL not set）", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("?include=endpoint_id: 22 列・最後が購入の endpoint_id", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql, eq } = await import("drizzle-orm");
    const { readLedgerExportRows } = await import("@/lib/observatory/ledger-export");
    const { GET } = await import("@/app/api/v1/observatory/export.csv/route");

    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "endpoint-id.example/api",
        resourceUrl: "https://endpoint-id.example/api",
        network: "eip155:8453",
        method: "GET",
        payTo: `0x${"8".repeat(40)}`,
      })
      .returning();
    const attemptedAt = new Date(Date.now() - 60_000);
    const [pu] = await db
      .insert(schema.x402L1Purchases)
      .values({ endpointId: ep.id, status: "settle_failed", network: "eip155:8453", attemptedAt, spentUnits: "1000" })
      .returning();

    const { columns, rows } = await readLedgerExportRows(db, { kind: "rolling_days", days: 90 }, { includeEndpointId: true });
    assert.equal(columns.length, 22);
    assert.equal(columns[21], "endpoint_id");
    assert.equal(String(rows[0]?.endpoint_id), ep.id);

    const res = await GET(
      new NextRequest(`https://vet402.com/api/v1/observatory/export.csv?days=90&include=${EXPORT_CSV_INCLUDE_ENDPOINT_ID}`, {
        headers: { "x-real-ip": "203.0.113.63" },
      }),
    );
    assert.equal(res.status, 200);
    const text = await res.text();
    const header = text.split("\n")[0]!.split(",");
    assert.equal(header.length, 22);
    assert.equal(header[21], "endpoint_id");
    assert.equal(parseCsv(text).find((r) => r.purchase_id === pu.id)?.endpoint_id, ep.id);

    await db.delete(schema.x402L1Purchases).where(eq(schema.x402L1Purchases.id, pu.id));
  });
}
