// ============================================================
// D2 S0（2026-12-10）: 入口の間の一致を毎回試す差分試験（設計書 §4）。
//
// 世界 W1〜W10（tests/parity-worlds.ts）を試験 DB に入れ、入口の写し（tests/parity-entries.ts）に同じ問いを流す。
//   - URL で問う入口（check・decision 別名・MCP check・safe_pay_plan・resolve・resources/{rid}/decision）は、
//     check と同じ出品・同じ判定・同じ理由コード・同じ理由の文を答える
//   - id で名指しする入口（記録ページ・カードの再読・/sellers の行）は、その出品について答える
//   - W9 は同期（last_seen の入れ替え）の前後で同じ答え
// 今の食い違いは設計書の D 番号つきの「既知の差」（KNOWN）として todo の小試験に出す（落ちても全体は落とさない）。
// KNOWN に無い食い違いは落とす。直った既知の差は todo が通り、diagnostic に「消えた」と出る。
//
// Run（新しい手元 DB。本番 DB は使わない）:
//   createdb vet402_parity_1210 && npx drizzle-kit push --dialect=postgresql --schema=./src/lib/db/schema.ts --url=postgres:///vet402_parity_1210 --force
//   env -u DATABASE_URL TEST_DATABASE_URL=postgres:///vet402_parity_1210 npx tsx --test --test-concurrency=1 --test-force-exit tests/parity-answer.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { WORLDS, seedWorld, type World } from "./parity-worlds";
import { LISTING_ENTRIES, URL_ENTRIES, checkPath, freshIp, normCheck, normDecision, type EntryName, type Norm } from "./parity-entries";

const TEST_DB = process.env.TEST_DATABASE_URL;

/**
 * 既知の差（S0 の時点・origin/main df7a9c6b）。鍵は `世界|問い|入口`、値は設計書 §1 の D 番号と一言。
 * 直す段（S2・S3）でここから消す。
 */
export const KNOWN: Readonly<Record<string, string>> = {};

type Diff = { key: string; detail: string };

