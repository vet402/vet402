// ============================================================
// 2026-12-30.1（l2_example_mismatch）: 購入の行と目録を DB に置き、判定を答える入口が同じ結論になることを見る。
//   - decide()・/check・/decision（別名と resource_id）・/check/presign・/check/batch・MCP の check と safe_pay_plan
//   - 必須の印のあるキーの欠け・両方の欠け・hash の無い行は BLOCK
//   - 不一致の兄弟の購入は、この出品の L2 に入らない
//   - 発効より前の時刻では前の版の答え
//
// Run: TEST_DATABASE_URL=postgres://localhost/<test db> \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/l2-example-keys-1230.pg.test.ts
// ============================================================
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { checkPath, freshIp } from "./parity-entries";
import { L2_EXAMPLE_KEYS_RULES_ROW } from "@/lib/decision/rules-version";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l2 example keys (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.DECISION_KEYLESS_READ = "1";
  delete process.env.KEYLESS_DAILY_X402;

  const EFFECTIVE = Date.parse(L2_EXAMPLE_KEYS_RULES_ROW.effectiveAtUtc);
  const REAL_NOW = Date.now();
  const AFTER = Math.max(REAL_NOW, EFFECTIVE) + 60_000;
  const BEFORE = EFFECTIVE - 60_000;
  const HASH = "ab".repeat(32);
  const PAY = "0x00000000000000000000000000000000000000d1";
  /** 公開面に出てはならない語（402 の節と見本の値に入れておく）。 */
  const MARK = "l2ex-internal-mark";
  const SCHEMA = { properties: { output: { properties: { example: { required: ["id"], properties: { id: {}, name: {} } } } } } };

  const truncate = async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    await getDb()!.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, decision_usage_daily, ip_rate_limits RESTART IDENTITY CASCADE`);
  };
  after(truncate);

  let seq = 0;
  async function seed(missing: string[], opts: { exampleHash?: string | null; status?: string; path?: string; url?: string; key?: string; liveRequired?: unknown; liveSchema?: unknown; evidence?: boolean } = {}) {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { resourceId } = await import("@/lib/ids/canonical");
    const db = getDb()!;
    seq++;
    const url = opts.url ?? `https://l2ex${seq}.example/api`;
    const at = new Date(REAL_NOW - 3_600_000);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        source: opts.key ?? "circle_discovery",
        resourceKey: url.replace("https://", ""),
        resourceUrl: url,
        canonicalUrl: url,
        resourceId: resourceId("GET", url),
        method: "GET",
        network: "eip155:8453",
        payTo: PAY,
        payeeId: `eip155:8453:${PAY}`,
        priceAmount: "1000",
        status: "active",
        declaredSchema: SCHEMA,
      })
      .returning();
    await db.insert(schema.x402L0Probes).values({ endpointId: ep.id, method: "GET", verdict: "pass", probedAt: at });
    if (opts.status !== "none") {
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep.id,
        attemptedAt: at,
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        amountUnits: BigInt(1000) as never,
        payTo: PAY,
        settlementVerifiedAt: at,
        l2Schema: "mismatch",
        ...(opts.evidence === false
          ? {}
          : {
              challenge402: {
                document: {
                  extensions: {
                    bazaar: {
                      info: { output: { example: { id: MARK, name: MARK } } },
                      schema: opts.liveSchema ?? { properties: { output: { properties: { example: { description: MARK, required: opts.liveRequired ?? ["id"], properties: { id: {}, name: {} } } } } } },
                    },
                  },
                },
              },
            }),
        rawResponseMeta: {
          l2: {
            missing,
            declarationHash: HASH,
            responseHash: "cd".repeat(32),
            reason: "missing_keys",
            ...(opts.exampleHash === null ? {} : { liveOutputExample: { exampleHash: opts.exampleHash ?? HASH } }),
          },
          contentType: "application/json",
        },
        txHash: `0x${seq.toString(16).padStart(64, "0")}`,
        network: "eip155:8453",
      });
    }
    return { id: ep.id as string, url };
  }

  type Answer = { recommendation?: string | null; reason_codes?: string[]; facts?: { l2?: { missing_keys?: string[] | null } } };

  async function entries(id: string, url: string): Promise<Record<string, Answer>> {
    const { NextRequest } = await import("next/server");
    const { resourceId } = await import("@/lib/ids/canonical");
    const { decide, invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller, safePayPlanOf } = await import("@/lib/mcp/tools");
    const { handleCheck } = await import("@/lib/api/check-handler");
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const { handlePresign } = await import("@/lib/api/presign-handler");
    const { handleCheckBatch } = await import("@/lib/api/check-batch-handler");
    const { readRecordPageCheck } = await import("@/lib/verdict/record-page-check");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const decisionRoute = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    setAfterResponseSchedulerForTest(() => {});
    __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
    invalidateDecisionCache();
    const deps = () => ({ ...mcpDeps(), captureUsageNetwork: () => {} });
    const get = (u: string) => new NextRequest(u, { headers: { "x-real-ip": freshIp() } });
    const post = (path: string, body: unknown) =>
      new Request(`https://vet402.com${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const json = async (r: Response) => {
      const text = await r.text();
      assert.equal(r.status, 200, text.slice(0, 300));
      return JSON.parse(text) as Answer;
    };
    const challenge = {
      x402Version: 2,
      resource: { url, mimeType: "application/json" },
      accepts: [{ scheme: "exact", network: "eip155:8453", payTo: PAY, asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "1000" }],
    };
    const seller = await checkSeller(deps(), { url, method: "GET" });
    const plan = safePayPlanOf(url, seller) as unknown as { recommendation?: string; seller?: Answer };
    const rid = resourceId("GET", url);
    const batch = (await (
      await handleCheckBatch(post("/api/v1/check/batch", { items: [{ url }] }), { apiKeyId: "11111111-1111-4111-8111-111111111111", plan: "pro" }, deps())
    ).json()) as { items: Answer[] };
    const page = (await readRecordPageCheck(url, { observatoryId: id, method: "GET" })) as unknown as Record<string, unknown>;
    return {
      decide: (await decide({ role: "payer", observatoryId: id, operatorBlacklist: false, skipScore: true })) as unknown as Answer,
      check: await json(await handleCheck(get(checkPath(url, "GET")), deps())),
      decision_alias: await json(await handleKeylessCheckRoute(get(checkPath(url, "GET").replace("/check?", "/decision?")), "rest:decision")),
      resource_decision: await json(
        await decisionRoute.GET(get(`https://vet402.com/api/v1/resources/${rid}/decision?role=payer`), { params: Promise.resolve({ resourceId: rid }) }),
      ),
      presign: await json(await handlePresign(post("/api/v1/check/presign", { challenge, url, method: "GET" }), deps())),
      batch: batch.items[0]!,
      mcp_check: seller as unknown as Answer,
      mcp_safe_pay_plan: { ...(plan.seller ?? (seller as unknown as Answer)), recommendation: plan.recommendation ?? plan.seller?.recommendation ?? seller.recommendation },
      record_page: ((page.check ?? page.answer ?? page.body ?? page) as Answer),
    };
  }

  test("入口が同じ結論: 見本だけのキーは WARN、必須・両方・hash の無い行は BLOCK", async (t) => {
    await truncate();
    t.mock.timers.enable({ apis: ["Date"], now: AFTER });
    for (const [name, missing, exampleHash, want, over] of [
      ["見本だけ", ["name"], HASH, "WARN", {}],
      ["必須", ["id"], HASH, "BLOCK", {}],
      ["両方", ["id", "name"], HASH, "BLOCK", {}],
      ["hash なし", ["name"], null, "BLOCK", {}],
      ["hash 不一致", ["name"], "ef".repeat(32), "BLOCK", {}],
      ["402 だけが必須と印している", ["name"], HASH, "BLOCK", { liveRequired: ["name"] }],
      ...["$ref", "allOf", "anyOf", "oneOf", "if"].flatMap((k) => {
        const mark = { [k]: k === "$ref" ? "#/x" : [{ required: ["name"] }] };
        return [
          [`402 の output の ${k}（節なし）`, ["name"], HASH, "BLOCK", { liveSchema: { properties: { output: mark } } }],
          [`402 の output の ${k}（節あり）`, ["name"], HASH, "BLOCK", { liveSchema: { properties: { output: { ...mark, properties: { example: { required: ["id"] } } } } } }],
          [`402 の schema の ${k}（節なし）`, ["name"], HASH, "BLOCK", { liveSchema: mark }],
        ] as const;
      }),
      ["402 の schema に出力の節が無く、参照も組み合わせも無い", ["name"], HASH, "WARN", { liveSchema: { properties: { input: { type: "object" } } } }],
      ["402 の記録が無い", ["name"], HASH, "BLOCK", { evidence: false }],
    ] as const) {
      const { id, url } = await seed([...missing], { exampleHash, ...over });
      const all = await entries(id, url);
      // 公開面に出ない: 判定が読む 402 の節と見本は、どの入口の答えにも載らない。
      for (const [entry, a] of Object.entries(all)) assert.ok(!/l2ex-internal-mark|live402Output|live_output_|catalogRequired/.test(JSON.stringify(a)), `${name} | ${entry}: 内部の材料が出ない`);
      for (const [entry, a] of Object.entries(all)) {
        assert.equal(a.recommendation, want, `${name} | ${entry} | ${a.reason_codes?.join(",")}`);
        assert.ok(a.reason_codes?.includes("l2_mismatch"), `${name} | ${entry}`);
        assert.equal(a.reason_codes?.includes("l2_example_mismatch"), want === "WARN", `${name} | ${entry}`);
      }
      assert.deepEqual(all.decide!.facts?.l2?.missing_keys, [...missing]);
      assert.deepEqual(all.resource_decision!.facts?.l2?.missing_keys, [...missing]);
      // 文は数だけを書き、名前は decision の facts.l2.missing_keys にデータとして出る。
      for (const entry of ["check", "mcp_check"]) {
        assert.match(JSON.stringify(all[entry]), new RegExp(`${missing.length} declared keys? (is|are) missing, named in facts\\.l2\\.missing_keys`), `${name} | ${entry}`);
      }
    }
  });

  test("発効より前の時刻: 同じ行が前の版の答え（BLOCK・新しい語なし）", async (t) => {
    await truncate();
    const { id, url } = await seed(["name"]);
    t.mock.timers.enable({ apis: ["Date"], now: BEFORE });
    for (const [entry, a] of Object.entries(await entries(id, url))) {
      assert.equal(a.recommendation, "BLOCK", entry);
      assert.ok(!a.reason_codes?.includes("l2_example_mismatch"), entry);
    }
  });

  test("兄弟の出品の不一致は、この出品の L2 に入らない（BLOCK にも l2_example_mismatch にもならない）", async (t) => {
    await truncate();
    t.mock.timers.enable({ apis: ["Date"], now: AFTER });
    const url = "https://l2ex-sibling.example/api";
    await seed(["name"], { url, key: "circle_discovery" });
    const own = await seed([], { url, key: "payai", status: "none" });
    const { decide, invalidateDecisionCache } = await import("@/lib/decision/decide");
    invalidateDecisionCache();
    const d = (await decide({ role: "payer", observatoryId: own.id, operatorBlacklist: false, skipScore: true }))!;
    assert.ok(!d.reason_codes.some((c) => c === "l2_mismatch" || c === "l2_example_mismatch"), d.reason_codes.join(","));
    assert.notEqual(d.recommendation, "BLOCK");
  });

  test("ホームの見本の行も同じ門を通す（発効の前は BLOCK・後は WARN の候補として確かめに行く）", async (t) => {
    await truncate();
    await seed(["name"]);
    const { readHomeVerdictSamples } = await import("@/lib/observatory/home-verdict-samples");
    t.mock.timers.enable({ apis: ["Date"], now: BEFORE });
    assert.equal(await readHomeVerdictSamples(async () => "WARN"), null);
    t.mock.timers.setTime(AFTER);
    assert.deepEqual((await readHomeVerdictSamples(async () => "WARN"))?.rows.map((r) => r.recommendation), ["WARN"]);
  });

  test("ホームの見本の行: 目録の必須の印も読み、判定と同じ語の候補にする", async (t) => {
    await truncate();
    await seed(["id"]);
    const { readHomeVerdictSamples } = await import("@/lib/observatory/home-verdict-samples");
    t.mock.timers.enable({ apis: ["Date"], now: AFTER });
    assert.deepEqual((await readHomeVerdictSamples())?.rows.map((r) => r.recommendation), ["BLOCK"]);
    await truncate();
    await seed(["name"]);
    assert.deepEqual((await readHomeVerdictSamples())?.rows.map((r) => r.recommendation), ["WARN"]);
  });
}
