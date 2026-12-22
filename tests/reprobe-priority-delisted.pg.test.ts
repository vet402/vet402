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
      payTo?: string | null;
      network?: string;
      priceAmount?: string;
      priceAsset?: string;
      source?: string;
    }) =>
      rows<{ id: string }>(
        await db.execute(sql`
          INSERT INTO x402_endpoints (
            resource_key, resource_url, method, network, pay_to, price_amount, price_asset, source, status,
            last_seen_at, first_seen_at, delisted_at
          ) VALUES (
            ${input.key}, ${input.url}, ${input.method ?? "POST"}, ${input.network ?? "eip155:8453"},
            ${input.payTo === undefined ? "0xpay" : input.payTo}, ${input.priceAmount ?? "10000"}, ${input.priceAsset ?? "0xusdc"},
            ${input.source ?? "cdp_bazaar"},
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
    const run = async (limit = 50, respond: (url: string) => Response = () => wall()) => {
      const seen: string[] = [];
      await runL0ProbeBatch({
        tier: "c1",
        limit,
        concurrency: 1,
        fetchImpl: async (url) => {
          seen.push(String(url));
          return respond(String(url));
        },
      });
      return seen;
    };
    /** 出品の最新プローブを hours 時間前へずらす（24 時間の線を越えさせる）。 */
    const ageLatest = async (id: string, hours: number) =>
      db.execute(sql`
        UPDATE x402_l0_probes SET probed_at = probed_at - make_interval(secs => ${Math.round(hours * 3600)})
        WHERE id = (SELECT id FROM x402_l0_probes WHERE endpoint_id = ${id}::uuid ORDER BY probed_at DESC LIMIT 1)`);
    const decision = async (id: string) => {
      invalidateDecisionCache(id);
      const d = await decide({ role: "payer", observatoryId: id, operatorBlacklist: false, skipScore: true });
      assert.ok(d, "decide が null");
      return d;
    };
    return { db, sql, rows, endpoint, probe, exampleShape, run, decision, ageLatest };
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

    // 24 時間以内にもう一度回しても、測り直さない。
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

  // 低1（独立点検 2026-12-22）: 組 (c) で pass に戻した出品を、30 日まで毎日見張る。
  test("組 (c) で pass に戻した出品は 24 時間後にまた組に入り、また 2 回 fail なら BLOCK に戻る", async () => {
    const { endpoint, probe, run, decision, ageLatest } = await setup();
    const id = await endpoint({ key: "watch", url: EXAMPLE_URL, delistedDaysAgo: 3 });
    await probe(id, 24 * 9, "pass", 402);
    await probe(id, 24 * 5, "fail", 404);
    await probe(id, 24 * 4, "fail", 404);

    assert.deepEqual(await run(), [EXAMPLE_URL], "公開 fail として入る");
    assert.notEqual((await decision(id)).recommendation, "BLOCK");
    assert.deepEqual(await run(), [], "24 時間以内は入らない");

    const notFound = () => new Response("not found", { status: 404 });
    await ageLatest(id, 25);
    assert.deepEqual(await run(50, notFound), [EXAMPLE_URL], "外れた後に測った pass は 24 時間後にまた入る");
    await ageLatest(id, 25);
    assert.deepEqual(await run(50, notFound), [EXAMPLE_URL], "1 回の fail でも外れた後に測ったので入る");
    const back = await decision(id);
    assert.equal(back.recommendation, "BLOCK");
    assert.ok(back.reason_codes.includes("l0_fail"), back.reason_codes.join(","));
  });

  // 低2: delisted の出品は宣言のずれ・異議があっても組 0・2 に入らず、24 時間と 410 の除外を受ける。
  test("delisted の出品は宣言のずれや異議があっても組 0・2 に入らず、24 時間と 410 の除外を受ける", async () => {
    const h = await setup();
    const { db, sql, endpoint, probe, exampleShape, run } = h;
    await exampleShape("control", "https://control.example/ok");
    const declared = { declared: { amount: "5000", asset: "0xusdc", payTo: "0xpay", network: "eip155:8453" } };
    // 宣言ずれの公開 fail（組 0 の形）で、最新プローブが 12 時間前。
    const driftRecent = await endpoint({ key: "drift-recent", url: "https://drift-recent.example/why", method: "GET", seenDaysAgo: 40 });
    await h.probe(driftRecent, 24 * 3, "fail", 402, { method: "GET", failReason: "price_mismatch", meta: declared });
    await h.probe(driftRecent, 12, "fail", 402, { method: "GET", failReason: "price_mismatch", meta: declared });
    // 宣言ずれの公開 fail で、最新の答えが 410。
    const drift410 = await endpoint({ key: "drift-410", url: "https://drift-410.example/why", method: "GET", seenDaysAgo: 40 });
    await h.probe(drift410, 24 * 5, "fail", 402, { method: "GET", failReason: "price_mismatch", meta: declared });
    await h.probe(drift410, 24 * 3, "fail", 410, { method: "GET", failReason: "price_mismatch", meta: declared });
    // 7 日以内の異議（組 2 の形）。最新プローブより後で、外れる前の pass。
    const disputed = await endpoint({ key: "disputed", url: "https://disputed.example/why" });
    await probe(disputed, 24 * 5, "pass", 402);
    await db.execute(sql`
      INSERT INTO disputes (endpoint_id, subject, reason, signer, message, signature, created_at)
      VALUES (${disputed}::uuid, 'l0', 'signed', '0xpay', 'msg', 'sig', now() - interval '2 hours')`);

    assert.deepEqual(await run(), ["https://control.example/ok"]);
  });

  // 低3: 組 (c) の測り直しでは、pay_to が空の行へ受取先を学ばない。普通の列（active）は今どおり学ぶ。
  test("組 (c) の測り直しでは pay_to の学習をしない。active の普通の列は学ぶ", async () => {
    const { db, sql, rows, endpoint, probe, run } = await setup();
    const USDC_E = "0x20c000000000000000000000b9537d11c60e8b50";
    const RECIPIENT = "0xca4e835F803cB0b7C428222B3A3B98518d4779Fe";
    const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const challenge =
      `Payment id="p-1", realm="mpp.example", method="tempo", intent="charge", request="${b64url({
        amount: "25000",
        currency: USDC_E,
        methodDetails: { chainId: 4217, feePayer: true },
        recipient: RECIPIENT,
      })}", description="model", expires="2099-01-01T00:00:00.000Z"`;
    const mpp = { payTo: null, network: "eip155:4217", priceAmount: "25000", priceAsset: USDC_E, source: "mpp_directory" };
    const delisted = await endpoint({ key: "mpp-delisted", url: "https://mpp-delisted.example/run", ...mpp });
    await probe(delisted, 24 * 5, "fail", 404);
    await probe(delisted, 24 * 2, "fail", 404);
    const active = await endpoint({ key: "mpp-active", url: "https://mpp-active.example/run", status: "active", seenDaysAgo: 1, ...mpp });

    const seen = await run(50, () =>
      new Response(JSON.stringify({ error: "payment required" }), {
        status: 402,
        headers: { "content-type": "application/json", "www-authenticate": challenge },
      }),
    );
    assert.deepEqual([...seen].sort(), ["https://mpp-active.example/run", "https://mpp-delisted.example/run"]);
    const state = async (id: string) =>
      rows<{ pay_to: string | null; verdict: string }>(
        await db.execute(sql`
          SELECT e.pay_to, (SELECT verdict FROM x402_l0_probes WHERE endpoint_id = e.id ORDER BY probed_at DESC LIMIT 1) AS verdict
          FROM x402_endpoints e WHERE e.id = ${id}::uuid`),
      )[0];
    assert.deepEqual({ ...(await state(delisted)) }, { pay_to: null, verdict: "pass" }, "delisted の測り直しは L0 の行だけ");
    assert.deepEqual({ ...(await state(active)) }, { pay_to: RECIPIENT.toLowerCase(), verdict: "pass" }, "active は今どおり学ぶ");
  });
}
