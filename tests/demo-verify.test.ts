// ============================================================
// /playground の背後にあるデモ検証コア。ここで守るのは配線であって
// プローブの判定ロジックではない（それは observatory-probe.test.ts の仕事）:
//   - カタログ行が ProbeTarget へ正しく写像されること
//   - 見つからない/廃止済みの行では一切リクエストを送らないこと
//   - デモは公開台帳へ書かない（このモジュールには writer が無い——
//     import に書き込み系が現れないことを型レベルで担保）
// ============================================================
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { __setDbForTests } from "@/lib/db/client";
import { runDemoL0 } from "@/lib/demo/verify";

const CATALOG_ACCEPT = {
  amount: "3000",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  network: "eip155:8453",
  payTo: "0x52e29e0d2aa49bfbfc548c0a9f2196f4aa51f3ea",
};

const ENDPOINT_ID = "5f0c9c5e-2c3a-4b1e-9a4d-8f6b2e1c7d0a";

function endpointRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ENDPOINT_ID,
    resourceKey: "svc.example/api",
    resourceUrl: "https://svc.example/api",
    method: "GET",
    payTo: CATALOG_ACCEPT.payTo,
    network: CATALOG_ACCEPT.network,
    priceAmount: CATALOG_ACCEPT.amount,
    priceAsset: CATALOG_ACCEPT.asset,
    status: "active",
    ...overrides,
  };
}

/** select().from().where().limit() と loadProbeTargetForEndpoint 用の execute を持つフェイク。 */
function dbWithRows(rows: unknown[]) {
  const freshnessRow = (row: Record<string, unknown>) => ({
    resource_url: row.resourceUrl,
    method: row.method,
    pay_to: row.payTo,
    network: row.network,
    price_amount: row.priceAmount,
    price_asset: row.priceAsset,
    source: row.source ?? null,
    last_seen_at: row.lastSeenAt ?? null,
    strong_passes_since: 0,
  });
  return {
    select() {
      return {
        from() {
          return {
            where() {
              return { limit: async () => rows };
            },
          };
        },
      };
    },
    execute: async () => ({
      rows: rows[0] ? [freshnessRow(rows[0] as Record<string, unknown>)] : [],
    }),
  };
}

function challenge402() {
  return async () =>
    new Response(
      JSON.stringify({
        x402Version: 2,
        accepts: [{ scheme: "exact", ...CATALOG_ACCEPT }],
      }),
      { status: 402, headers: { "content-type": "application/json" } },
    );
}

afterEach(() => __setDbForTests(null));

test("カタログの active 行に対して L0 プローブが走り、結果と endpoint 情報が返る", async () => {
  __setDbForTests(dbWithRows([endpointRow()]));
  const result = await runDemoL0(ENDPOINT_ID, { fetchImpl: challenge402() });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.endpoint.id, ENDPOINT_ID);
  assert.equal(result.endpoint.resourceKey, "svc.example/api");
  assert.equal(result.probe.httpStatus, 402);
  assert.equal(result.probe.has402Challenge, true);
  assert.equal(result.probe.verdict, "pass");
});

test("存在しない ID → endpoint_not_found・リクエストは送られない", async () => {
  __setDbForTests(dbWithRows([]));
  let called = 0;
  const result = await runDemoL0(ENDPOINT_ID, {
    fetchImpl: async () => {
      called++;
      return new Response("", { status: 402 });
    },
  });
  assert.deepEqual(result, { ok: false, reason: "endpoint_not_found" });
  assert.equal(called, 0);
});

test("UUID の形をしていない ID → DB へも行かず endpoint_not_found", async () => {
  // 注入し忘れ検出: DB フェイク未設定でも UUID 検査が先に落とすこと
  __setDbForTests(dbWithRows([endpointRow()]));
  const result = await runDemoL0("../../etc/passwd", { fetchImpl: challenge402() });
  assert.deepEqual(result, { ok: false, reason: "endpoint_not_found" });
});

test("delisted 行 → endpoint_inactive・リクエストは送られない", async () => {
  __setDbForTests(dbWithRows([endpointRow({ status: "delisted" })]));
  let called = 0;
  const result = await runDemoL0(ENDPOINT_ID, {
    fetchImpl: async () => {
      called++;
      return new Response("", { status: 402 });
    },
  });
  assert.deepEqual(result, { ok: false, reason: "endpoint_inactive" });
  assert.equal(called, 0);
});

