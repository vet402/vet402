// DL1（2026-12-21）: 目録から外れた（delisted）出品の公開 fail を、優先の段の残りの枠で測り直す。
//
// 事象: delisted は普通の列から外れるので、外れる前の 2 回の fail が BLOCK（l0_fail）のまま残り、売り手が直しても
// 変わらなかった（gateway.usebuy.ai/v1/social/x/posts/search: 404 が続き 12/20 に外れ、いまは 402 を返すが BLOCK）。
//
// Run: TEST_DATABASE_URL=postgres://localhost/<test db> \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/reprobe-priority-delisted.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("reprobe priority delisted (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { decide, invalidateDecisionCache } = await import("@/lib/decision/decide");
    const db = getDb()!;
    const rows = <T,>(raw: unknown) => [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[])];
    await db.execute(sql`
      TRUNCATE record_subscriptions, disputes, x402_l0_probes, x402_l1_purchases, x402_endpoints, x402_catalog_snapshots,
        x402_catalog_passes, x402_delisting_events, correction_log, job_leases
    `);
    const endpoint = async (input: {
      key: string;
      url: string;
      method?: string;
      status?: "active" | "delisted";
      delistedDaysAgo?: number;
      seenDaysAgo?: number;
    }) =>
      rows<{ id: string }>(
        await db.execute(sql`
          INSERT INTO x402_endpoints (
            resource_key, resource_url, method, network, pay_to, price_amount, price_asset, source, status,
            last_seen_at, first_seen_at, delisted_at
          ) VALUES (
            ${input.key}, ${input.url}, ${input.method ?? "POST"}, 'eip155:8453', '0xpay', '10000', '0xusdc', 'cdp_bazaar',
            ${input.status ?? "delisted"},
            now() - make_interval(days => ${input.seenDaysAgo ?? 3}),
            now() - make_interval(days => 60),
            ${input.status === "active" ? null : sql`now() - make_interval(days => ${input.delistedDaysAgo ?? 1})`}
          ) RETURNING id::text AS id`),
      )[0].id;
    const probe = async (
      id: string,
      hoursAgo: number,
      verdict: "pass" | "fail",
      httpStatus: number,
      opts: { method?: string; failReason?: string | null; meta?: Record<string, unknown> } = {},
    ) =>
      db.execute(sql`
        INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status, fail_reason, raw_response_meta)
        VALUES (
          ${id}::uuid, now() - make_interval(secs => ${Math.round(hoursAgo * 3600)}), ${opts.method ?? "POST"}, ${verdict},
          ${httpStatus}, ${opts.failReason === undefined ? (verdict === "fail" ? "no_402" : null) : opts.failReason},
          ${JSON.stringify(opts.meta ?? {})}::jsonb
        )`);
    /** 例の形: pass → fail（404）→ fail（404）→ delisted。最新プローブは 2 日前。 */
    const exampleShape = async (key: string, url: string, delistedDaysAgo = 1) => {
      const id = await endpoint({ key, url, delistedDaysAgo });
      await probe(id, 24 * 9, "pass", 402);
      await probe(id, 24 * 5, "fail", 404);
      await probe(id, 24 * 2, "fail", 404);
      return id;
    };
    const wall = () =>
      new Response(
        JSON.stringify({
          x402Version: 2,
          accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0xusdc", payTo: "0xpay", maxTimeoutSeconds: 60 }],
        }),
        { status: 402, headers: { "content-type": "application/json" } },
      );
    const run = async (limit = 50) => {
      const seen: string[] = [];
      await runL0ProbeBatch({
        tier: "c1",
        limit,
        concurrency: 1,
        fetchImpl: async (url) => {
          seen.push(String(url));
          return wall();
        },
      });
      return seen;
    };
    const decision = async (id: string) => {
      invalidateDecisionCache(id);
      const d = await decide({ role: "payer", observatoryId: id, operatorBlacklist: false, skipScore: true });
      assert.ok(d, "decide が null");
      return d;
    };
    return { db, sql, rows, endpoint, probe, exampleShape, run, decision };
  }

  const EXAMPLE_URL = "https://gateway.usebuy.example/v1/social/x/posts/search";

  test("例の形（pass → fail → fail → delisted → 402）: 組に入り、測ったあと l0_fail が消える。status は delisted のまま、1 回の pass では ALLOW にならない", async () => {
    const { db, sql, rows, exampleShape, run, decision } = await setup();
    const id = await exampleShape("usebuy", EXAMPLE_URL);

    const before = await decision(id);
    assert.equal(before.recommendation, "BLOCK");
    assert.ok(before.reason_codes.includes("l0_fail"), before.reason_codes.join(","));

    assert.deepEqual(await run(), [EXAMPLE_URL]);

    const latest = rows<{ verdict: string; http_status: number }>(
      await db.execute(sql`SELECT verdict, http_status FROM x402_l0_probes WHERE endpoint_id = ${id}::uuid ORDER BY probed_at DESC LIMIT 1`),
    )[0];
    assert.deepEqual({ ...latest }, { verdict: "pass", http_status: 402 });
    const ep = rows<{ status: string; has_delisted_at: boolean }>(
      await db.execute(sql`SELECT status, delisted_at IS NOT NULL AS has_delisted_at FROM x402_endpoints WHERE id = ${id}::uuid`),
    )[0];
    assert.deepEqual({ ...ep }, { status: "delisted", has_delisted_at: true }, "掲載に戻すのは目録の同期の仕事");

    const after = await decision(id);
    assert.ok(!after.reason_codes.includes("l0_fail"), after.reason_codes.join(","));
    assert.ok(after.reason_codes.includes("l0_pass"), after.reason_codes.join(","));
    assert.notEqual(after.recommendation, "BLOCK");
    assert.notEqual(after.recommendation, "ALLOW", "1 回の pass（L1 の配達なし）では ALLOW にしない");

    // 同じ実行の 24 時間以内にもう一度回しても、測り直さない（pass になったので組から外れる）。
    assert.deepEqual(await run(), []);
  });

  // 入らない回。それぞれ対照（例の形）と一緒に流し、対照だけが測られることを見る（対照が測られなければ試験自体が空）。
  const excluded: { name: string; seed: (h: Awaited<ReturnType<typeof setup>>, url: string) => Promise<void> }[] = [
    {
      name: "最新プローブが 24 時間以内",
      seed: async ({ endpoint, probe }, url) => {
        const id = await endpoint({ key: "recent", url });
        await probe(id, 24 * 5, "fail", 404);
        await probe(id, 12, "fail", 404);
      },
    },
    {
      name: "目録から外れて 30 日超",
      seed: async ({ exampleShape }, url) => {
        await exampleShape("old", url, 31);
      },
    },
    {
      name: "pass のまま外れた",
      seed: async ({ endpoint, probe }, url) => {
        const id = await endpoint({ key: "passed", url });
        await probe(id, 24 * 5, "fail", 404);
        await probe(id, 24 * 2, "pass", 402);
      },
    },
    {
      name: "1 回の fail だけ（公開 fail でない）",
      seed: async ({ endpoint, probe }, url) => {
        const id = await endpoint({ key: "single", url });
        await probe(id, 24 * 5, "pass", 402);
        await probe(id, 24 * 2, "fail", 404);
      },
    },
    {
      name: "410 で閉じた（bazaar-retired-410 の reconcile）",
      seed: async ({ db, sql, exampleShape }, url) => {
        const id = await exampleShape("closed410", url);
        await db.execute(sql`
          INSERT INTO x402_delisting_events (endpoint_id, event_type, detected_on, prev_value, new_value)
          VALUES (${id}::uuid, 'delisted', to_char(now() - interval '1 day', 'YYYY-MM-DD'),
                  ${JSON.stringify({ status: "active", reconcile: "bazaar_retired_410" })}::jsonb,
                  ${JSON.stringify({ status: "delisted" })}::jsonb)`);
      },
    },
    {
      name: "最新の答えが HTTP 410",
      seed: async ({ endpoint, probe }, url) => {
        const id = await endpoint({ key: "gone", url });
        await probe(id, 24 * 5, "fail", 404);
        await probe(id, 24 * 2, "fail", 410);
      },
    },
  ];

  for (const c of excluded) {
    test(`入らない: ${c.name}`, async () => {
      const h = await setup();
      await h.exampleShape("control", "https://control.example/ok");
      await c.seed(h, "https://excluded.example/case");
      assert.deepEqual(await h.run(), ["https://control.example/ok"], c.name);
    });
  }

  test("入らない: 枠が前の組で埋まっている回（組 (c) は残った枠だけを使う）", async () => {
    const h = await setup();
    // 組 0（宣言ずれの公開 fail・active・c1 の窓の外）を 1 件。
    const drift = await h.endpoint({ key: "drift", url: "https://drift.example/why", method: "GET", status: "active", seenDaysAgo: 40 });
    const declared = { declared: { amount: "5000", asset: "0xusdc", payTo: "0xpay", network: "eip155:8453" } };
    await h.probe(drift, 400, "fail", 402, { method: "GET", failReason: "price_mismatch", meta: declared });
    await h.probe(drift, 300, "fail", 402, { method: "GET", failReason: "price_mismatch", meta: declared });
    await h.exampleShape("delisted", EXAMPLE_URL);

    assert.deepEqual(await h.run(1), ["https://drift.example/why"], "枠 1 は組 0 が使う");
    assert.deepEqual(await h.run(2), [EXAMPLE_URL], "空いた回は組 (c) が使う");
  });
}
