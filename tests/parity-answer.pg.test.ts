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
export const KNOWN: Readonly<Record<string, string>> = {
  "W1|listing:base|record_page": "D05 記録ページのサーバーの読みが URL だけで引き、兄弟の出品を描く",
  "W1|listing:base|card_reread": "D06 カードの再読が /api/v1/check?url= だけで読み直し、兄弟の出品を描く",
  "W1|listing:mpp|record_page": "D05 記録ページのサーバーの読みが URL だけで引き、兄弟の出品を描く",
  "W1|listing:mpp|card_reread": "D06 カードの再読が /api/v1/check?url= だけで読み直し、兄弟の出品を描く",
  "W1|listing:mpp|sellers_row": "D12 /sellers の行が resource_id の経路（D03）で、兄弟のどれかの判定を出す",
  "W1|listing:sol|sellers_row": "D12 /sellers の行が resource_id の経路（D03）で、兄弟のどれかの判定を出す",
  "W1|method なし~POST|check": "D01 method なしと method=POST で別の出品（bestRowForResourceId と resourceRow）",
  "W2|listing:post|record_page": "D05 記録ページのサーバーの読みが URL だけで引き、兄弟の出品を描く",
  "W2|listing:post|card_reread": "D06 カードの再読が /api/v1/check?url= だけで読み直し、兄弟の出品を描く",
  "W4|listing:a|record_page": "D05 記録ページのサーバーの読みが URL だけで引き、兄弟の出品を描く",
  "W4|listing:a|card_reread": "D06 カードの再読が /api/v1/check?url= だけで読み直し、兄弟の出品を描く",
  "W4|listing:b|sellers_row": "D12 /sellers の行が resource_id の経路（D03）で、兄弟のどれかの判定を出す",
  "W4|クエリ付き・GET|resource_decision": "D29（新規）resources/{rid}/decision はクエリ付き URL の規則2を通らず 404、check は規則2で出品を答える",
  "W8|listing:active_a|sellers_row": "D12 /sellers の行が resource_id の経路（D03）で、兄弟のどれかの判定を出す",
  "W8|listing:active_b|record_page": "D05 記録ページのサーバーの読みが URL だけで引き、兄弟の出品を描く",
  "W8|listing:active_b|card_reread": "D06 カードの再読が /api/v1/check?url= だけで読み直し、兄弟の出品を描く",
  "W8|listing:delisted|record_page": "D05 記録ページのサーバーの読みが URL だけで引き、兄弟の出品を描く",
  "W8|listing:delisted|card_reread": "D06 カードの再読が /api/v1/check?url= だけで読み直し、兄弟の出品を描く",
  "W8|listing:delisted|sellers_row": "D12 /sellers の行が resource_id の経路（D03）で、兄弟のどれかの判定を出す",
  "W9|listing:base|record_page": "D05 記録ページのサーバーの読みが URL だけで引き、兄弟の出品を描く",
  "W9|listing:base|card_reread": "D06 カードの再読が /api/v1/check?url= だけで読み直し、兄弟の出品を描く",
  "W9|listing:sol|sellers_row": "D12 /sellers の行が resource_id の経路（D03）で、兄弟のどれかの判定を出す",
  "W9|method なし@sync|check": "D07 同期で last_seen が入れ替わると method なしの答えの出品が入れ替わる",
  "W9|method なし~POST|check": "D01 method なしと method=POST で別の出品（bestRowForResourceId と resourceRow）",
};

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
    const { mcpDeps } = await import("@/lib/mcp/deps");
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
          const rid = resourceId(method ?? "GET", url);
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

    async function listingEntry(entry: EntryName, row: { id: string; resource_url: string; resource_id: string }): Promise<Norm & { status?: number }> {
      switch (entry) {
        case "record_page": {
          // /observatory/e/[id]/page.tsx: readRecordPageCheck(endpoint.resourceUrl)（URL だけで引く）
          const out = await readRecordPageCheck(row.resource_url, { timeoutMs: 30_000 });
          return out ? normCheck(out as never) : EMPTY;
        }
        case "card_reread": {
          // SellerVerdictCard: checkApiUrl(listingUrl) = /api/v1/check?url=<listing URL>（method も id も付けない）
          const { status, body } = await readJson(await handleCheck(req(checkPath(row.resource_url)), deps()));
          return status === 200 ? normCheck(body) : { ...EMPTY, status };
        }
        case "sellers_row":
          // /sellers の行（DecisionAnswer）: resources/{その行の resource_id}/decision
          return resourceDecisionById(row.resource_id);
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
      const rowsRaw = await db.execute(sql`SELECT id::text AS id, resource_url, resource_id FROM x402_endpoints ORDER BY id`);
      const rows = (Array.isArray(rowsRaw) ? rowsRaw : (rowsRaw as { rows: unknown[] }).rows) as { id: string; resource_url: string; resource_id: string }[];
      const keyOf = Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k]));
      for (const row of rows) {
        for (const e of LISTING_ENTRIES) {
          decisionCache.clear();
          const got = await listingEntry(e, row);
          if (got.observatory_id !== row.id) diffs.push({ key: `${w.id}|listing:${keyOf[row.id]}|${e}`, detail: `want ${row.id} / ${e}=${show(got)}` });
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
