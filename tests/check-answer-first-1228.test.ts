// GET /api/v1/check と decision?url= の答えの先頭（summary・already_paid）。判定と規則は変えず、同じ答えの中の言い方をそろえる。
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import ts from "typescript";
import { CHECK_HOW_TO_READ } from "@/lib/answer-summary/check-terms";
import { beforePaySummary } from "@/lib/answer-summary/before-pay";
import { NO_RECORD_STEP } from "@/lib/decision/verdict-next-step";
import { ALREADY_PAID_LINE } from "@/lib/answer-summary/already-paid";
import { answerSummarySchema, type AnswerSummary } from "@/lib/answer-summary/summary";
import { parseListingNetworkQuery } from "@/lib/answer/network-query";
import { handleCheck } from "@/lib/api/check-handler";
import { CHECK_NO_RECORD_NOTE } from "@/lib/api/check-answer-notes";
import { OUTPUT_TEXT } from "@/lib/mcp/text";
import { blockOutputWithoutDecide } from "@/lib/api/check-seller-manual-list";
import { REASON_CODES } from "@/lib/decision/reason-codes";
import { canonicalNetworkId, networkFilterIds } from "@/lib/observatory/chains";
import { setMcpDepsForTest } from "@/lib/mcp/deps";
import type { McpDeps } from "@/lib/mcp/tools";
import { urlPrefixAnswerText } from "@/lib/url-prefix/answer";

delete process.env.DATABASE_URL;
delete process.env.VET402_RECEIPT_SIGNER_KEY;
process.env.PROXY_HEADER_SOURCE = "generic";

const BASE = "eip155:8453";
const PAYEE = "0x1111111111111111111111111111111111111111";
const AT = "2026-12-20T00:00:00.000Z";
const terms = (network: string) => ({ pay_to: PAYEE, asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "10000", decimals: 6, network, scheme: "exact", verified_at: AT });
type Terms = ReturnType<typeof terms> | null;
type Rec = "ALLOW" | "WARN" | "BLOCK";
type Scene = { rec: Rec; codes: string[]; terms: Terms; listed?: boolean; fails?: boolean; flagged?: boolean; halted?: boolean; refunds?: object | null; elsewhere?: boolean };
type Body = Record<string, unknown> & { summary: AnswerSummary; next_action: string | null; recommendation: Rec | null };

afterEach(() => setMcpDepsForTest(null));

function deps(s: Scene, url: string): McpDeps {
  return {
    omitManualListOnCheck: true,
    now: () => new Date("2026-12-28T00:00:00.000Z"),
    resolve: (async (_url: string, opts?: { network?: string }) => {
      if (s.fails) throw new Error("store down");
      if (s.elsewhere && !opts?.network) return { resource: { observatory_id: "00000000-0000-0000-0000-000000000001", resource_id: "ab".repeat(32), canonical_url: url, method: "GET" }, endpoints: [] };
      return { resource: s.listed === false ? null : { observatory_id: "00000000-0000-0000-0000-000000000001", canonical_url: url, method: "GET" }, endpoints: [] };
    }) as never,
    decide: (async () => ({
      recommendation: s.rec, reason_codes: s.codes, reasons: [],
      facts: { l0: { status: "pass", observed_at: null, dialect: null, fail_reason: null }, l1: { n_attempts: 2, n_delivered: 2, n_settled: 2, last_attempt_at: null }, l2: { status: "undeclared" }, payees: [PAYEE] },
      rules_version: "test", verified_terms: s.terms && { ...s.terms, purchase_id: "p1", protocol: "x402" },
      verified_pay_to_by_network: s.terms ? [{ network: s.terms.network, pay_to: PAYEE, verified_at: AT, purchase_id: "p1" }] : [],
      pay_to_flags: s.flagged ? [{ pay_to: PAYEE, list: "ofac_sdn", entry_id: "1", entry_name: "x", currency: "USDC", source_url: "https://example.org", fetched_at: AT }] : [],
      scoredAt: "2026-12-28T00:00:00.000Z", freshness: { l0: null, l1: null, l2: null }, spending_halted: s.halted === true, refunds: s.refunds ?? null, evidence_age: null,
    })) as never,
    l1Purchases: async () => [],
    sameResourceListings: async () => [],
    deliveredOnNetwork: async () => null,
    sellerPage: {} as never,
    hostExtras: async () => ({}) as never,
  } as unknown as McpDeps;
}

