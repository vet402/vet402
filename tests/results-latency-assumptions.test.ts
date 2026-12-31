// Round 3: one-line answers for items still marked 未確認 in the r2 review.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DELIVERY_RESULTS_LATENCY_MS_NOTE } from "@/lib/delivery/delivery-results-metrics";
import { observatoryIdFromRecordUrl } from "@/lib/discovery-api/search";
import { finishDiscoverySearchFromFindBody } from "@/lib/discovery-api/search";
import { toIsoUtc } from "@/lib/util/iso-utc";

const FIND_MS_ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

test("latency_ms on delivery results matches the observatory export definition (start of attempt through paid body read or size cap)", () => {
  const exportSql = readFileSync(join(import.meta.dirname, "../src/lib/observatory/delivery-export.ts"), "utf8");
  assert.ok(exportSql.includes("latency_ms runs from the start of the purchase to the end of reading the paid response"));
  assert.ok(DELIVERY_RESULTS_LATENCY_MS_NOTE.includes("start of the purchase attempt"));
  assert.ok(DELIVERY_RESULTS_LATENCY_MS_NOTE.includes("size cap"));
});

test("find last_delivered_at uses the same millisecond to_char format as readLastDeliveredL2SchemaForEndpoints", () => {
  const findSql = readFileSync(join(import.meta.dirname, "../src/lib/find/declared-schema-read.ts"), "utf8");
  const l2Sql = readFileSync(join(import.meta.dirname, "../src/lib/delivery/last-delivered-l2-schema.ts"), "utf8");
  assert.ok(findSql.includes(FIND_MS_ISO));
  assert.ok(l2Sql.includes(FIND_MS_ISO));
});

test("observatoryIdFromRecordUrl keeps UUID casing from the URL (Map keys from Postgres are lowercase)", () => {
  const upper = "ABCDEF12-3456-7890-ABCD-EF1234567890";
  const id = observatoryIdFromRecordUrl(`https://vet402.com/observatory/e/${upper}`);
  assert.equal(id, upper);
  assert.notEqual(id, upper.toLowerCase());
});

test("search can list the same endpoint twice with different last_delivered_at but shares one l2 from the endpoint map", async () => {
  const endpointId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const older = "2026-12-01T00:00:00.000Z";
  const newer = "2026-12-20T00:00:00.000Z";
  const BASE = "eip155:8453";
  const wanted: { endpointId: string; lastDeliveredAt: string }[] = [];
  const catalogRow = {
    resourceUrl: "https://h.example/x",
    method: "GET",
    description: "x",
    rawAccepts: [
      {
        scheme: "exact",
        network: BASE,
        amount: "1000",
        asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        payTo: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        maxTimeoutSeconds: 60,
      },
    ],
    declaredSchema: null,
    declaredInput: null,
    lastUpdated: older,
  };
  const disc = await finishDiscoverySearchFromFindBody(
    {
      query: "x",
      query_used: null,
      limit: 10,
      limit_clamped: false,
      query_trimmed: false,
      filters: { type: null, network: null, payTo: null, scheme: null, extensions: null },
      ignored: [],
      deps: { findAlternatives: async () => ({ fetchedAt: older, listings: [] }), checkRows: async () => new Map(), db: null },
      db: {} as never,
      readLastDeliveredL2: async (w) => {
        wanted.push(...w);
        return new Map([[endpointId, "mismatch"]]);
      },
      readCatalog: async () => new Map([[endpointId, catalogRow]]),
    },
    {
      alternatives: [
        { record_url: `https://vet402.com/observatory/e/${endpointId}`, last_delivered_at: older },
        { record_url: `https://vet402.com/observatory/e/${endpointId}`, last_delivered_at: newer },
      ],
    },
  );
  assert.equal(disc.ok, true);
  if (!disc.ok) return;
  assert.equal(wanted.length, 2);
  assert.equal(disc.body.resources.length, 2);
  for (const r of disc.body.resources) {
    const vet = r.extensions!.vet402 as { last_delivered_l2_schema: string; last_delivered_at: string };
    assert.equal(vet.last_delivered_l2_schema, "mismatch");
  }
});

test("discovery vet402 last_delivered_l2_schema is not in listings openapi.json (only delivery-results host schema is in this change)", () => {
  const openapi = readFileSync(join(import.meta.dirname, "../data/listings/openapi.json"), "utf8");
  assert.equal(openapi.includes("last_delivered_l2_schema"), false);
});

test("delivery results page is queried live (no static artifact in this diff)", () => {
  const src = readFileSync(join(import.meta.dirname, "../src/lib/delivery/delivery-results.ts"), "utf8");
  assert.ok(src.includes("export async function readDeliveryResults"));
  assert.ok(!src.includes("readFileSync"));
});

test("toIsoUtc normalizes Postgres max(attempted_at)::text like the pg delivery-results test expects", () => {
  assert.equal(toIsoUtc("2026-12-13 00:00:00+00"), "2026-12-13T00:00:00.000Z");
});

test("bench medians in handoff are documented there, not re-measured in CI (interference possible on a shared Mac)", () => {
  const handoff = readFileSync(join(import.meta.dirname, "../docs/handoffs/changes/2026-12-31-results-latency.md"), "utf8");
  assert.ok(handoff.includes("変更前 42 ms、変更後 30 ms"));
  assert.ok(handoff.includes("変更前 18 ms、変更後 15 ms"));
});

test("two purchases with identical attempted_at are indistinguishable by time alone (tie-break uses attempted_at DESC, then no second row)", () => {
  const l2 = readFileSync(join(import.meta.dirname, "../src/lib/delivery/last-delivered-l2-schema.ts"), "utf8");
  assert.ok(l2.includes("ORDER BY pu.endpoint_id, pu.attempted_at DESC"));
});