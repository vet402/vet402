// ============================================================
// Celo ERC-8004 手書き目録 — parse・拒否・出どころの正典。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CELO_8004_REGISTRATIONS,
  fetchCelo8004Registrations,
  httpMethodDeclaredIn402,
} from "@/lib/observatory/celo-8004-registrations";
import {
  LISTING_SOURCES,
  LISTING_SYNC_CRON_PATHS,
  CELO_8004_REGISTRATION_PUBLIC_URL,
  CELO_8004_REGISTRATION_SOURCE,
} from "@/lib/observatory/listing-sources";
import { canonicalNetworkId } from "@/lib/observatory/chains";
import { notAutoL1PurchaseSourceSql, notSellerRetestRequestSourceSql, SELLER_RETEST_REQUEST_SOURCE } from "@/lib/observatory/seller-retest-requests";
import { PgDialect } from "drizzle-orm/pg-core";

const ROOT = process.cwd();
const CELO_ACCEPT = {
  scheme: "exact",
  network: "eip155:42220",
  amount: "10000",
  asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
  payTo: "0x9478B729d8FE37575fE79FDe6259e0179a839d15",
  maxTimeoutSeconds: 300,
  extra: { name: "USDC", version: "2" },
};

const pay402 = (url: string, extra?: Record<string, unknown>) =>
  new Response("{}", {
    status: 402,
    headers: {
      "payment-required": Buffer.from(
        JSON.stringify({
          x402Version: 2,
          resource: url,
          accepts: [CELO_ACCEPT],
          ...extra,
        }),
      ).toString("base64"),
    },
  });

test("手書き一覧は https の URL だけを持ち comprabtc execute と hashproof issueCredential を含まない", () => {
  for (const row of CELO_8004_REGISTRATIONS) {
    assert.ok(row.url.startsWith("https://"));
    assert.ok(row.registrationId > 0);
  }
  const urls = CELO_8004_REGISTRATIONS.map((r) => r.url);
  assert.ok(!urls.some((u) => u.includes("comprabtc-api.vercel.app/api/execute")));
  assert.ok(!urls.some((u) => u.includes("api.hashproof.dev/issueCredential")));
  assert.ok(!urls.some((u) => u.includes("celo-transaction-trace.onrender.com")));
  assert.ok(urls.includes("https://a-identity.xyz/api/celo/tools/risk_check"));
});

test("fetchCelo8004Registrations: 各行を 1 回ずつ未払いで叩き Celo accept があれば取り込む", async () => {
  const calls: { method: string; url: string; headers: Record<string, string> }[] = [];
  const r = await fetchCelo8004Registrations({
    fetchImpl: async (url, init) => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      calls.push({ method: init?.method ?? "GET", url, headers });
      assert.equal(headers["payment-signature"] ?? headers["PAYMENT-SIGNATURE"], undefined);
      return pay402(url);
    },
  });
  assert.equal(calls.length, CELO_8004_REGISTRATIONS.length);
  assert.equal(r.items.length, CELO_8004_REGISTRATIONS.length);
  for (let i = 0; i < CELO_8004_REGISTRATIONS.length; i += 1) {
    const row = CELO_8004_REGISTRATIONS[i]!;
    assert.equal(calls[i]?.url, row.url);
    assert.equal(r.items[i]?.method, row.method);
    assert.equal(r.items[i]?.network, "eip155:42220");
  }
});

test("fetchCelo8004Registrations: 拒否 URL は fetch 0 回で url_rejected", async () => {
  let n = 0;
  const r = await fetchCelo8004Registrations({
    rows: [{ registrationId: 1, url: "http://evil.example/x", method: "GET" }],
    fetchImpl: async () => {
      n += 1;
      return pay402("http://evil.example/x");
    },
  });
  assert.equal(n, 0);
  assert.equal(r.items.length, 0);
  assert.ok((r.skippedByReason.url_rejected ?? 0) >= 1);
});

test("出どころの正典: celo は L0 用 notSeller から外れ、自動 L1 用 notAuto に載る", () => {
  assert.equal(CELO_8004_REGISTRATION_SOURCE, "celo_8004_registration");
  const src = LISTING_SOURCES.find((s) => s.source === CELO_8004_REGISTRATION_SOURCE);
  assert.ok(src);
  assert.equal(src.url, CELO_8004_REGISTRATION_PUBLIC_URL);
  assert.match(src.name, /manual/);
  assert.doesNotMatch(src.name, /review/i);
  assert.equal(LISTING_SYNC_CRON_PATHS[CELO_8004_REGISTRATION_SOURCE], "/api/cron/catalog-sync-aux");
  const route = readFileSync(join(ROOT, "src/app/api/cron/catalog-sync-aux/route.ts"), "utf8");
  assert.match(route, /await syncCelo8004Registrations\(\)/);
  const dialect = new PgDialect();
  const l0 = dialect.sqlToQuery(notSellerRetestRequestSourceSql());
  assert.ok(!l0.params.includes(CELO_8004_REGISTRATION_SOURCE));
  const l1 = dialect.sqlToQuery(notAutoL1PurchaseSourceSql());
  assert.ok(l1.params.includes(CELO_8004_REGISTRATION_SOURCE));
  assert.notEqual(SELLER_RETEST_REQUEST_SOURCE, CELO_8004_REGISTRATION_SOURCE);
  const l1Runner = readFileSync(join(ROOT, "src/lib/observatory/l1-runner.ts"), "utf8");
  assert.match(l1Runner, /notAutoL1PurchaseSourceSql\(\)/);
});