let n = 0;
/** 60 秒のキャッシュに当たらないよう、場面ごとに別の URL を使う。 */
const freshUrl = () => `https://api.example.org/s${n++}`;
const FREE = { completeUrl: true } as const;
async function rest(s: Scene, url = freshUrl(), extra = "", options: Parameters<typeof handleCheck>[2] = FREE) {
  const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(url)}${extra}`), deps(s, url), options);
  return { status: res.status, body: (await res.json()) as Body };
}

/** next_action の文が言う 1 手。知らない文なら落ちる（新しい文を足した人が、要約との一致を確かめる）。 */
function actionOf(text: string): "do_not_pay" | "compare" | "hold" {
  if (/^Do not pay|Do not pay until/.test(text)) return "do_not_pay";
  if (/^Pay only if what you are about to send matches this record/.test(text)) return "compare";
  if (/Hold the payment until a person decides/.test(text)) return "hold";
  throw new Error(`unknown next_action: ${text}`);
}

/** 同じ答えの中の食い違い。無ければ空。 */
function contradictions(b: Body): string[] {
  const { do: act, next, answer } = b.summary;
  const out: string[] = [];
  const nothingToCompare = (b.recommendation === "WARN" || b.recommendation === "ALLOW") && b.verified_terms === null;
  if (act === "compare_first" && nothingToCompare) out.push("比べる物が無いのに compare_first");
  if (act === "pay") out.push("REST は 402 を読まないので pay と言えない");
  const flagged = (b.pay_to_flags as unknown[]).length > 0;
  if (flagged && act !== "do_not_pay") out.push("受取先の印");
  if (b.recommendation && !flagged && !answer.includes(b.recommendation === "ALLOW" ? "Past purchases: ALLOW." : `vet402 says ${b.recommendation}.`)) out.push("answer の判定");
  if (!b.recommendation && /\b(ALLOW|WARN|BLOCK)\b/.test(answer)) out.push("無い判定を言う");
  if (/call again with/.test(next)) out.push("この口が読まない引数を薦める");
  if (b.recommendation === null) {
    if (act !== "ask_user" || !next.startsWith(NO_RECORD_STEP)) out.push("判定なし");
    if (b.next_action !== NO_RECORD_STEP) out.push("判定なしの next_action");
    return out;
  }
  const want = actionOf(b.next_action!);
  if ((want === "do_not_pay") !== (act === "do_not_pay")) out.push(`do=${act} next_action=${want}`);
  if ((want === "do_not_pay") !== /^Do not pay/.test(next)) out.push("next の先頭");
  // 2026-12-30: 「人に聞け」と言う答えの do は、比べる条件が有っても無くても ask_user。
  if ((act === "ask_user") !== (want === "hold")) out.push(`do=${act} なのに next_action=${want}`);
  if (want === "hold" && !/Hold the payment and ask the person/.test(next)) out.push("人へ聞くと言わない");
  if (want === "compare" && !/has not compared the 402 you hold\. If you hold none, call the URL once without paying to get it\. Pay only when its payTo, asset and network match verified_terms, its amount is the same or lower, and it is under your own limit\. .*curl -sL -X POST .*\/api\/v1\/check\/presign.* If they differ, do not pay\.$/.test(next)) out.push("402 を比べる条件が無い");
  if (want !== "compare" && /Pay only when/.test(next)) out.push("止める答えで払い方を言う");
  if (b.recommendation === "BLOCK" && act !== "do_not_pay") out.push("BLOCK");
  if ((b.reason_codes as string[]).includes("l1_latest_failed") && b.recommendation === "WARN" && act !== "do_not_pay") out.push("最新の失敗");
  return out;
}

const RECORDS: Terms[] = [terms(BASE), terms("eip155:56"), terms("hedera:mainnet"), null];

test("性質: 判定 × 理由の全部 × 記録で、summary と recommendation・next_action・reason_codes が食い違わない", async () => {
  const codes = REASON_CODES.map((r) => r.code);
  assert.ok(codes.length > 20);
  const seen = new Set<string>();
  for (const rec of ["ALLOW", "WARN", "BLOCK"] as const) {
    for (const set of [[], ...codes.map((c) => [c])]) {
      for (const record of RECORDS) {
        const { status, body } = await rest({ rec, codes: set, terms: record });
        const at = `${rec} ${set.join()} ${record?.network ?? "条件なし"}`;
        assert.equal(status, 200, at);
        assert.ok(answerSummarySchema.safeParse(body.summary).success, at);
        assert.deepEqual(contradictions(body), [], at);
        seen.add(`${body.recommendation}/${body.summary.do}`);
      }
    }
  }
  assert.deepEqual([...seen].sort(), ["ALLOW/ask_user", "ALLOW/compare_first", "BLOCK/do_not_pay", "WARN/ask_user", "WARN/do_not_pay"]);
});

/** 受け付ける網の綴りの全部（正準の名前ごと）。数え漏れを防ぐため、絞り込みの表から取る。 */
const SPELLINGS = new Map(
  [BASE, "eip155:56", "eip155:42161", "eip155:43114", "eip155:42220", "eip155:5042", "eip155:137", "eip155:4217", "solana", "stellar:pubnet", "hedera:mainnet", "xrpl:0"].map((n) => {
    const id = canonicalNetworkId(n);
    return [id, [...new Set([...networkFilterIds(id), id.toUpperCase(), ` ${id} `])].filter((x) => parseListingNetworkQuery(x).ok && canonicalNetworkId(x) === id)] as const;
  }),
);

test("性質: 名指しの網（別名の全部・別の網）と受取先の印を足しても食い違わず、文字の答えも同じ 1 手を言う", async () => {
  for (const [id, names] of SPELLINGS) assert.ok(names.length >= 2, id);
  for (const n of ["hedera", "xrpl", "xrpl:mainnet", "base", "bsc", "bnb"]) assert.ok([...SPELLINGS.values()].flat().includes(n), n);
  for (const rec of ["ALLOW", "WARN", "BLOCK"] as const) {
    for (const codes of [[], ["l1_latest_failed"], ["payto_changed_unverified"], ["l1_not_attempted"]]) {
      for (const record of [...RECORDS, terms("xrpl:0"), terms("stellar:pubnet")]) {
        for (const flagged of [false, true]) {
          for (const network of ["", ...[...SPELLINGS.values()].flat()]) {
            const url = freshUrl();
            const { status, body } = await rest({ rec, codes, terms: record, flagged }, url, network ? `&network=${encodeURIComponent(network)}` : "");
            const at = `${rec} ${codes} ${record?.network} ${flagged} ${network}`;
            assert.equal(status, 200, at);
            assert.deepEqual(contradictions(body), [], at);
            // 先頭 URL の口は網を受け取らない。
            if (network === "") assert.ok(urlPrefixAnswerText(body as never, url, false).includes(`\nNext: ${body.next_action}\n`), at);
          }
        }
      }
    }
  }
});

test("性質: 網の綴りだけが違う問いは、同じ要約になる（4 つの条件を渡せる MCP の形）", () => {
  const seen = new Set<string>();
  for (const [id, names] of SPELLINGS) {
    for (const record of [id, BASE]) {
      for (const pay_to of [undefined, PAYEE, "0x2222222222222222222222222222222222222222"]) {
        const vt = terms(record);
        const ask = (network: string) =>
          beforePaySummary(
            { recommendation: "ALLOW", not_in_catalog: false, reason_codes: [], reasons: [], delivery: null, verified_terms: vt, verified_pay_to_by_network: [{ network: record, pay_to: PAYEE }], pay_to_flags: [] },
            { sent: { network, ...(pay_to ? { pay_to, asset: vt.asset, amount: vt.amount } : {}) } },
          );
        const want = ask(id);
        seen.add(want.do);
        for (const n of names) assert.deepEqual(ask(n), want, `${n} / ${record} / ${pay_to}`);
      }
    }
  }
  assert.deepEqual([...seen].sort(), ["ask_user", "compare_first", "do_not_pay", "pay"]);
});

test("性質: 購入の停止・返金・受取先の印・名簿のどれが重なっても、理由の全部で食い違わない", async () => {
  const REFUNDS = { window_days: 30, networks_read: [BASE], read_through: AT, failures_counted: 2, paid_units: "20000", refunded_units: "20000", refund_rate: 1 };
  for (const rec of ["ALLOW", "WARN", "BLOCK"] as const) {
    for (const code of ["", ...REASON_CODES.map((c) => c.code)]) {
      for (const flagged of [false, true]) {
        for (const halted of [false, true]) {
          for (const refunds of [null, REFUNDS]) {
            const url = freshUrl();
            const { body } = await rest({ rec, codes: code ? [code] : [], terms: terms(BASE), flagged, halted, refunds }, url);
            const at = `${rec} ${code} ${flagged} ${halted} ${refunds !== null}`;
            assert.equal(body.spending_halted, halted, at);
            assert.equal(body.refunds !== null, refunds !== null, at);
            assert.deepEqual(contradictions(body), [], at);
            assertListed(body, url, at);
          }
        }
      }
    }
  }
  // 記録なしと、名指しの網に掲載なし。
  for (const scene of [{ listed: false }, { listed: false, elsewhere: true }]) {
    const url = freshUrl();
    const { body } = await rest({ rec: "ALLOW", codes: [], terms: null, ...scene }, url, "&network=hedera");
    assert.equal(body.network_unmatched === true, "elsewhere" in scene);
    assert.deepEqual(contradictions(body), []);
    assertListed(body, url, JSON.stringify(scene));
  }
});

/** 同じ答えに名簿が当たった形。JSON の要約・next_action・文字の答えの全部が止める。 */
function assertListed(b: Body, url: string, at: string) {
  const out = blockOutputWithoutDecide(b as never);
  assert.equal(beforePaySummary(out as never, { mouth: "rest" }).do, "do_not_pay", at);
  assert.equal((out.next_action as unknown as { action_kind: string }).action_kind, "abort", at);
  assert.match(urlPrefixAnswerText(out as never, url, false), /^BLOCK\.[\s\S]*\nNext: Do not pay/, at);
}

test("受取先の印がある相手には、形のある next_action も支払いを案内しない", async () => {
  const names = ["VET402_PROTECT_PAY_FUNNEL_ENABLED", "SAFE_PAY_PLAN_PROTECT_ENABLED"] as const;
  const saved = names.map((n) => process.env[n]);
  try {
    for (const n of names) process.env[n] = "1";
    for (const rec of ["ALLOW", "WARN", "BLOCK"] as const) {
      const { body } = await rest({ rec, codes: [], terms: terms(BASE), flagged: true });
      assert.equal(body.summary.do, "do_not_pay");
      assert.equal((body.next_action as unknown as { action_kind: string }).action_kind, "abort", rec);
    }
  } finally {
    names.forEach((n, i) => (saved[i] === undefined ? delete process.env[n] : (process.env[n] = saved[i])));
  }
});

test("食い違いの検査は、要約だけが違う答えを見つける", async () => {
  const allow = (await rest({ rec: "ALLOW", codes: [], terms: terms(BASE) })).body;
  const warn = (await rest({ rec: "WARN", codes: ["l1_latest_failed"], terms: terms(BASE) })).body;
  const none = (await rest({ rec: "ALLOW", codes: [], terms: null, listed: false })).body;
  for (const [b, s] of [
    [allow, { ...allow.summary, do: "pay" }],
    [allow, { ...allow.summary, next: "Pay this one offer." }],
    [allow, warn.summary],
    [warn, allow.summary],
    [none, allow.summary],
    [none, { ...none.summary, do: "do_not_pay" }],
    [warn, none.summary],
    [allow, none.summary],
  ] as const) assert.notDeepEqual(contradictions({ ...b, summary: s as AnswerSummary }), []);
});

test("ask_user は記録が無い時・WARN・比べる記録が無い ALLOW だけ: 判定・名簿・受取先の違いは、記録なしの印が重なっても ask_user に落ちない", () => {
  const vt = terms(BASE);
  const wrong = { network: BASE, pay_to: "0x2222222222222222222222222222222222222222", asset: vt.asset, amount: vt.amount };
  for (const recommendation of ["ALLOW", "WARN", "BLOCK", null] as const) {
    for (const not_in_catalog of [true, false]) {
      for (const network_unmatched of [true, false]) {
        for (const pay_to_flags of [[], [{}]]) {
          for (const verified_terms of [vt, null]) {
            for (const code of ["", ...REASON_CODES.map((c) => c.code)]) {
              for (const sent of [undefined, wrong]) {
                if (recommendation === "ALLOW" && not_in_catalog) continue; // 起きない組: 記録なしは判定 null か、名簿の BLOCK
                if (recommendation === "WARN" && not_in_catalog) continue;
                const got = beforePaySummary(
                  {
                    recommendation, not_in_catalog, network_unmatched, pay_to_flags, verified_terms, reason_codes: code ? [code] : [], reasons: [], delivery: null,
                    verified_pay_to_by_network: verified_terms ? [{ network: BASE, pay_to: PAYEE }] : [],
                  },
                  { sent, mouth: "rest" },
                ).do;
                const at = [recommendation, not_in_catalog, network_unmatched, pay_to_flags.length, verified_terms !== null, code, sent !== undefined].join("/");
                if (verified_terms === null) assert.notEqual(got, "compare_first", at);
                const warnStops = recommendation === "WARN" && (got === "do_not_pay") && (code === "l1_latest_failed" || sent !== undefined);
                const asks = recommendation === "WARN" ? !warnStops : recommendation === "ALLOW" && verified_terms === null;
                assert.equal(got === "ask_user", (recommendation === null || asks) && pay_to_flags.length === 0, `${at} → ${got}`);
                if (recommendation === "BLOCK" || pay_to_flags.length > 0) assert.equal(got, "do_not_pay", at);
              }
            }
          }
        }
      }
    }
  }
});

test("文字の答え: 記録が無くても判定か受取先の印があれば、払ってよいかを利用者に聞く文にしない", () => {
  const url = "https://a.example/x";
  const doc = (over: Record<string, unknown>) =>
    ({ not_in_catalog: true, recommendation: null, reason_codes: [], pay_to_flags: [], l1_purchases: [], related_listings: [], record_url: null, ...over }) as never;
  const blocked = urlPrefixAnswerText(doc({ recommendation: "BLOCK", reason_codes: ["operator_blacklist"] }), url, false);
  assert.match(blocked, /^BLOCK\./);
  for (const text of [blocked, urlPrefixAnswerText(doc({ pay_to_flags: [{}] }), url, false), urlPrefixAnswerText(doc({ not_in_catalog: false, pay_to_flags: [{}] }), url, false)]) {
    assert.match(text, /\nNext: Do not pay/);
    assert.ok(!text.includes(NO_RECORD_STEP));
  }
  assert.ok(urlPrefixAnswerText(doc({ not_in_catalog: false }), url, false).includes(`\nNext: ${NO_RECORD_STEP}\n`));
});

test("足すのは先頭の 2 欄と、読み方の欄（how_to_read、verified_terms の 2 欄、受取先の行の network_name）だけ。ほかの欄は名前・値・順とも同じで、有料の check には足さない", async () => {
  const scenes: Scene[] = [
    ...(["ALLOW", "WARN", "BLOCK"] as const).map((rec) => ({ rec, codes: ["l1_delivered"], terms: terms(BASE) })),
    { rec: "ALLOW", codes: [], terms: null, listed: false },
  ];
  for (const s of scenes) {
    const url = freshUrl();
    const free = (await rest(s, url)).body;
    const paid = (await rest(s, url, "", {})).body;
    assert.deepEqual(Object.keys(free).slice(0, 2), ["summary", "already_paid"]);
    assert.equal(free.already_paid, ALREADY_PAID_LINE);
    assert.deepEqual(Object.keys(free.summary).slice(0, 3), ["answer", "do", "next"]);
    assert.equal("summary" in paid || "already_paid" in paid, false);
    const { how_to_read, ...old } = Object.fromEntries(Object.entries(free).slice(2)) as Record<string, Record<string, unknown> | undefined>;
    assert.equal(how_to_read, s.listed === false ? undefined : CHECK_HOW_TO_READ);
    if (old.verified_terms) {
      const { asset_symbol, amount_decimal, ...same } = old.verified_terms;
      assert.deepEqual([asset_symbol, amount_decimal], free.summary.record.last_price!.split(" ").reverse());
      old.verified_terms = same;
    }
    const recipients = old.verified_pay_to_by_network as unknown as { network_name?: string }[];
    for (const row of recipients) assert.equal(row.network_name, "Base");
    old.verified_pay_to_by_network = recipients.map(({ network_name: _name, ...row }) => row) as never;
    assert.doesNotMatch(JSON.stringify(paid), /network_name/);
    assert.equal("how_to_read" in paid || "asset_symbol" in ((paid as { verified_terms?: object | null }).verified_terms ?? {}), false);
    // 記録の無い URL の note だけは、先頭の summary がもう言っている文を外した決まった短い文。
    if (s.listed === false) {
      assert.deepEqual([old.note, paid.note], [CHECK_NO_RECORD_NOTE, OUTPUT_TEXT.notInCatalog]);
      old.note = paid.note as never;
    }
    // ALLOW の next_action だけは、無料の答えでは額が低くてもよいと言う。ほかの判定の文は同じ。
    if (s.rec === "ALLOW" && s.listed !== false) {
      assert.match(paid.next_action!, /network, and amount\. /);
      old.next_action = (old.next_action as unknown as string).replace("and amount (or lower).", "and amount.") as never;
    }
    assert.equal(JSON.stringify(old), JSON.stringify(paid));
  }
});

async function mcpSummary(d: McpDeps, args: Record<string, unknown>): Promise<AnswerSummary> {
  setMcpDepsForTest(d);
  const { POST } = await import("@/app/api/mcp/route");
  const res = await POST(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", "x-real-ip": `198.51.100.${(n % 250) + 1}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check_x402_seller", arguments: args } }),
    }),
  );
  const raw = await res.text();
  const line = raw.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : raw).result.structuredContent.summary;
}

