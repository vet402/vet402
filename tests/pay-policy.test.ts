// ============================================================
// F14 — pay-permissions.yml と intent.json（DB なし）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
const { load: yamlLoad } = createRequire(import.meta.url)("js-yaml") as { load: (s: string) => unknown };
import { __setDbForTests } from "@/lib/db/client";
import { ipRateLimits } from "@/lib/db/schema";
import { setPayPolicyCachedForTest } from "@/lib/delivery/cached";
import {
  buildPayPolicyIntent,
  buildPayPolicyYamlModel,
  serializePayPermissionsYaml,
  type PayPolicyIntentPayload,
} from "@/lib/delivery/pay-policy";
import { isDeliveredPurchaseRow, policyAllowsFromDeliveredRows } from "@/lib/delivery/pay-policy-hints";
import type { DeliveryFeedSnapshot } from "@/lib/delivery/sellers-feed";

const ROOT = process.cwd();

function snapshotFixture(): DeliveryFeedSnapshot {
  return {
    as_of: "2026-11-29T06:00:00.000Z",
    rows: [
      {
        endpoint_id: "ep-delivered",
        url: "https://good.example/api",
        method: "GET",
        network: "eip155:8453",
        price_usd: 0.01,
        listed_in: "bazaar",
        bazaar_payers_30d: 99,
        paid_attempts_30d: 2,
        delivered_30d: 2,
        settled_not_delivered_30d: 0,
        last_attempt_at_30d: "2026-11-28T00:00:00.000Z",
        last_delivered_at_30d: "2026-11-27T00:00:00.000Z",
        last_delivered_network_30d: null,
        last_delivered_pay_to_30d: null,
        last_delivered_tx_30d: null,
        record_url: "https://vet402.com/observatory/e/ep-delivered",
        listing_network: "eip155:8453",
        window_purchase_networks: ["eip155:8453"],
        host: "good.example",
        policy_allows: [
          { pay_to: "0xabc0000000000000000000000000000000000001", network: "eip155:8453", max_amount_units: "2500000", asset: "0x833589" },
        ],
      },
      {
        endpoint_id: "ep-failed-only",
        url: "https://bad-only.example/api",
        method: "GET",
        network: "eip155:8453",
        price_usd: 0.02,
        listed_in: "bazaar",
        bazaar_payers_30d: 1,
        paid_attempts_30d: 3,
        delivered_30d: 0,
        settled_not_delivered_30d: 3,
        last_attempt_at_30d: "2026-11-28T00:00:00.000Z",
        last_delivered_at_30d: null,
        last_delivered_network_30d: null,
        last_delivered_pay_to_30d: null,
        last_delivered_tx_30d: null,
        record_url: "https://vet402.com/observatory/e/ep-failed-only",
        listing_network: "eip155:8453",
        window_purchase_networks: ["eip155:8453"],
        host: "bad-only.example",
        policy_allows: [],
      },
      {
        endpoint_id: "ep-other-chain",
        url: "https://sol.example/v1",
        method: "POST",
        network: "solana:5eykt4usfv8p8njdtrepy1vzqkqzkvdp",
        price_usd: null,
        listed_in: "operator",
        bazaar_payers_30d: null,
        paid_attempts_30d: 1,
        delivered_30d: 1,
        settled_not_delivered_30d: 0,
        last_attempt_at_30d: "2026-11-20T00:00:00.000Z",
        last_delivered_at_30d: "2026-11-20T00:00:00.000Z",
        last_delivered_network_30d: null,
        last_delivered_pay_to_30d: null,
        last_delivered_tx_30d: null,
        record_url: "https://vet402.com/observatory/e/ep-other-chain",
        listing_network: "eip155:8453",
        window_purchase_networks: ["solana:5eykt4usfv8p8njdtrepy1vzqkqzkvdp"],
        host: "sol.example",
        policy_allows: [
          { pay_to: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", network: "solana:5eykt4usfv8p8njdtrepy1vzqkqzkvdp", max_amount_units: "500000", asset: null },
        ],
      },
    ],
  };
}

test("policy hints: only delivered purchases contribute pay_to", () => {
  const allows = policyAllowsFromDeliveredRows(
    [
      { status: "settled", http_status_paid: 200, payload_non_empty: true, pay_to: "0xAbC", purchase_network: "eip155:8453", amount_units: "1000000" },
      { status: "settled", http_status_paid: 500, payload_non_empty: true, pay_to: "0xdead", purchase_network: "eip155:8453", amount_units: "9000000" },
    ],
    (r) => r.status === "settled" && r.http_status_paid === 200,
    (r) => String(r.purchase_network),
  );
  assert.equal(allows.length, 1);
  assert.equal(allows[0]!.pay_to, "0xabc");
});

test("policy hints: real delivery rule drops failed, 5xx and empty-payload purchases", () => {
  const net = (r: Record<string, unknown>) => String(r.purchase_network);
  const base = { purchase_network: "eip155:8453", amount_units: "1000" };
  const allows = policyAllowsFromDeliveredRows(
    [
      { ...base, status: "settled", http_status_paid: 200, payload_non_empty: true, pay_to: "0x0000000000000000000000000000000000000001" },
      { ...base, status: "settled", http_status_paid: 500, payload_non_empty: true, pay_to: "0x0000000000000000000000000000000000000002" },
      { ...base, status: "settled", http_status_paid: 200, payload_non_empty: false, pay_to: "0x0000000000000000000000000000000000000003" },
      { ...base, status: "failed", http_status_paid: null, payload_non_empty: null, pay_to: "0x0000000000000000000000000000000000000004" },
    ],
    isDeliveredPurchaseRow,
    net,
  );
  assert.deepEqual(
    allows.map((a) => a.pay_to),
    ["0x0000000000000000000000000000000000000001"],
  );
});

test("buildPayPolicy: row with zero deliveries is dropped even if it carries allow hints", () => {
  const snap = snapshotFixture();
  snap.rows[1]!.policy_allows = [
    { pay_to: "0x00000000000000000000000000000000000000ff", network: "eip155:8453", max_amount_units: "1000", asset: null },
  ];
  const intent = buildPayPolicyIntent(snap, { network: null, minDelivered: 0, maxAmountUsd: null });
  assert.equal(intent.allow.some((a) => a.host === "bad-only.example"), false);
  const yaml = serializePayPermissionsYaml(buildPayPolicyYamlModel(snap, { network: null, minDelivered: 0, maxAmountUsd: null }));
  assert.doesNotMatch(yaml, /bad-only/);
});

test("buildPayPolicy: failed-only seller host is omitted", () => {
  const intent = buildPayPolicyIntent(snapshotFixture(), { network: null, minDelivered: null, maxAmountUsd: null });
  const hosts = intent.allow.map((a) => a.host);
  assert.ok(hosts.includes("good.example"));
  assert.ok(hosts.includes("sol.example"));
  assert.equal(hosts.some((h) => h.includes("bad-only")), false);
});

test("buildPayPolicy: policy_allows on each row stay on that paid chain", () => {
  const snap = snapshotFixture();
  const solRow = snap.rows.find((r) => r.host === "sol.example")!;
  const baseRows = snap.rows.filter((r) => r.host === "good.example");
  assert.equal(solRow.policy_allows.length, 1);
  assert.match(solRow.policy_allows[0]!.network, /solana/);
  assert.equal(baseRows.every((r) => r.policy_allows.every((a) => a.network === "eip155:8453")), true);
  const solOnly = buildPayPolicyIntent(snap, { network: "solana", minDelivered: null, maxAmountUsd: null });
  assert.equal(solOnly.allow_count, 1);
  assert.match(solOnly.allow[0]!.pay_to, /7xKX/);
});

test("buildPayPolicy: min_delivered and network filters", () => {
  const base = buildPayPolicyIntent(snapshotFixture(), { network: null, minDelivered: 2, maxAmountUsd: null });
  assert.equal(base.allow_count, 1);
  assert.equal(base.allow[0]!.host, "good.example");

  const sol = buildPayPolicyIntent(snapshotFixture(), { network: "solana", minDelivered: null, maxAmountUsd: null });
  assert.equal(sol.allow_count, 1);
  assert.match(sol.allow[0]!.network, /solana/);
});

test("buildPayPolicy: max_amount_usd caps atomic units", () => {
  const intent = buildPayPolicyIntent(snapshotFixture(), { network: null, minDelivered: null, maxAmountUsd: 1 });
  assert.equal(intent.allow.find((a) => a.host === "good.example")!.max_amount, "1000000");
});

test("buildPayPolicy: no revenue fields on intent export", () => {
  const raw = JSON.stringify(buildPayPolicyIntent(snapshotFixture(), { network: null, minDelivered: null, maxAmountUsd: null }));
  assert.equal(/\bprice_usd\b/.test(raw), false);
  assert.equal(/\bdelivery_rate\b/.test(raw), false);
  assert.equal(/\bbazaar_payers\b/.test(raw), false);
  assert.equal(/\brevenue\b/i.test(raw), false);
});

test("YAML round-trip parses and allow list matches JSON", () => {
  const snap = snapshotFixture();
  const query = { network: null, minDelivered: null, maxAmountUsd: 0.5 };
  const model = buildPayPolicyYamlModel(snap, query);
  const text = serializePayPermissionsYaml(model);
  const parsed = yamlLoad(text) as Record<string, unknown>;
  assert.equal(parsed.spec, "pay-permissions");
  assert.equal(parsed.allow_any_asset, false);
  assert.ok(Array.isArray(parsed.allow));
  const intent = buildPayPolicyIntent(snap, query);
  assert.equal((parsed.allow as unknown[]).length, intent.allow_count);
});

test("intent.json matches draft JSON schema shape", () => {
  const schema = JSON.parse(readFileSync(join(ROOT, "docs/schemas/policy-intent.schema.json"), "utf8")) as {
    required: string[];
    properties: Record<string, { required?: string[]; properties?: Record<string, unknown> }>;
  };
  const intent: PayPolicyIntentPayload = buildPayPolicyIntent(snapshotFixture(), {
    network: null,
    minDelivered: null,
    maxAmountUsd: null,
  });
  for (const key of schema.required) {
    assert.ok(key in intent, `missing top-level ${key}`);
  }
  const reviewReq = schema.properties.intent_review!.required!;
  for (const key of reviewReq) {
    assert.ok(key in intent.intent_review, `missing intent_review.${key}`);
  }
  const allowItem = schema.properties.allow as { items: { required: string[] } };
  for (const row of intent.allow) {
    for (const key of allowItem.items.required) {
      assert.ok(key in row, `missing allow.${key}`);
    }
  }
});

async function getYaml(query = "") {
  const { GET } = await import("@/app/api/v1/policy/pay-permissions.yml/route");
  const { NextRequest } = await import("next/server");
  const res = await GET(new NextRequest(`http://localhost:3000/api/v1/policy/pay-permissions.yml${query}`));
  const text = await res.text();
  return { res, text };
}

async function getIntent(query = "") {
  const { GET } = await import("@/app/api/v1/policy/intent.json/route");
  const { NextRequest } = await import("next/server");
  const res = await GET(new NextRequest(`http://localhost:3000/api/v1/policy/intent.json${query}`));
  const text = await res.text();
  return { res, text, json: text ? (JSON.parse(text) as Record<string, unknown>) : null };
}

test("route: invalid query → 400", async () => {
  const { res } = await getYaml("?max_amount_usd=-1");
  assert.equal(res.status, 400);
});

test("route: unknown query key → 400 on both routes", async () => {
  const { res } = await getYaml("?listed_in=bazaar");
  assert.equal(res.status, 400);
  const { res: resJ } = await getIntent("?cursor=abc");
  assert.equal(resJ.status, 400);
});

function rateLimitFakeDb() {
  const buckets = new Map<string, { count: number; resetAt: Date }>();
  return {
    insert: (table: unknown) => ({
      values: (v: { bucketKey: string; count: number; resetAt: Date }) => ({
        onConflictDoUpdate: () => ({
          returning: async () => {
            assert.equal(table, ipRateLimits);
            const now = Date.now();
            const cur = buckets.get(v.bucketKey);
            const next =
              !cur || cur.resetAt.getTime() <= now ? { count: 1, resetAt: v.resetAt } : { count: cur.count + 1, resetAt: cur.resetAt };
            buckets.set(v.bucketKey, next);
            return [{ bucketKey: v.bucketKey, count: next.count, resetAt: next.resetAt }];
          },
        }),
      }),
    }),
  };
}

test("route: cache headers on success", async () => {
  delete process.env.DATABASE_URL;
  const snap = snapshotFixture();
  __setDbForTests(rateLimitFakeDb());
  setPayPolicyCachedForTest(async () => ({
    as_of: snap.as_of,
    yaml: serializePayPermissionsYaml(buildPayPolicyYamlModel(snap, { network: null, minDelivered: null, maxAmountUsd: null })),
    intent: buildPayPolicyIntent(snap, { network: null, minDelivered: null, maxAmountUsd: null }),
  }));
  try {
    const { res, text } = await getYaml("");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /yaml/);
    assert.match(res.headers.get("cache-control") ?? "", /s-maxage=300/);
    assert.doesNotMatch(text, /price_usd/);
    const { res: resJ, json } = await getIntent("");
    assert.equal(resJ.status, 200);
    assert.equal(json?.spec, "vet402-intent-policy");
  } finally {
    setPayPolicyCachedForTest(null);
    __setDbForTests(null);
  }
});