if (!TEST_DB) {
  test("parity answer (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.DECISION_KEYLESS_READ = "1";
  delete process.env.KEYLESS_DAILY_X402;

  test("parity: W1〜W10 × 入口の写し", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { NextRequest } = await import("next/server");
    const { canonicalUrl, resourceId } = await import("@/lib/ids/canonical");
    const { decisionCache } = await import("@/lib/decision/cache");
    const { mcpDeps, setMcpDepsForTest } = await import("@/lib/mcp/deps");
    const { checkSeller, safePayPlanOf } = await import("@/lib/mcp/tools");
    const { handleCheck } = await import("@/lib/api/check-handler");
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const { readRecordPageCheck } = await import("@/lib/verdict/record-page-check");
    const resolveRoute = await import("@/app/api/v1/resolve/route");
    const resourceDecisionRoute = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    setAfterResponseSchedulerForTest(() => {});
    const db = getDb()!;
    const deps = () => ({ ...mcpDeps(), captureUsageNetwork: () => {} });

    const NOW = new Date();
    const EMPTY: Norm = { observatory_id: null, recommendation: null, reason_codes: "", texts: "" };

    async function readJson(res: Response): Promise<{ status: number; body: Record<string, unknown> }> {
      const text = await res.text();
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        body = { raw: text.slice(0, 200) };
      }
      return { status: res.status, body };
    }
    const req = (url: string) => new NextRequest(url, { headers: { "x-real-ip": freshIp() } });

    async function urlEntry(entry: EntryName, url: string, method?: string): Promise<Norm & { status?: number }> {
      switch (entry) {
        case "check": {
          const { status, body } = await readJson(await handleCheck(req(checkPath(url, method)), deps()));
          return status === 200 ? normCheck(body) : { ...EMPTY, status };
        }
        case "decision_alias": {
          const r = req(checkPath(url, method).replace("/api/v1/check?", "/api/v1/decision?"));
          const { status, body } = await readJson(await handleKeylessCheckRoute(r, "rest:decision"));
          return status === 200 ? normCheck(body) : { ...EMPTY, status };
        }
        case "mcp_check":
          return normCheck((await checkSeller(deps(), method ? { url, method } : { url })) as never);
        case "mcp_safe_pay": {
          const seller = await checkSeller(deps(), method ? { url, method } : { url });
          const plan = safePayPlanOf(url, seller) as unknown as Record<string, unknown>;
          // safe_pay_plan は check の答えを包む。判定の欄は seller のものをそのまま運ぶので、組は seller から作り、
          // plan が別の判定を名乗っていないかだけを足して見る。
          const n = normCheck(seller as never);
          const planRec = (plan.recommendation as string | undefined) ?? (plan.seller as { recommendation?: string } | undefined)?.recommendation;
          return planRec !== undefined && planRec !== n.recommendation ? { ...n, recommendation: `plan:${planRec}` } : n;
        }
        case "resolve": {
          const p = new URLSearchParams({ q: url });
          if (method) p.set("method", method);
          const { status, body } = await readJson(await resolveRoute.GET(req(`https://vet402.com/api/v1/resolve?${p}`)));
          const resource = body.resource as { observatory_id?: string } | undefined;
          return { ...EMPTY, observatory_id: status === 200 ? resource?.observatory_id ?? null : null };
        }
        case "resource_decision": {
          // D29: クエリ込みの resource_id は目録の行と一致しない。check と同じ出品の正規 resource_id で decision を読む（設計書 §2.3.4・§2.4）。
          const viaCheck = await urlEntry("check", url, method);
          if (!viaCheck.observatory_id) return { ...EMPTY, status: 404 };
          const epRaw = await db.execute(sql`SELECT resource_id FROM x402_endpoints WHERE id = ${viaCheck.observatory_id}::uuid LIMIT 1`);
          const epRows = (Array.isArray(epRaw) ? epRaw : (epRaw as unknown as { rows: { resource_id: string }[] }).rows) as {
            resource_id: string;
          }[];
          const rid = epRows[0]?.resource_id;
          if (!rid) return { ...EMPTY, status: 404 };
          return resourceDecisionById(rid);
        }
        default:
          throw new Error(`not a url entry: ${entry}`);
      }
    }

    async function resourceDecisionById(rid: string): Promise<Norm & { status?: number }> {
      const r = req(`https://vet402.com/api/v1/resources/${rid}/decision?role=payer`);
      const { status, body } = await readJson(await resourceDecisionRoute.GET(r, { params: Promise.resolve({ resourceId: rid }) }));
      return status === 200 ? normDecision(body) : { ...EMPTY, status };
    }

    async function listingEntry(entry: EntryName, row: { id: string; resource_url: string; resource_id: string; method: string }): Promise<Norm & { status?: number }> {
      const pinnedCheck = async () => {
        const p = new URLSearchParams({ url: row.resource_url, endpoint: row.id });
        if (row.method) p.set("method", row.method);
        const { status, body } = await readJson(
          await handleCheck(req(`https://vet402.com/api/v1/check?${p}`), deps(), { allowEndpointPin: true }),
        );
        return status === 200 ? normCheck(body) : { ...EMPTY, status };
      };
      switch (entry) {
        case "record_page": {
          // /observatory/e/[id]/page.tsx（S3）: readRecordPageCheck(url, { observatoryId, method })
          // 2026-12-22: カードが描かない2つの読み（代替の候補・同じ URL の他の出品）を、頁の配線ごと呼んでいないことも見る。
          const base = mcpDeps();
          const unused: string[] = [];
          setMcpDepsForTest({
            ...base,
            verdictAlternativesIndex: async () => (unused.push("alternatives"), null),
            sameResourceListings: async () => (unused.push("same_resource"), []),
          });
          try {
            const out = await readRecordPageCheck(row.resource_url, { timeoutMs: 30_000, observatoryId: row.id, method: row.method });
            assert.deepEqual(unused, [], "record page must not read what the card does not draw");
            return out ? normCheck(out as never) : EMPTY;
          } finally {
            setMcpDepsForTest(null);
          }
        }
        case "card_reread":
          // SellerVerdictCard（S3）: /api/v1/check?url=&method=&endpoint=<この出品の id>
          return pinnedCheck();
        case "sellers_row":
          // /sellers の行（S3）: ブラウザは decision ではなく endpoint 付き check を読む（設計書 §2.4）
          return pinnedCheck();
        default:
          throw new Error(`not a listing entry: ${entry}`);
      }
    }

    const diffs: Diff[] = [];
    const show = (n: Norm) => `${n.observatory_id ?? "-"} ${n.recommendation ?? "-"} [${n.reason_codes}]`;

    async function runQueries(w: World, phase: string): Promise<Record<string, Norm>> {
      const refs: Record<string, Norm> = {};
      for (const q of w.queries) {
        decisionCache.clear();
        const ref = await urlEntry("check", q.url, q.method);
        refs[q.label] = ref;
        for (const e of URL_ENTRIES) {
          if (e === "check") continue;
          if (e === "resource_decision" && !q.method) continue; // resource_id は method を含む（method なしの問いには写せない）
          const got = await urlEntry(e, q.url, q.method);
          const idOnly = e === "resolve";
          const same =
            got.observatory_id === ref.observatory_id &&
            (idOnly || (got.recommendation === ref.recommendation && got.reason_codes === ref.reason_codes && got.texts === ref.texts));
          if (!same) diffs.push({ key: `${w.id}|${q.label}${phase}|${e}`, detail: `check=${show(ref)} / ${e}=${show(got)}${idOnly ? "" : got.texts === ref.texts ? "" : " (文が違う)"}` });
        }
      }
      return refs;
    }

    for (const w of WORLDS) {
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, x402_resource_aliases, settlements, ip_rate_limits, runtime_flags, decision_lookups, decision_lookup_callers`);
      decisionCache.clear();
      const ids = await seedWorld(w, NOW);
      // D2 S3（設計書 §7）: nansen 写し W1 で URL は兄弟共通・endpoint は POST の sol・method=GET → 400 endpoint_mismatch
      if (w.id === "W1") {
        const url = w.listings[0]!.url;
        const mismatched = await readJson(
          await handleCheck(
            req(
              `https://vet402.com/api/v1/check?${new URLSearchParams({ url, endpoint: ids.sol!, method: "GET" })}`,
            ),
            deps(),
            { allowEndpointPin: true },
          ),
        );
        assert.equal(mismatched.status, 400);
        assert.equal(mismatched.body.error, "endpoint_mismatch");
      }
      const before = await runQueries(w, "");

      // 入力の変種: method なしの問いは、GET の出品があれば GET、無ければ POST の問いと同じ出品を答える（§2.3.3・MCP の公開文）
      const bare = w.queries.find((q) => !q.method);
      if (bare) {
        const hasGet = w.listings.some((l) => !l.pureOnly && l.method === "GET" && canonicalUrl(l.url)!.url === canonicalUrl(bare.url)!.url);
        const want = hasGet ? "GET" : "POST";
        const twin = w.queries.find((q) => q.method === want && canonicalUrl(q.url)!.url === canonicalUrl(bare.url)!.url);
        if (twin && before[bare.label].observatory_id !== before[twin.label].observatory_id) {
          diffs.push({ key: `${w.id}|${bare.label}~${twin.label}|check`, detail: `${bare.label}=${show(before[bare.label])} / ${twin.label}=${show(before[twin.label])}` });
        }
      }

      // 名指しの入口: 各出品について、その出品の id を答えるか
      const rowsRaw = await db.execute(
        sql`SELECT id::text AS id, resource_url, resource_id, coalesce(method, 'GET') AS method FROM x402_endpoints ORDER BY id`,
      );
      const rows = (Array.isArray(rowsRaw) ? rowsRaw : (rowsRaw as { rows: unknown[] }).rows) as {
        id: string;
        resource_url: string;
        resource_id: string;
        method: string;
      }[];
      const keyOf = Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k]));
      for (const row of rows) {
        for (const e of LISTING_ENTRIES) {
          decisionCache.clear();
          const got = await listingEntry(e, row);
          if (got.observatory_id !== row.id) diffs.push({ key: `${w.id}|listing:${keyOf[row.id]}|${e}`, detail: `want ${row.id} / ${e}=${show(got)}` });
          // 2026-12-22: 記録ページは別の読み方をするので、判定・理由コード・理由の文も endpoint 付き check と比べる。
          if (e === "record_page") {
            decisionCache.clear();
            const ref = await listingEntry("card_reread", row);
            if (got.recommendation !== ref.recommendation || got.reason_codes !== ref.reason_codes || got.texts !== ref.texts) {
              diffs.push({ key: `${w.id}|listing:${keyOf[row.id]}|${e}|verdict`, detail: `check=${show(ref)} / ${e}=${show(got)}` });
            }
          }
        }
      }

      if (w.resyncSwap) {
        const [a, b] = w.resyncSwap;
        await db.execute(sql`UPDATE x402_endpoints SET last_seen_at = CASE id WHEN ${ids[a]}::uuid THEN ${new Date(NOW.getTime() - 60_000).toISOString()}::timestamptz ELSE ${new Date(NOW.getTime() - 3 * 86_400_000).toISOString()}::timestamptz END WHERE id IN (${ids[a]}::uuid, ${ids[b]}::uuid)`);
        // 同期の後の要求は別のインスタンスに落ちうる: プロセス内のキャッシュを消して読み直す
        decisionCache.clear();
        const after = await runQueries(w, "@after-sync");
        for (const q of w.queries) {
          if (before[q.label].observatory_id !== after[q.label].observatory_id) {
            diffs.push({ key: `${w.id}|${q.label}@sync|check`, detail: `before=${show(before[q.label])} / after=${show(after[q.label])}` });
          }
        }
      }
    }

    const seen = new Set<string>();
    const unknown: Diff[] = [];
    for (const d of diffs) {
      seen.add(d.key);
      if (KNOWN[d.key]) {
        await t.test(`${KNOWN[d.key]} — ${d.key}`, { todo: KNOWN[d.key] }, () => assert.fail(d.detail));
      } else {
        unknown.push(d);
      }
    }
    for (const k of Object.keys(KNOWN)) if (!seen.has(k)) t.diagnostic(`既知の差が消えた（KNOWN から外す）: ${k} ${KNOWN[k]}`);
    t.diagnostic(`diffs=${diffs.length} known=${diffs.length - unknown.length} unknown=${unknown.length}`);
    assert.deepEqual(unknown, [], "KNOWN に無い食い違い");
  });
}