test("MCP と REST は、同じ相手に同じ要約を返す。違うのは、402 をまだ比べていない時の next と、MCP だけが持つ試しの数の文", async () => {
  for (const rec of ["ALLOW", "WARN", "BLOCK"] as const) {
    for (const codes of [[], ["l1_latest_failed"]]) {
      for (const record of RECORDS) {
        for (const listed of [true, false]) {
          for (const network of [undefined, "base"]) {
            const url = freshUrl();
            const scene = { rec, codes, terms: record, listed };
            const r = (await rest(scene, url, network ? `&network=${network}` : "")).body.summary;
            const mcp = await mcpSummary(deps(scene, url), { url, ...(network ? { network } : {}) });
            assert.equal(typeof mcp.record.tests, "string");
            const { tests: _tests, ...pastRecord } = mcp.record;
            const m = { ...mcp, record: pastRecord };
            const at = `${rec} ${codes} ${record?.network} ${listed} ${network}`;
            if (/call again with/.test(m.next)) assert.deepEqual({ ...r, next: "" }, { ...m, next: "" }, at);
            else assert.deepEqual(r, m, at);
          }
        }
      }
    }
  }
});

test("記録なし・読めない・400: 記録なしは ask_user、読めない・400 は do_not_pay。判定は言わない", async () => {
  const none = (await rest({ rec: "ALLOW", codes: [], terms: null, listed: false })).body;
  assert.equal(none.not_in_catalog, true);
  assert.deepEqual(contradictions(none), []);
  assert.match(none.summary.answer, /^Ask the person first\. vet402 has no record of this URL/);
  assert.equal(none.summary.do, "ask_user");

  const ok: Scene = { rec: "ALLOW", codes: [], terms: terms(BASE) };
  const down = await rest({ ...ok, fails: true });
  const bad = await Promise.all([rest(ok, "http://api.example.org/x"), rest(ok, freshUrl(), "&max_usd=1"), rest(ok, freshUrl(), "&method=1"), rest(ok, freshUrl(), "&network=nope!")]);
  assert.equal(down.status, 503);
  assert.match(down.body.summary.answer, /could not read its records just now, so this answer says nothing about the URL/);
  for (const r of bad) {
    assert.equal(r.status, 400);
    assert.match(r.body.summary.answer, /did not check a seller, because it could not use this request/);
    assert.equal(typeof r.body.message, "string", "next が指す message がある");
  }
  for (const { body } of [down, ...bad]) {
    assert.equal(Object.keys(body)[0], "summary");
    assert.ok(answerSummarySchema.safeParse(body.summary).success);
    assert.equal(body.summary.do, "do_not_pay");
    assert.match(body.summary.next, /^Do not pay on this answer\./);
    assert.doesNotMatch(JSON.stringify(body.summary), /ALLOW|WARN|BLOCK|no record|delivered purchase/);
    assert.equal(body.summary.record.tests, "vet402 did not read its purchases for this answer");
    assert.equal("already_paid" in body, false);
  }
  const paid = await rest({ ...ok, fails: true }, freshUrl(), "", {});
  assert.deepEqual(paid.body, { error: "temporarily_unavailable" }, "有料の check の 503 は変えない");
});

