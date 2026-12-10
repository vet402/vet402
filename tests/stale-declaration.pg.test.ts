// ============================================================
// 古い CDP Bazaar 宣言と L0 照合の省略（2026-12-10）。
//
// Run: env -u DATABASE_URL TEST_DATABASE_URL=postgres:///vet402_stale_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/stale-declaration.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("stale declaration (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const CDP = "cdp_bazaar";
  const CIRCLE = "circle_discovery";
  const PAY = "0x52e29e0d2aa49bfbfc548c0a9f2196f4aa51f3ea";
  const ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const NET = "eip155:8453";
  const LAST_SEEN = "2030-06-01T12:00:00.000Z";

  function challengeBody(amount: string, payTo = PAY) {
    return JSON.stringify({
      x402Version: 2,
      accepts: [{ scheme: "exact", amount, asset: ASSET, network: NET, payTo }],
    });
  }

  async function loadHelpers() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const rows = <T,>(raw: unknown) => [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[])];
    return { db, sql, rows };
  }

  async function reset() {
    const { db, sql } = await loadHelpers();
    await db.execute(sql`
      TRUNCATE x402_endpoints, x402_catalog_passes, x402_l0_probes, x402_catalog_snapshots, x402_delisting_events, correction_log
    `);
  }

  async function insertEndpoint(
    key: string,
    source: string,
    lastSeenAt: string,
    overrides: { payTo?: string } = {},
  ): Promise<string> {
    const { db, sql, rows } = await loadHelpers();
    return rows<{ id: string }>(
      await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, method, network, pay_to, price_amount, price_asset, status, source, first_seen_at, last_seen_at)
        VALUES (${key}, ${`https://${key}.example/api`}, 'GET', ${NET}, ${overrides.payTo ?? PAY}, '10000', ${ASSET},
                'active', ${source}, ${LAST_SEEN}::timestamptz, ${lastSeenAt}::timestamptz)
        RETURNING id::text AS id`),
    )[0]!.id;
  }

  async function insertPass(seq: number, started: string, completed: string, weak: boolean) {
    const { db, sql } = await loadHelpers();
    await db.execute(sql`
      INSERT INTO x402_catalog_passes (source, pass_seq, started_at, completed_at, total_at_close, pages_read, pages_failed, weak)
      VALUES (${CDP}, ${seq}, ${started}::timestamptz, ${completed}::timestamptz, 100, 100, ${weak ? 6 : 0}, ${weak})
      ON CONFLICT (source, pass_seq) DO NOTHING
    `);
  }

  async function probeLoaded(id: string, status: number, body: string) {
    const { loadProbeTargetForEndpoint } = await import("@/lib/observatory/declaration-current");
    const { probeEndpoint } = await import("@/lib/observatory/l0-probe");
    const { db } = await loadHelpers();
    const target = await loadProbeTargetForEndpoint(db, id);
    assert.ok(target);
    return probeEndpoint(target, {
      fetchImpl: async () => new Response(body, { status, headers: { "content-type": "application/json" } }),
    });
  }

  test("1: cdp・強い周回3・402 が宣言の2倍でも price_mismatch にしない", async () => {
    await reset();
    await insertPass(1, "2030-06-02T00:00:00.000Z", "2030-06-02T01:00:00.000Z", false);
    await insertPass(2, "2030-06-03T00:00:00.000Z", "2030-06-03T01:00:00.000Z", false);
    await insertPass(3, "2030-06-04T00:00:00.000Z", "2030-06-04T01:00:00.000Z", false);
    const id = await insertEndpoint("stale3", CDP, LAST_SEEN);
    const r = await probeLoaded(id, 402, challengeBody("20000"));
    assert.notEqual(r.verdict, "fail");
    assert.notEqual(r.failReason, "price_mismatch");
    assert.equal(r.priceConsistent, null);
    assert.ok(r.rawResponseMeta?.declarationNotCurrent);
  });

  test("2: 強い周回2だけなら今までどおり price_mismatch", async () => {
    await reset();
    await insertPass(1, "2030-06-02T00:00:00.000Z", "2030-06-02T01:00:00.000Z", false);
    await insertPass(2, "2030-06-03T00:00:00.000Z", "2030-06-03T01:00:00.000Z", false);
    const id = await insertEndpoint("stale2", CDP, LAST_SEEN);
    const r = await probeLoaded(id, 402, challengeBody("20000"));
    assert.equal(r.verdict, "fail");
    assert.equal(r.failReason, "price_mismatch");
  });

  test("3: 弱い周回は数えない（強2＋弱5）", async () => {
    await reset();
    await insertPass(1, "2030-06-02T00:00:00.000Z", "2030-06-02T01:00:00.000Z", false);
    await insertPass(2, "2030-06-03T00:00:00.000Z", "2030-06-03T01:00:00.000Z", false);
    for (let i = 3; i <= 7; i++) {
      await insertPass(i, `2030-06-0${i}T00:00:00.000Z`, `2030-06-0${i}T01:00:00.000Z`, true);
    }
    const id = await insertEndpoint("weakmix", CDP, LAST_SEEN);
    const r = await probeLoaded(id, 402, challengeBody("20000"));
    assert.equal(r.failReason, "price_mismatch");
  });

  test("4: circle_discovery 行は古い last_seen でも照合する", async () => {
    await reset();
    await insertPass(1, "2030-06-02T00:00:00.000Z", "2030-06-02T01:00:00.000Z", false);
    await insertPass(2, "2030-06-03T00:00:00.000Z", "2030-06-03T01:00:00.000Z", false);
    await insertPass(3, "2030-06-04T00:00:00.000Z", "2030-06-04T01:00:00.000Z", false);
    const id = await insertEndpoint("circle-old", CIRCLE, LAST_SEEN);
    const r = await probeLoaded(id, 402, challengeBody("20000"));
    assert.equal(r.failReason, "price_mismatch");
  });

  test("5: payTo 違い・宣言が今でないとき unverified（stale_declaration）", async () => {
    await reset();
    await insertPass(1, "2030-06-02T00:00:00.000Z", "2030-06-02T01:00:00.000Z", false);
    await insertPass(2, "2030-06-03T00:00:00.000Z", "2030-06-03T01:00:00.000Z", false);
    await insertPass(3, "2030-06-04T00:00:00.000Z", "2030-06-04T01:00:00.000Z", false);
    const id = await insertEndpoint("meta-skip", CDP, LAST_SEEN);
    const r = await probeLoaded(id, 402, challengeBody("10000", "0x0000000000000000000000000000000000000bad"));
    assert.equal(r.verdict, "unverified");
    assert.equal(r.failReason, "stale_declaration");
    assert.notEqual(r.failReason, "metadata_mismatch");
    assert.equal(r.metadataConsistent, null);
    assert.ok(r.rawResponseMeta?.declarationNotCurrent);
  });

  test("4a: 3 回目の周回が閉じる前の price_mismatch は stale_declaration_mismatch にしない", async () => {
    await reset();
    const { db, sql, rows } = await loadHelpers();
    const { legacyRuleFailKind, legacyRuleFailKindSql, readNewestProbeRows } = await import(
      "@/lib/observatory/l0-rule-change"
    );
    await insertPass(1, "2030-06-02T00:00:00.000Z", "2030-06-02T01:00:00.000Z", false);
    await insertPass(2, "2030-06-03T00:00:00.000Z", "2030-06-03T01:00:00.000Z", false);
    await insertPass(3, "2030-06-04T00:00:00.000Z", "2030-06-11T01:00:00.000Z", false);
    const id = await insertEndpoint("pass-boundary", CDP, LAST_SEEN);
    const meta = {
      bodyBytes: 100,
      declared: { amount: "10000", asset: ASSET, network: NET, payTo: PAY },
      offered: [{ amount: "20000", asset: ASSET, network: NET, payTo: PAY }],
    };
    await db.execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status, fail_reason, raw_response_meta)
      VALUES (${id}::uuid, '2030-06-10T12:00:00.000Z'::timestamptz, 'GET', 'fail', 402, 'price_mismatch', ${JSON.stringify(meta)}::jsonb),
             (${id}::uuid, '2030-06-09T12:00:00.000Z'::timestamptz, 'GET', 'fail', 402, 'price_mismatch', ${JSON.stringify(meta)}::jsonb)
    `);
    const prior = await readNewestProbeRows(db, id);
    assert.equal(legacyRuleFailKind(prior[0]!), null);
    const sqlKind = rows<{ kind: string | null }>(
      await db.execute(sql`
        SELECT ${legacyRuleFailKindSql("p", "e")} AS kind
        FROM x402_l0_probes p JOIN x402_endpoints e ON e.id = p.endpoint_id
        WHERE p.endpoint_id = ${id}::uuid ORDER BY p.probed_at DESC LIMIT 1
      `),
    )[0]!.kind;
    assert.equal(sqlKind, null);
  });

  test("4c: stale_declaration_mismatch の訂正文は 2026-12-10 の文だけ（09-29 を含まない）", async () => {
    const { ruleChangeCorrection } = await import("@/lib/observatory/l0-rule-change");
    const c = ruleChangeCorrection({
      endpointId: "e1",
      before: "fail",
      after: "pass",
      kinds: ["stale_declaration_mismatch"],
      newFailReason: null,
    });
    assert.ok(c);
    assert.match(c.after.note, /2026-12-10/);
    assert.doesNotMatch(c.after.note, /2026-09-29/);
    // 訂正の説明は今の動きと合う: 価格は比べない・payTo/network の違いは unverified。
    assert.match(c.after.note, /unverified \(stale_declaration\)/);
    assert.match(c.after.note, /payTo or network/);
    assert.doesNotMatch(c.after.note, /does not compare a stale catalog declaration to the live challenge/);
  });

  async function staleEndpointWithPasses(key: string): Promise<string> {
    await insertPass(1, "2030-06-02T00:00:00.000Z", "2030-06-02T01:00:00.000Z", false);
    await insertPass(2, "2030-06-03T00:00:00.000Z", "2030-06-03T01:00:00.000Z", false);
    await insertPass(3, "2030-06-04T00:00:00.000Z", "2030-06-04T01:00:00.000Z", false);
    return insertEndpoint(key, CDP, LAST_SEEN);
  }

  test("4b: 各経路で鮮度付き target を渡し、古い宣言では price_mismatch にしない", async () => {
    const { db, sql, rows } = await loadHelpers();
    const { probeEndpoint } = await import("@/lib/observatory/l0-probe");
    const { attachDeclarationFreshness, declarationFreshnessSelectSql, loadProbeTargetForEndpoint } = await import(
      "@/lib/observatory/declaration-current"
    );
    const fetch402Double = async () =>
      new Response(challengeBody("20000"), { status: 402, headers: { "content-type": "application/json" } });
    const assertNotPriceMismatch = async (target: Awaited<ReturnType<typeof loadProbeTargetForEndpoint>>, label: string) => {
      assert.ok(target?.declarationNotCurrent, `${label}: declarationNotCurrent`);
      const r = await probeEndpoint(target!, { fetchImpl: fetch402Double });
      assert.notEqual(r.failReason, "price_mismatch", label);
    };

    await reset();
    const id = await staleEndpointWithPasses("wire-base");
    await assertNotPriceMismatch(await loadProbeTargetForEndpoint(db, id), "loadProbeTargetForEndpoint");

    await reset();
    const idReq = await staleEndpointWithPasses("wire-req");
    const reqRow = rows<Record<string, unknown>>(
      await db.execute(sql`
        SELECT e.resource_url, e.method, e.pay_to, e.network, e.price_amount, e.price_asset, e.source,
               ${declarationFreshnessSelectSql("e")}
        FROM x402_endpoints e WHERE e.id = ${idReq}::uuid
      `),
    )[0]!;
    await assertNotPriceMismatch(
      attachDeclarationFreshness(
        {
          resourceUrl: String(reqRow.resource_url),
          method: (reqRow.method as string | null) ?? null,
          payTo: (reqRow.pay_to as string | null) ?? null,
          network: (reqRow.network as string | null) ?? null,
          priceAmount: (reqRow.price_amount as string | null) ?? null,
          priceAsset: (reqRow.price_asset as string | null) ?? null,
          source: (reqRow.source as string | null) ?? null,
        },
        reqRow,
      ),
      "requests attachDeclarationFreshness",
    );

    await reset();
    const idRunner = await staleEndpointWithPasses("wire-runner");
    const runnerRow = rows<Record<string, unknown>>(
      await db.execute(sql`
        SELECT e.id::text AS id, e.resource_url, e.method, e.pay_to, e.network, e.price_amount, e.price_asset, e.source,
               ${declarationFreshnessSelectSql("e")}
        FROM x402_endpoints e WHERE e.id = ${idRunner}::uuid
      `),
    )[0]!;
    const runnerTarget = attachDeclarationFreshness(
      {
        resourceUrl: String(runnerRow.resource_url),
        method: (runnerRow.method as string | null) ?? null,
        payTo: (runnerRow.pay_to as string | null) ?? null,
        network: (runnerRow.network as string | null) ?? null,
        priceAmount: (runnerRow.price_amount as string | null) ?? null,
        priceAsset: (runnerRow.price_asset as string | null) ?? null,
        source: (runnerRow.source as string | null) ?? null,
      },
      runnerRow,
    );
    await assertNotPriceMismatch(runnerTarget, "probe-runner mapRow");

    await reset();
    const idReprobe = await staleEndpointWithPasses("wire-reprobe");
    const { selectRuleChangeTargets } = await import("@/lib/observatory/l0-rule-change-reprobe");
    const meta = {
      bodyBytes: 100,
      declared: { amount: "10000", asset: ASSET, network: NET, payTo: PAY },
      offered: [{ amount: "20000", asset: ASSET, network: NET, payTo: PAY }],
    };
    await db.execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status, fail_reason, raw_response_meta)
      VALUES (${idReprobe}::uuid, '2030-06-10T12:00:00.000Z'::timestamptz, 'GET', 'fail', 402, 'price_mismatch', ${JSON.stringify(meta)}::jsonb),
             (${idReprobe}::uuid, '2030-06-09T12:00:00.000Z'::timestamptz, 'GET', 'fail', 402, 'price_mismatch', ${JSON.stringify(meta)}::jsonb)
    `);
    const targets = await selectRuleChangeTargets(10);
    const t = targets.find((x) => x.id === idReprobe);
    assert.ok(t?.declarationNotCurrent, "rule-change-reprobe target");
    const rRe = await probeEndpoint(t, { fetchImpl: fetch402Double });
    assert.notEqual(rRe.failReason, "price_mismatch", "rule-change-reprobe");

    await reset();
    const idDispute = await staleEndpointWithPasses("wire-dispute");
    const disputeTarget =
      (await loadProbeTargetForEndpoint(db, idDispute)) ??
      (() => {
        throw new Error("disputes loadProbeTargetForEndpoint");
      })();
    await assertNotPriceMismatch(disputeTarget, "disputes loadProbeTargetForEndpoint");

    await reset();
    const idPri = await staleEndpointWithPasses("wire-priority");
    await assertNotPriceMismatch(await loadProbeTargetForEndpoint(db, idPri), "priority-retest loadProbeTargetFrom");

    await reset();
    const idDemo = await staleEndpointWithPasses("wire-demo");
    const { runDemoL0 } = await import("@/lib/demo/verify");
    const demo = await runDemoL0(idDemo, { fetchImpl: fetch402Double });
    assert.equal(demo.ok, true);
    if (demo.ok) {
      assert.notEqual(demo.probe.failReason, "price_mismatch", "demo/verify");
      assert.ok(demo.probe.rawResponseMeta?.declarationNotCurrent);
    }
  });

  test("6: 公開中 fail（宣言が今でない時の price_mismatch）→ 測り直し対象", async () => {
    await reset();
    const { db, sql, rows } = await loadHelpers();
    const { legacyRuleFailKind, needsRuleChangeReprobe, readNewestProbeRows } = await import("@/lib/observatory/l0-rule-change");
    await insertPass(1, "2030-06-02T00:00:00.000Z", "2030-06-02T01:00:00.000Z", false);
    await insertPass(2, "2030-06-03T00:00:00.000Z", "2030-06-03T01:00:00.000Z", false);
    await insertPass(3, "2030-06-04T00:00:00.000Z", "2030-06-04T01:00:00.000Z", false);
    const id = await insertEndpoint("reprobe-yes", CDP, LAST_SEEN);
    const meta = {
      bodyBytes: 100,
      declared: { amount: "10000", asset: ASSET, network: NET, payTo: PAY },
      offered: [{ amount: "20000", asset: ASSET, network: NET, payTo: PAY }],
    };
    await db.execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status, fail_reason, raw_response_meta)
      VALUES (${id}::uuid, '2030-06-10T12:00:00.000Z'::timestamptz, 'GET', 'fail', 402, 'price_mismatch', ${JSON.stringify(meta)}::jsonb),
             (${id}::uuid, '2030-06-09T12:00:00.000Z'::timestamptz, 'GET', 'fail', 402, 'price_mismatch', ${JSON.stringify(meta)}::jsonb)
    `);
    const prior = await readNewestProbeRows(db, id);
    assert.equal(needsRuleChangeReprobe(prior), true);
    assert.equal(legacyRuleFailKind(prior[0]!), "stale_declaration_mismatch");
    const sqlKind = rows<{ kind: string | null }>(
      await db.execute(sql`
        SELECT ${(await import("@/lib/observatory/l0-rule-change")).legacyRuleFailKindSql("p", "e")} AS kind
        FROM x402_l0_probes p JOIN x402_endpoints e ON e.id = p.endpoint_id
        WHERE p.endpoint_id = ${id}::uuid ORDER BY p.probed_at DESC LIMIT 1
      `),
    )[0]!.kind;
    assert.equal(sqlKind, "stale_declaration_mismatch");
  });

  test("7: 宣言が今の時に取った price_mismatch は測り直し対象にしない", async () => {
    await reset();
    const { db, sql } = await loadHelpers();
    const { needsRuleChangeReprobe, readNewestProbeRows } = await import("@/lib/observatory/l0-rule-change");
    await insertPass(1, "2030-06-02T00:00:00.000Z", "2030-06-02T01:00:00.000Z", false);
    await insertPass(2, "2030-06-03T00:00:00.000Z", "2030-06-03T01:00:00.000Z", false);
    const id = await insertEndpoint("reprobe-no", CDP, LAST_SEEN);
    const meta = {
      bodyBytes: 100,
      declared: { amount: "10000", asset: ASSET, network: NET, payTo: PAY },
      offered: [{ amount: "20000", asset: ASSET, network: NET, payTo: PAY }],
    };
    await db.execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status, fail_reason, raw_response_meta)
      VALUES (${id}::uuid, '2030-06-10T12:00:00.000Z'::timestamptz, 'GET', 'fail', 402, 'price_mismatch', ${JSON.stringify(meta)}::jsonb),
             (${id}::uuid, '2030-06-09T12:00:00.000Z'::timestamptz, 'GET', 'fail', 402, 'price_mismatch', ${JSON.stringify(meta)}::jsonb)
    `);
    assert.equal(needsRuleChangeReprobe(await readNewestProbeRows(db, id)), false);
  });

  test("8: 402 が無い・宣言が今でない → 今までどおり no_402", async () => {
    await reset();
    await insertPass(1, "2030-06-02T00:00:00.000Z", "2030-06-02T01:00:00.000Z", false);
    await insertPass(2, "2030-06-03T00:00:00.000Z", "2030-06-03T01:00:00.000Z", false);
    await insertPass(3, "2030-06-04T00:00:00.000Z", "2030-06-04T01:00:00.000Z", false);
    const id = await insertEndpoint("no402", CDP, LAST_SEEN);
    const r = await probeLoaded(id, 200, "{}");
    assert.equal(r.verdict, "fail");
    assert.equal(r.failReason, "no_402");
  });

  test("前提: started_at 基準と pass_seq 基準の強い周回数は一致する", async () => {
    await reset();
    const { db, sql, rows } = await loadHelpers();
    const id = await insertEndpoint("parity", CDP, LAST_SEEN);
    await db.execute(sql`UPDATE x402_endpoints SET last_seen_pass = 2 WHERE id = ${id}::uuid`);
    await insertPass(3, "2030-06-03T00:00:00.000Z", "2030-06-03T01:00:00.000Z", false);
    await insertPass(4, "2030-06-04T00:00:00.000Z", "2030-06-04T01:00:00.000Z", false);
    const [row] = rows<{ by_started: number; by_seq: number }>(
      await db.execute(sql`
        SELECT
          (SELECT count(*)::int FROM x402_catalog_passes p WHERE p.source = ${CDP} AND NOT p.weak AND p.started_at > e.last_seen_at) AS by_started,
          (SELECT count(*)::int FROM x402_catalog_passes p WHERE p.source = ${CDP} AND NOT p.weak AND p.pass_seq > coalesce(e.last_seen_pass, 0)) AS by_seq
        FROM x402_endpoints e WHERE e.id = ${id}::uuid
      `),
    );
    assert.equal(row!.by_started, row!.by_seq);
    assert.equal(row!.by_started, 2);
  });
}