test("a-identity は GET プローブでも 402 の tool.method から POST で載る", async () => {
  const url = "https://a-identity.xyz/api/celo/tools/risk_check";
  const r = await fetchCelo8004Registrations({
    rows: [{ registrationId: 9759, url, method: null }],
    fetchImpl: async (u, init) => {
      assert.equal(init?.method ?? "GET", "GET");
      return pay402(u, { tool: { method: "POST /api/celo/tools/risk_check" } });
    },
  });
  assert.equal(r.items[0]?.method, "POST");
  assert.equal(httpMethodDeclaredIn402({ tool: { method: "POST /api/celo/tools/risk_check" }, accepts: [CELO_ACCEPT] }), "POST");
});

test('canonicalNetworkId("celo") は eip155:42220 になる', () => {
  assert.equal(canonicalNetworkId("celo"), "eip155:42220");
});

test("402 の network が celo でも eip155:42220 として載る", async () => {
  const url = "https://usemeet.website/x402/rates";
  const r = await fetchCelo8004Registrations({
    rows: [{ registrationId: 10044, url, method: "GET" }],
    fetchImpl: async (u) =>
      pay402(u, {
        accepts: [{ ...CELO_ACCEPT, network: "celo" }],
      }),
  });
  assert.equal(r.items[0]?.network, "eip155:42220");
});

test("tool.method が DELETE の行は載せず method_rejected を数える", async () => {
  const url = "https://celo-8004-test.example/r";
  const r = await fetchCelo8004Registrations({
    rows: [{ registrationId: 1, url, method: "GET" }],
    fetchImpl: async (u) => pay402(u, { tool: { method: "DELETE /x" } }),
  });
  assert.equal(r.items.length, 0);
  assert.equal(r.skippedByReason.method_rejected, 1);
});

test("1 行だけ答えないとき、成功した行は items に残り complete は false", async () => {
  const ok = CELO_8004_REGISTRATIONS[0]!;
  const bad = { registrationId: 99999, url: "https://celo-8004-missing.example/x", method: "GET" as const };
  const r = await fetchCelo8004Registrations({
    rows: [ok, bad],
    fetchImpl: async (url) => (url.includes("missing") ? new Response("", { status: 404 }) : pay402(url)),
  });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0]?.resourceUrl, ok.url);
  assert.equal(r.complete, false);
});

test("v1 の 402（network \"celo\"・maxAmountRequired）を Celo の行として載せる（Meet の実物・2026-12-24）", async () => {
  const url = "https://usemeet.website/x402/rates";
  const payTo = "0xD452eed08e545d186c8a87e4c9001fc08A60Bab7";
  const accept = (asset: string, name: string, version: string) => ({
    scheme: "exact",
    network: "celo",
    maxAmountRequired: "1000",
    resource: url,
    payTo,
    maxTimeoutSeconds: 60,
    asset,
    extra: { name, version },
  });
  const body = {
    x402Version: 1,
    accepts: [
      accept("0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e", "Tether USD", "1"),
      accept("0xcebA9300f2b948710d2653dD7B07f33A8B32118C", "USDC", "2"),
    ],
    error: "payment_required",
  };
  const run = (b: unknown) =>
    fetchCelo8004Registrations({
      rows: [{ registrationId: 10044, url, method: "GET" }],
      fetchImpl: async () => new Response(JSON.stringify(b), { status: 402, headers: { "content-type": "application/json" } }),
    });
  const r = await run(body);
  assert.equal(r.items.length, 1, JSON.stringify(r.skippedByReason));
  const item = r.items[0]!;
  assert.equal(item.network, "eip155:42220");
  assert.equal(item.priceAmount, "1000");
  assert.equal(item.payTo, payTo.toLowerCase());
  assert.equal(item.method, "GET");
  assert.equal(item.resourceUrl, url);

  const testnet = await run({ ...body, accepts: body.accepts.map((x) => ({ ...x, network: "celo-sepolia" })) });
  assert.equal(testnet.items.length, 0);
});