test("毎分の 429: check も decision も、調べていないと言う。presign と、もとの欄は変えない", async () => {
  const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
  const { RESOLVE_KEYLESS_LIMIT } = await import("@/lib/api/keyless-limits");
  const answer = async () => Response.json({ ok: true });
  for (const [i, route] of (["rest:check", "rest:decision", "rest:presign"] as const).entries()) {
    const call = () => handleKeylessCheckRoute(new NextRequest("https://vet402.com/api/v1/check?url=https%3A%2F%2Fa.example%2Fx", { headers: { "x-real-ip": `203.0.113.${i + 1}` } }), route, answer);
    for (let k = 0; k < RESOLVE_KEYLESS_LIMIT; k++) await call();
    const res = await call();
    assert.equal(res.status, 429, route);
    const body = await res.json();
    assert.equal(body.error, "rate_limited", route);
    if (route === "rest:presign") {
      assert.equal("summary" in body, false);
      continue;
    }
    assert.equal(Object.keys(body)[0], "summary");
    assert.equal(body.summary.do, "do_not_pay");
    assert.match(body.summary.answer, /^vet402 did not check this URL\. This IP reached the limit for one minute\.$/);
    assert.ok(Number(res.headers.get("Retry-After")) > 0, "next が指すヘッダがある");
  }
});

