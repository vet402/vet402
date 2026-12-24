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
import { wellKnownResourceEntries } from "@/lib/observatory/seller-well-known";
import { notSellerRetestRequestSourceSql, SELLER_RETEST_REQUEST_SOURCE } from "@/lib/observatory/seller-retest-requests";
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
  assert.ok(urls.includes("https://a-identity.xyz/api/celo/tools/risk_check"));
});

test("fetchCelo8004Registrations: 各行を 1 回ずつ未払いで叩き Celo accept があれば取り込む", async () => {
  const row = CELO_8004_REGISTRATIONS[0]!;
  const calls: string[] = [];
  const r = await fetchCelo8004Registrations({
    rows: [row],
    fetchImpl: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      return pay402(url);
    },
  });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0]?.method, row.method);
  assert.equal(r.items[0]?.network, "eip155:42220");
  assert.equal(calls.length, 1);
});

test("http・別ホスト・社内 IP・userinfo・別ポートは well-known と同じ守りで捨てる", () => {
  const rejected: Parameters<typeof wellKnownResourceEntries>[2] = {};
  const host = "apix402data.com";
  wellKnownResourceEntries(
    host,
    {
      resources: [
        "http://apix402data.com/x",
        "https://evil.apix402data.com/x",
        "https://user:pw@apix402data.com/x",
        "https://apix402data.com:8443/x",
        "https://127.0.0.1/x",
      ],
    },
    rejected,
  );
  assert.ok((rejected.userinfo ?? 0) >= 1);
  assert.ok((rejected.port ?? 0) >= 1);
  assert.ok((rejected.scheme ?? 0) >= 1);
  assert.ok((rejected.host ?? 0) >= 1);
});

test("出どころの正典と L0/L1 除外に celo_8004_registration が載る", () => {
  assert.equal(CELO_8004_REGISTRATION_SOURCE, "celo_8004_registration");
  const src = LISTING_SOURCES.find((s) => s.source === CELO_8004_REGISTRATION_SOURCE);
  assert.ok(src);
  assert.equal(src.url, CELO_8004_REGISTRATION_PUBLIC_URL);
  assert.equal(LISTING_SYNC_CRON_PATHS[CELO_8004_REGISTRATION_SOURCE], "/api/cron/catalog-sync-aux");
  const route = readFileSync(join(ROOT, "src/app/api/cron/catalog-sync-aux/route.ts"), "utf8");
  assert.match(route, /await syncCelo8004Registrations\(\)/);
  const dialect = new PgDialect();
  const q = dialect.sqlToQuery(notSellerRetestRequestSourceSql());
  assert.ok(q.params.includes(CELO_8004_REGISTRATION_SOURCE));
  assert.notEqual(SELLER_RETEST_REQUEST_SOURCE, CELO_8004_REGISTRATION_SOURCE);
  const block = readFileSync(join(ROOT, "src/lib/observatory/seller-retest-requests.ts"), "utf8");
  assert.match(block, new RegExp(CELO_8004_REGISTRATION_SOURCE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("a-identity は GET プローブでも 402 の tool.method から POST で載る", async () => {
  const url = "https://a-identity.xyz/api/celo/tools/risk_check";
  const r = await fetchCelo8004Registrations({
    rows: [{ registrationId: 9759, url, method: "POST" }],
    fetchImpl: async (u, init) => {
      assert.equal(init?.method ?? "GET", "POST");
      return pay402(u, { tool: { method: "POST /api/celo/tools/risk_check" } });
    },
  });
  assert.equal(r.items[0]?.method, "POST");
  assert.equal(httpMethodDeclaredIn402({ tool: { method: "POST /api/celo/tools/risk_check" }, accepts: [CELO_ACCEPT] }), "POST");
});