test("DB 未設定 → db_unavailable（fail-closed・500 の素材）", async () => {
  const result = await runDemoL0(ENDPOINT_ID, { fetchImpl: challenge402() });
  assert.deepEqual(result, { ok: false, reason: "db_unavailable" });
});

test("ROUTE: level=l1 は DEMO_L1_ENABLED が無い限り 403——1日1回のレート消費より先に拒否", async () => {
  delete process.env.DEMO_L1_ENABLED;
  const { NextRequest } = await import("next/server");
  const { POST } = await import("@/app/api/v1/demo/verify/route");
  const req = new NextRequest("http://localhost/api/v1/demo/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ endpointId: ENDPOINT_ID, level: "l1" }),
  });
  const res = await POST(req);
  assert.equal(res.status, 403);
  const body = (await res.json()) as { error: string };
  assert.equal(body.error, "demo_l1_disabled");
});

test("ROUTE: uuidでない endpointId は 400——L1トークンを消費する前に落ちる", async () => {
  // 2026-08-22 監査: 検査が無く、非uuid が SQL の ::uuid まで届いて
  // Postgres 22P02 → 503 になっていた。しかも L1 経路ではその手前で
  // 「1回/日/IP」を1つ消費していた。フラグ(403)より先に 400 が返ることが、
  // 検査がトークン消費より手前にある証拠になる。
  delete process.env.DEMO_L1_ENABLED;
  const { NextRequest } = await import("next/server");
  const { POST } = await import("@/app/api/v1/demo/verify/route");
  const req = new NextRequest("http://localhost/api/v1/demo/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ endpointId: "not-a-uuid'; DROP", level: "l1" }),
  });
  const res = await POST(req);
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: string };
  assert.equal(body.error, "invalid_endpoint_id");
});

test("ROUTE: デモ専用の日次サブ予算が尽きていれば、呼び手の1日ぶんトークンより先に 429", async () => {
  // 予算 0 = デモ起点の実購入を今日は1件も許さない、の意。
  process.env.DEMO_L1_ENABLED = "true";
  process.env.DEMO_L1_DAILY_MAX = "0";
  try {
    const { NextRequest } = await import("next/server");
    const { POST } = await import("@/app/api/v1/demo/verify/route");
    const req = new NextRequest("http://localhost/api/v1/demo/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpointId: ENDPOINT_ID, level: "l1" }),
    });
    const res = await POST(req);
    assert.equal(res.status, 429);
    const body = (await res.json()) as { error: string };
    assert.equal(body.error, "demo_budget_exhausted");
  } finally {
    delete process.env.DEMO_L1_ENABLED;
    delete process.env.DEMO_L1_DAILY_MAX;
  }
});

test("ROUTE: 未知の level は 400", async () => {
  const { NextRequest } = await import("next/server");
  const { POST } = await import("@/app/api/v1/demo/verify/route");
  const req = new NextRequest("http://localhost/api/v1/demo/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ endpointId: ENDPOINT_ID, level: "l9" }),
  });
  const res = await POST(req);
  assert.equal(res.status, 400);
});

test("the demo answer does not carry the note L0 keeps about the vet402-protect extension", async () => {
  const body = (extensions?: unknown) => JSON.stringify({ x402Version: 2, accepts: [{ scheme: "auth-capture", ...CATALOG_ACCEPT }], ...(extensions ? { extensions } : {}) });
  const extension = { "vet402-protect": { message: { origin: "https://svc.example", declarationHash: `0x${"ab".repeat(32)}` } } };
  const options = { fetchImpl: async () => new Response("{}", { status: 402, headers: { "payment-required": Buffer.from(body(extension)).toString("base64") } }) };
  __setDbForTests(dbWithRows([endpointRow()]));
  const { probeEndpoint } = await import("@/lib/observatory/l0-probe");
  const row = endpointRow();
  const raw = await probeEndpoint({ resourceUrl: row.resourceUrl, method: "GET", payTo: row.payTo, network: row.network, priceAmount: row.priceAmount, priceAsset: row.priceAsset }, options);
  assert.ok(raw.rawResponseMeta?.protect, "the L0 row has the note");
  const result = await runDemoL0(ENDPOINT_ID, options);
  assert.ok(result.ok);
  assert.equal(result.probe.verdict, "pass");
  const { protect: _note, ...rest } = raw.rawResponseMeta ?? {};
  void _note;
  assert.deepEqual(result.probe.rawResponseMeta, rest);
});