test("鍵の月の枠を使い切った decision の 429 も、調べていないと言う。もとの欄は残る", async () => {
  const { handleKeylessCheckRoute, setResolveApiKeyAttemptOverrideForTest } = await import("@/lib/api/keyless-check-route");
  const { BILLING_PLANS } = await import("@/lib/billing/plans");
  const { consumeRateLimit } = await import("@/lib/api/rate-limit");
  const ctx = { apiKeyId: "check-answer-first", ownerId: "check-answer-first", plan: "free" };
  setResolveApiKeyAttemptOverrideForTest(async () => ({ kind: "valid", ctx }) as never);
  try {
    await consumeRateLimit(ctx.apiKeyId, ctx.plan, BILLING_PLANS.free.monthlyLimit);
    const res = await handleKeylessCheckRoute(
      new NextRequest("https://vet402.com/api/v1/decision?url=https%3A%2F%2Fa.example%2Fx", { headers: { authorization: "Bearer vouch_live_x", "x-real-ip": "203.0.113.9" } }),
      "rest:decision",
    );
    const body = await res.json();
    assert.equal(res.status, 429);
    assert.equal(body.error, "rate_limit_exceeded");
    assert.equal(typeof body.message, "string", "next が指す message がある");
    assert.equal(Object.keys(body)[0], "summary");
    assert.equal(body.summary.do, "do_not_pay");
    assert.match(body.summary.answer, /monthly quota of this API key is used/);
  } finally {
    setResolveApiKeyAttemptOverrideForTest(null);
  }
});

