// seller_well_known の同期: ホストごとの完全さ、消えた行、失敗ホストの行を閉じないこと。
// Run: env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/vet402_manifest_1221 \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/seller-well-known-sync.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("seller well-known sync (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const payTo = "0x76e142933e3ca09d3108bfa02facfec7abd879ff";
  const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const accepts = (amount: string) => [
    { scheme: "exact", network: "eip155:8453", amount, asset: BASE_USDC, payTo, maxTimeoutSeconds: 300 },
  ];
  const live402 = (url: string, amount: string) =>
    new Response("{}", {
      status: 402,
      headers: {
        "payment-required": Buffer.from(
          JSON.stringify({
            x402Version: 2,
            resource: url,
            accepts: accepts(amount),
            extensions: { bazaar: { info: { input: { type: "http", method: "GET" } } } },
          }),
        ).toString("base64"),
      },
    });

  test("失敗したホストの既存行は閉じず、成功したホストから消えた行は閉じる", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const day1 = async (url: string) => {
      if (url.endsWith("/.well-known/x402") && url.includes("aigora")) {
        return new Response(JSON.stringify({ resources: ["https://agents.aigora.org/extract"] }), { status: 200 });
      }
      if (url.endsWith("/.well-known/x402")) {
        return new Response(
          JSON.stringify({
            resources: [
              { resource: "https://apix402data.com/api/census", method: "GET", accepts: accepts("1000") },
              { resource: "https://apix402data.com/api/gone", method: "GET", accepts: accepts("1000") },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("aigora")) {
        return new Response("{}", {
          status: 402,
          headers: {
            "payment-required": Buffer.from(
              JSON.stringify({
                x402Version: 2,
                resource: url,
                accepts: [
                  {
                    scheme: "exact",
                    network: "eip155:42220",
                    amount: "10000",
                    asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
                    payTo: "0x9478B729d8FE37575fE79FDe6259e0179a839d15",
                  },
                ],
                extensions: { bazaar: { info: { input: { method: "POST" } } } },
              }),
            ).toString("base64"),
          },
        });
      }
      return live402(url, "1000");
    };

    await syncSellerWellKnown({
      today: "2026-12-20",
      hosts: ["agents.aigora.org", "apix402data.com"],
      fetchImpl: async (url, init) => {
        if ((init?.method ?? "GET") === "GET" && url.includes("aigora") && !url.endsWith("/.well-known/x402")) {
          return new Response("{}", { status: 200 });
        }
        return day1(url);
      },
    });

    const before = (await db.execute(sql`SELECT resource_url, status FROM x402_endpoints WHERE source = 'seller_well_known' ORDER BY resource_url`)) as unknown;
    const beforeRows = (Array.isArray(before) ? before : ((before as { rows?: unknown[] }).rows ?? [])) as {
      resource_url: string;
      status: string;
    }[];
    assert.equal(beforeRows.filter((r) => r.status === "active").length, 3);

    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["agents.aigora.org", "apix402data.com"],
      fetchImpl: async (url) => {
        if (url === "https://agents.aigora.org/.well-known/x402") return new Response("down", { status: 503 });
        if (url === "https://apix402data.com/.well-known/x402") {
          return new Response(
            JSON.stringify({
              resources: [{ resource: "https://apix402data.com/api/census", method: "GET", accepts: accepts("1000") }],
            }),
            { status: 200 },
          );
        }
        return live402(url, "1000");
      },
    });

    const after = (await db.execute(
      sql`SELECT resource_url, status FROM x402_endpoints WHERE source = 'seller_well_known' ORDER BY resource_url`,
    )) as unknown;
    const rows = (Array.isArray(after) ? after : ((after as { rows?: unknown[] }).rows ?? [])) as {
      resource_url: string;
      status: string;
    }[];
    const byUrl = Object.fromEntries(rows.map((r) => [r.resource_url, r.status]));
    assert.equal(byUrl["https://agents.aigora.org/extract"], "active", "failed host rows stay open");
    assert.equal(byUrl["https://apix402data.com/api/census"], "active");
    assert.equal(byUrl["https://apix402data.com/api/gone"], "delisted", "row missing from a complete host is closed");
  });

  test("完全なホストの manifest から消えた行は閉じる", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const manifest = (urls: string[]) =>
      JSON.stringify({
        resources: urls.map((resource) => ({ resource, method: "GET", accepts: accepts("1000") })),
      });

    await syncSellerWellKnown({
      today: "2026-12-20",
      hosts: ["apix402data.com"],
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) {
          return new Response(manifest(["https://apix402data.com/api/census", "https://apix402data.com/api/gone"]), { status: 200 });
        }
        return live402(url, "1000");
      },
    });
    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["apix402data.com"],
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) return new Response(manifest(["https://apix402data.com/api/census"]), { status: 200 });
        return live402(url, "1000");
      },
    });
    const after = (await db.execute(
      sql`SELECT resource_url, status FROM x402_endpoints WHERE source = 'seller_well_known' ORDER BY resource_url`,
    )) as unknown;
    const rows = (Array.isArray(after) ? after : ((after as { rows?: unknown[] }).rows ?? [])) as {
      resource_url: string;
      status: string;
    }[];
    const byUrl = Object.fromEntries(rows.map((r) => [r.resource_url, r.status]));
    assert.equal(byUrl["https://apix402data.com/api/census"], "active");
    assert.equal(byUrl["https://apix402data.com/api/gone"], "delisted");
  });

  // 200 の項目は新規に入れない。そのホストは完全ではないので、既存の active 行も閉じない。
  test("200 の項目は新規に入れず、既存行は閉じない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const censusUrl = "https://apix402data.com/api/census";
    const gateUrl = "https://apix402data.com/api/gate402";
    const manifest = (urls: string[]) =>
      JSON.stringify({
        resources: urls.map((resource) => ({ resource, method: "GET", accepts: accepts("1000") })),
      });

    await syncSellerWellKnown({
      today: "2026-12-20",
      hosts: ["apix402data.com"],
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) return new Response(manifest([censusUrl, gateUrl]), { status: 200 });
        return live402(url, "1000");
      },
    });
    const beforeCount = (await db.execute(
      sql`SELECT count(*)::int AS n FROM x402_endpoints WHERE source = 'seller_well_known' AND status = 'active'`,
    )) as unknown;
    const nBefore = ((Array.isArray(beforeCount) ? beforeCount : ((beforeCount as { rows?: unknown[] }).rows ?? [])) as { n: number }[])[0]?.n;
    assert.equal(nBefore, 2);

    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["apix402data.com"],
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) return new Response(manifest([censusUrl, gateUrl, "https://apix402data.com/api/new402"]), { status: 200 });
        if (url === gateUrl || url === "https://apix402data.com/api/new402") return new Response("free", { status: 200 });
        return live402(url, "1000");
      },
    });
    const rows = (await db.execute(
      sql`SELECT resource_url, status FROM x402_endpoints WHERE source = 'seller_well_known' ORDER BY resource_url`,
    )) as unknown;
    const byUrl = Object.fromEntries(
      ((Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? [])) as { resource_url: string; status: string }[]).map((r) => [
        r.resource_url,
        r.status,
      ]),
    );
    assert.equal(byUrl[censusUrl], "active");
    assert.equal(byUrl[gateUrl], "active", "200 でも既存行は閉じない");
    assert.equal(byUrl["https://apix402data.com/api/new402"], undefined, "200 の新規は入れない");
  });

  test("明示ポート :443 だけの manifest ではそのホストの既存行を閉じない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const extractUrl = "https://agents.aigora.org/extract";
    const celo402 = (url: string) =>
      new Response("{}", {
        status: 402,
        headers: {
          "payment-required": Buffer.from(
            JSON.stringify({
              x402Version: 2,
              resource: url,
              accepts: [
                {
                  scheme: "exact",
                  network: "eip155:42220",
                  amount: "10000",
                  asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
                  payTo: "0x9478B729d8FE37575fE79FDe6259e0179a839d15",
                },
              ],
              extensions: { bazaar: { info: { input: { method: "POST" } } } },
            }),
          ).toString("base64"),
        },
      });

    await syncSellerWellKnown({
      today: "2026-12-20",
      hosts: ["agents.aigora.org"],
      fetchImpl: async (url, init) => {
        if (url.endsWith("/.well-known/x402")) {
          return new Response(JSON.stringify({ resources: [extractUrl] }), { status: 200 });
        }
        if ((init?.method ?? "GET") === "GET") return new Response("{}", { status: 200 });
        return celo402(url);
      },
    });

    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["agents.aigora.org"],
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) {
          return new Response(JSON.stringify({ resources: ["https://agents.aigora.org:443/extract"] }), { status: 200 });
        }
        return celo402(url);
      },
    });

    const rows = (await db.execute(
      sql`SELECT resource_url, status FROM x402_endpoints WHERE source = 'seller_well_known'`,
    )) as unknown;
    const byUrl = Object.fromEntries(
      ((Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? [])) as { resource_url: string; status: string }[]).map((r) => [
        r.resource_url,
        r.status,
      ]),
    );
    assert.equal(byUrl[extractUrl], "active", ":443 だけでは閉じない");
  });

  test("userinfo 付きだけの manifest ではそのホストの既存行を閉じない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const censusUrl = "https://apix402data.com/api/census";
    const manifest = (urls: string[]) =>
      JSON.stringify({
        resources: urls.map((resource) => ({ resource, method: "GET", accepts: accepts("1000") })),
      });

    await syncSellerWellKnown({
      today: "2026-12-20",
      hosts: ["apix402data.com"],
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) return new Response(manifest([censusUrl]), { status: 200 });
        return live402(url, "1000");
      },
    });

    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["apix402data.com"],
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) {
          return new Response(
            manifest(["https://user:secret@apix402data.com/api/census"]),
            { status: 200 },
          );
        }
        return live402(url, "1000");
      },
    });

    const rows = (await db.execute(
      sql`SELECT resource_url, status FROM x402_endpoints WHERE source = 'seller_well_known'`,
    )) as unknown;
    const byUrl = Object.fromEntries(
      ((Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? [])) as { resource_url: string; status: string }[]).map((r) => [
        r.resource_url,
        r.status,
      ]),
    );
    assert.equal(byUrl[censusUrl], "active", "userinfo だけでは閉じない");
  });

  test("空配列の manifest ではそのホストの既存行を閉じない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const censusUrl = "https://apix402data.com/api/census";
    const manifest = (urls: string[]) =>
      JSON.stringify({
        resources: urls.map((resource) => ({ resource, method: "GET", accepts: accepts("1000") })),
      });

    await syncSellerWellKnown({
      today: "2026-12-20",
      hosts: ["apix402data.com"],
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) return new Response(manifest([censusUrl]), { status: 200 });
        return live402(url, "1000");
      },
    });

    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["apix402data.com"],
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) return new Response(JSON.stringify({ resources: [] }), { status: 200 });
        return live402(url, "1000");
      },
    });

    const rows = (await db.execute(
      sql`SELECT resource_url, status FROM x402_endpoints WHERE source = 'seller_well_known'`,
    )) as unknown;
    const byUrl = Object.fromEntries(
      ((Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? [])) as { resource_url: string; status: string }[]).map((r) => [
        r.resource_url,
        r.status,
      ]),
    );
    assert.equal(byUrl[censusUrl], "active", "空配列では閉じない");
  });

  test("manifest が /extract だけのとき、200・404・429・503 ではどちらも閉じず、402 では /legacy を閉じる", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const db = getDb()!;
    const extract = "https://agents.aigora.org/extract";
    const legacy = "https://agents.aigora.org/legacy";
    const celo402 = (url: string) =>
      new Response("{}", {
        status: 402,
        headers: {
          "payment-required": Buffer.from(
            JSON.stringify({
              x402Version: 2,
              resource: url,
              accepts: [
                {
                  scheme: "exact",
                  network: "eip155:42220",
                  amount: "10000",
                  asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
                  payTo: "0x9478B729d8FE37575fE79FDe6259e0179a839d15",
                },
              ],
              extensions: { bazaar: { info: { input: { method: "POST" } } } },
            }),
          ).toString("base64"),
        },
      });
    const statusesOf = async () => {
      const rows = (await db.execute(
        sql`SELECT resource_url, status FROM x402_endpoints WHERE source = 'seller_well_known' ORDER BY resource_url`,
      )) as unknown;
      return Object.fromEntries(
        ((Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? [])) as { resource_url: string; status: string }[]).map((r) => [
          r.resource_url,
          r.status,
        ]),
      ) as Record<string, string>;
    };
    const seedBoth = async () => {
      await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);
      await syncSellerWellKnown({
        today: "2026-12-20",
        hosts: ["agents.aigora.org"],
        fetchImpl: async (url) => {
          if (url.endsWith("/.well-known/x402")) {
            return new Response(
              JSON.stringify({
                resources: [
                  { resource: extract, method: "GET" },
                  { resource: legacy, method: "GET" },
                ],
              }),
              { status: 200 },
            );
          }
          return celo402(url);
        },
      });
      const seeded = await statusesOf();
      assert.equal(seeded[extract], "active");
      assert.equal(seeded[legacy], "active");
    };

    for (const status of [200, 404, 429, 503]) {
      await seedBoth();
      await syncSellerWellKnown({
        today: "2026-12-21",
        hosts: ["agents.aigora.org"],
        fetchImpl: async (url) => {
          if (url.endsWith("/.well-known/x402")) {
            return new Response(JSON.stringify({ resources: [{ resource: extract, method: "GET" }] }), { status: 200 });
          }
          return new Response("no", { status });
        },
      });
      const byUrl = await statusesOf();
      assert.equal(byUrl[extract], "active", `${status}: extract を閉じた`);
      assert.equal(byUrl[legacy], "active", `${status}: legacy を閉じた`);
    }

    await seedBoth();
    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["agents.aigora.org"],
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) {
          return new Response(JSON.stringify({ resources: [{ resource: extract, method: "GET" }] }), { status: 200 });
        }
        return celo402(url);
      },
    });
    const paid = await statusesOf();
    assert.equal(paid[extract], "active", "402: extract が残らない");
    assert.equal(paid[legacy], "delisted", "402: legacy を閉じない");
  });

  test("別ホストの不完全さは、完全なホストから消えた行の閉じ方に影響しない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const extract = "https://agents.aigora.org/extract";
    const legacy = "https://agents.aigora.org/legacy";
    const census = "https://apix402data.com/api/census";
    const gone = "https://apix402data.com/api/gone";
    const celo402 = (url: string) =>
      new Response("{}", {
        status: 402,
        headers: {
          "payment-required": Buffer.from(
            JSON.stringify({
              x402Version: 2,
              resource: url,
              accepts: [
                {
                  scheme: "exact",
                  network: "eip155:42220",
                  amount: "10000",
                  asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
                  payTo: "0x9478B729d8FE37575fE79FDe6259e0179a839d15",
                },
              ],
              extensions: { bazaar: { info: { input: { method: "POST" } } } },
            }),
          ).toString("base64"),
        },
      });

    await syncSellerWellKnown({
      today: "2026-12-20",
      hosts: ["agents.aigora.org", "apix402data.com"],
      fetchImpl: async (url) => {
        if (url === "https://agents.aigora.org/.well-known/x402") {
          return new Response(
            JSON.stringify({
              resources: [
                { resource: extract, method: "GET" },
                { resource: legacy, method: "GET" },
              ],
            }),
            { status: 200 },
          );
        }
        if (url === "https://apix402data.com/.well-known/x402") {
          return new Response(
            JSON.stringify({
              resources: [
                { resource: census, method: "GET", accepts: accepts("1000") },
                { resource: gone, method: "GET", accepts: accepts("1000") },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("aigora")) return celo402(url);
        return live402(url, "1000");
      },
    });

    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["agents.aigora.org", "apix402data.com"],
      fetchImpl: async (url) => {
        if (url === "https://agents.aigora.org/.well-known/x402") {
          return new Response(JSON.stringify({ resources: [{ resource: extract, method: "GET" }] }), { status: 200 });
        }
        if (url === "https://apix402data.com/.well-known/x402") {
          return new Response(
            JSON.stringify({ resources: [{ resource: census, method: "GET", accepts: accepts("1000") }] }),
            { status: 200 },
          );
        }
        if (url.includes("aigora")) return new Response("free", { status: 200 });
        return live402(url, "1000");
      },
    });

    const rows = (await db.execute(
      sql`SELECT resource_url, status FROM x402_endpoints WHERE source = 'seller_well_known' ORDER BY resource_url`,
    )) as unknown;
    const byUrl = Object.fromEntries(
      ((Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? [])) as { resource_url: string; status: string }[]).map((r) => [
        r.resource_url,
        r.status,
      ]),
    );
    assert.equal(byUrl[extract], "active", "不完全なホストの extract を閉じた");
    assert.equal(byUrl[legacy], "active", "不完全なホストの legacy を閉じた");
    assert.equal(byUrl[census], "active");
    assert.equal(byUrl[gone], "delisted", "完全なホストから消えた行を閉じない");
  });

  test("完全でないホストでも 402 の項目は更新し、manifest から消えた行は閉じない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const extract = "https://agents.aigora.org/extract";
    const legacy = "https://agents.aigora.org/legacy";
    const free = "https://agents.aigora.org/free";
    const celo402 = (url: string, amount: string) =>
      new Response("{}", {
        status: 402,
        headers: {
          "payment-required": Buffer.from(
            JSON.stringify({
              x402Version: 2,
              resource: url,
              accepts: [
                {
                  scheme: "exact",
                  network: "eip155:42220",
                  amount,
                  asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
                  payTo: "0x9478B729d8FE37575fE79FDe6259e0179a839d15",
                },
              ],
              extensions: { bazaar: { info: { input: { method: "POST" } } } },
            }),
          ).toString("base64"),
        },
      });

    await syncSellerWellKnown({
      today: "2026-12-20",
      hosts: ["agents.aigora.org"],
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) {
          return new Response(
            JSON.stringify({
              resources: [
                { resource: extract, method: "GET" },
                { resource: legacy, method: "GET" },
              ],
            }),
            { status: 200 },
          );
        }
        return celo402(url, "10000");
      },
    });

    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["agents.aigora.org"],
      fetchImpl: async (url) => {
        if (url.endsWith("/.well-known/x402")) {
          return new Response(
            JSON.stringify({
              resources: [
                { resource: extract, method: "GET" },
                { resource: free, method: "GET" },
              ],
            }),
            { status: 200 },
          );
        }
        if (url === free) return new Response("free", { status: 200 });
        return celo402(url, "250000");
      },
    });

    const rows = (await db.execute(
      sql`SELECT resource_url, status, price_amount FROM x402_endpoints WHERE source = 'seller_well_known' ORDER BY resource_url`,
    )) as unknown;
    const list = (Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? [])) as {
      resource_url: string;
      status: string;
      price_amount: string;
    }[];
    const byUrl = Object.fromEntries(list.map((r) => [r.resource_url, r]));
    assert.equal(byUrl[extract]?.status, "active");
    assert.equal(byUrl[extract]?.price_amount, "250000", "不完全なホストでも 402 の額を更新しない");
    assert.equal(byUrl[legacy]?.status, "active", "不完全なホストで legacy を閉じた");
    assert.equal(byUrl[free], undefined, "200 の新規を入れた");
  });

  test("aemb.pro（url 欄・x402.json）と priorseal.xyz の行が入る", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const { sellerWellKnownPublicUrl } = await import("@/lib/observatory/listing-sources");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const aembUrl = "https://aemb.pro/v1/check/ping";
    const priorUrl = "https://priorseal.xyz/v1/verified-action";

    await syncSellerWellKnown({
      today: "2026-12-27",
      hosts: ["aemb.pro", "priorseal.xyz"],
      fetchImpl: async (url) => {
        if (url === sellerWellKnownPublicUrl("aemb.pro")) {
          return new Response(
            JSON.stringify({
              resources: [{ url: aembUrl, accepts: accepts("1000") }],
            }),
            { status: 200 },
          );
        }
        if (url === sellerWellKnownPublicUrl("priorseal.xyz")) {
          return new Response(
            JSON.stringify({
              resources: [{ resource: priorUrl, method: "GET", accepts: accepts("120000") }],
            }),
            { status: 200 },
          );
        }
        return live402(url, url === priorUrl ? "120000" : "1000");
      },
    });

    const rows = (await db.execute(
      sql`SELECT resource_url, status FROM x402_endpoints WHERE source = 'seller_well_known' ORDER BY resource_url`,
    )) as unknown;
    const list = (Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? [])) as {
      resource_url: string;
      status: string;
    }[];
    assert.equal(list.length, 2);
    assert.equal(list[0]?.resource_url, aembUrl);
    assert.equal(list[1]?.resource_url, priorUrl);
    assert.ok(list.every((r) => r.status === "active"));
  });
}