test("もう払った人の 1 行: check の答えと、先頭 URL の文字の答えが同じ文", async () => {
  assert.equal(
    ALREADY_PAID_LINE,
    "Already paid this URL? Do not pay again on this answer. First POST its network and transaction hash to https://vet402.com/api/v1/after-pay. No hash: https://vet402.com/docs/after-payment.md",
  );
  for (const listed of [true, false]) {
    const url = freshUrl();
    const { body } = await rest({ rec: "ALLOW", codes: [], terms: terms(BASE), listed }, url);
    if (!listed) assert.ok(urlPrefixAnswerText(body as never, url, false).includes(`\nNext: ${NO_RECORD_STEP} Watch this one: `));
    for (const dropped of [false, true]) {
      assert.equal(urlPrefixAnswerText(body as never, url, dropped).split("\n").filter((l) => l === ALREADY_PAID_LINE).length, 1);
    }
  }
});

test("/docs/api の見本は、402 が verified_terms と合う時だけ払う枝に入る", async () => {
  const src = readFileSync("src/components/docs/ApiDocsRest.tsx", "utf8");
  const gate = src.slice(src.indexOf("TypeScript: gate a payment on the resource decision"), src.indexOf("SDK: payee wallet score"));
  const code = /code=\{`([\s\S]*?)`\}/.exec(gate)![1]!.replace(/^import .*$/m, "").replace(/\$\{[^}]*\}/g, "60");
  const js = ts.transpile(`const main = async () => {${code}};`, { target: ts.ScriptTarget.ES2022 });
  const offer = { network: BASE, payTo: PAYEE, asset: terms(BASE).asset.toLowerCase(), amount: "10000" };
  const run = async (accept: object | null, rec = "ALLOW", record: Terms = terms(BASE)) => {
    const said: string[] = [];
    const log = (k: string) => (...a: unknown[]) => void said.push(`${k} ${a[0]}`);
    const createVouchClient = () => ({
      resolve: async () => ({ resource: { resource_id: "r" } }),
      getDecision: async () => ({ recommendation: rec, degraded: false, reason_codes: [], verified_terms: record }),
    });
    const fetchStub = async () => new Response(null, { status: 402, headers: accept ? { "PAYMENT-REQUIRED": btoa(JSON.stringify({ accepts: [accept] })) } : {} });
    await new Function("createVouchClient", "fetch", "console", `${js}\nreturn main();`)(createVouchClient, fetchStub, { log: log("open"), error: log("closed") });
    return said[0]!.split(" ")[0];
  };
  assert.equal(await run(offer), "open");
  for (const change of [{ payTo: "0x2222222222222222222222222222222222222222" }, { asset: PAYEE }, { amount: "10001" }, { network: "eip155:137" }]) {
    assert.equal(await run({ ...offer, ...change }), "closed", JSON.stringify(change));
  }
  assert.equal(await run(null), "closed");
  assert.equal(await run(offer, "WARN"), "closed");
  assert.equal(await run(offer, "ALLOW", null), "closed");
});
