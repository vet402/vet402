// 払った後の do の決まり・検索の行の説明・402 の診断の網・入口の文（2026-12-28）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AFTER_PAY_DO, AFTER_PAY_DO_RULE, SUMMARY_DO } from "@/lib/answer-summary/summary";
import { CHECK_HOW_TO_READ } from "@/lib/answer-summary/check-terms";
import { refundSummary } from "@/lib/after-pay/check";
import { AFTER_PAY_UNREAD_SUMMARY } from "@/lib/after-pay/summary";
import { handleDiagnose } from "@/lib/api/diagnose-handler";
import { freeRangeSentence } from "@/lib/api/keyless-limits";
import { PRESIGN_CODES } from "@/lib/api/presign-codes";
import { judgeChallenge } from "@/lib/diagnose/diagnose";
import { apiDocEndpoints } from "@/lib/docs/api-endpoints-data";
import { coreOpenApi } from "@/lib/docs/openapi-core";
import { loadOpenApiFromRepo } from "@/lib/listings/load-openapi";
import { pickChecked, type FindCheck } from "@/lib/find/find-checks";
import type { FindListing } from "@/lib/find/reads";
import { matchNote, moreSellers } from "@/lib/find/terms";
import { renderEntryMarkdown } from "@/lib/front-door/entry";
import { renderSdkMarkdown } from "@/lib/front-door/sdk-page";
import { findSellersOutput } from "@/lib/mcp/schemas";
import { TOOL_TEXT } from "@/lib/mcp/text";
import { compareAccepts } from "@/lib/api/presign-handler";

const flat = (s: string) => s.replace(/\s+/g, " ").replace(/`/g, "");

/** 払った後の答えを案内する面の全部。面を足した時はここに足す。 */
const surfaces = (): Record<string, string> => {
  const yaml = readFileSync("docs/openapi.yaml", "utf8");
  const route = yaml.slice(yaml.indexOf("\n  /api/v1/after-pay:\n"));
  const core = coreOpenApi(loadOpenApiFromRepo()) as { paths: Record<string, { post: { description: string } }> };
  return {
    entry: renderEntryMarkdown(),
    llms: readFileSync("public/llms.txt", "utf8"),
    docs_api: String(apiDocEndpoints().find((e) => e.path === "/api/v1/after-pay")!.note),
    openapi: route.slice(0, route.indexOf("requestBody:")),
    openapi_core: core.paths["/api/v1/after-pay"]!.post.description,
    mcp: TOOL_TEXT.check_after_payment.description,
    mcp_detail: TOOL_TEXT.check_after_payment.detail,
    page: readFileSync("src/app/docs/after-payment/page.tsx", "utf8").replace("{AFTER_PAY_DO_RULE}", AFTER_PAY_DO_RULE),
  };
};

test("払った後の do は、どの値でも払い直さない: 案内する全部の面が同じ 1 文で言い、値の一部だけを並べない", () => {
  for (const [name, raw] of Object.entries(surfaces())) {
    const text = flat(raw);
    assert.ok(text.includes(AFTER_PAY_DO_RULE), `${name}: 決まりの文が無い`);
    const named = AFTER_PAY_DO.filter((v) => new RegExp(`\\b${v}\\b`).test(text));
    assert.ok(named.length === 0 || named.length === AFTER_PAY_DO.length, `${name}: ${named.join(", ")} だけを書いている`);
    // 値を足しても漏れないように、決まりの文は値の名前に頼らない。
    assert.doesNotMatch(text, /[Dd]o not pay again (?:on|when)[^.]*do_not_pay_again/, name);
  }
});

test("払った後の do の値は、払う前の値と重ならず、2 つを合わせると答えの全部の値になる", () => {
  const before = ["pay", "compare_first", "ask_user", "do_not_pay"];
  assert.deepEqual([...before, ...AFTER_PAY_DO], [...SUMMARY_DO]);
  assert.ok((AFTER_PAY_DO as readonly string[]).includes(AFTER_PAY_UNREAD_SUMMARY.do));
  // 答えを作る所の型がこの一覧で、値を直に足せない。
  assert.match(readFileSync("src/lib/after-pay/summary.ts", "utf8"), /type Said = \{ answer: string; do: AfterPayDo;/);
});

test("短い答えの先頭は、do のどの値でも払い直すなで始まる", () => {
  const src = readFileSync("src/lib/short-url/tx-answer.ts", "utf8");
  const body = src.slice(src.indexOf("const lead ="), src.indexOf("function paidLine"));
  const texts = [...body.matchAll(/"([A-Z][^"]+)"/g)].map((m) => m[1]!);
  assert.equal(texts.length, 3);
  for (const t of texts) assert.match(t, /^DO NOT PAY AGAIN/);
});

const parts = (delivery: Record<string, unknown>) =>
  ({
    payment: { tx: "0xabc", network: "eip155:8453", status: "confirmed", block: 1, amount: "7000", asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", from: "0x1", to: "0x2", explorer: null, ambiguous: false },
    payee: { status: "not_checked", listing: null, listings_checked: 0, declared_pay_tos_total: 0 },
    delivery: { counts_scope: "paid_chain", network: "eip155:8453", window_days: 30, record_url: "https://vet402.com/r", purchase_networks: [], note: null, ...delivery },
    grounds: [],
    input: {},
  }) as unknown as Parameters<typeof refundSummary>[0];

test("売り手に送る文に、届いた記録だけを書かない。届かなかった記録は書く", () => {
  assert.doesNotMatch(refundSummary(parts({ status: "delivered", paid_attempts_30d: 2, delivered_30d: 2, settled_not_delivered_30d: 0 })), /Delivery record|Delivered with/);
  for (const status of ["mixed", "not_delivered"]) {
    assert.match(refundSummary(parts({ status, paid_attempts_30d: 2, delivered_30d: 1, settled_not_delivered_30d: 1 })), /Delivery record on eip155:8453: .* Paid without that: 1\./);
  }
});

test("match が空の行は、何で当たったかを言う。語が合った行には付けない", () => {
  assert.deepEqual(matchNote(["news"], ["news"]), {});
  assert.match(matchNote([], ["chat model"]).match_note!, /^None of your words is in the URL path, URL query, description or use tags of this row\. It is here for chat model, so read seller_description first\.$/);
  assert.match(matchNote([], []).match_note!, /a related use/);
});

const row = (id: string): FindListing => ({ observatoryId: id, url: `https://${id}.example/x`, method: "GET", network: "eip155:8453" }) as unknown as FindListing;
const picked = (ids: string, cap: number, verdict: Record<string, FindCheck["recommendation"]> = {}) => {
  const all = [...ids].map(row);
  return pickChecked((blocked) => all.filter((r) => !blocked.has(r.observatoryId)), cap, async (rows) => new Map(rows.map((r) => [r.observatoryId, { recommendation: verdict[r.observatoryId] ?? "ALLOW", reason_codes: [], checked_at: null }])));
};

test("載せなかった次の売り手: 2 件まで名前を出し、載せた行と BLOCK は入れない。判定が付いたようには書かない", async () => {
  assert.deepEqual((await picked("abcdef", 3)).next, ["https://d.example/x", "https://e.example/x"]);
  assert.deepEqual((await picked("abc", 3)).next, []);
  const blocked = await picked("abcdef", 3, { b: "BLOCK", e: "BLOCK" });
  assert.deepEqual(blocked.rows.map((r) => r.observatoryId), ["a", "c", "d"]);
  assert.deepEqual(blocked.next, ["https://f.example/x"]);
  // WARN で後ろに回って落ちた行は、次の売り手として出る。
  assert.deepEqual((await picked("abcd", 3, { a: "WARN" })).next, ["https://a.example/x"]);
  const more = moreSellers(true, blocked.next);
  assert.match(more.more_sellers_note!, /without their verdict, so check one before you pay it\.$/);
  assert.deepEqual(moreSellers(false, ["https://x.example"]), { more_sellers: false });
  assert.equal(findSellersOutput.shape.more_sellers_urls.safeParse(more.more_sellers_urls).success, true);
});

const PAY_TO = "0x1111111111111111111111111111111111111111";
const offer = (network: string, asset: string, amount: string) => ({ scheme: "exact", network, asset, amount, payTo: PAY_TO, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } });
const POLYGON = offer("eip155:137", "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", "5000");
const BASE = offer("eip155:8453", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "7000");
const URL_A = "https://seller.example/paid";
const challenge = (accepts: unknown[]) => JSON.stringify({ x402Version: 2, resource: { url: URL_A }, accepts });
const judge = (accepts: unknown[], network?: string) =>
  judgeChallenge({ requestedUrl: URL_A, method: "GET", httpStatus: 402, headers: new Headers(), bodyText: challenge(accepts), now: new Date(0), catalog: null, ...(network ? { network } : {}) });

test("diagnose: network を送ると 2 つの提示はその網の物だけ。判定と検査は 402 の全部のまま", () => {
  const plain = judge([POLYGON, BASE]);
  assert.equal(plain.quoted_accept!.network, "eip155:137");
  assert.match(plain.accept_note!, /Build a payment from recommended_accept alone\./);
  const base = judge([POLYGON, BASE], "eip155:8453");
  assert.deepEqual([base.recommended_accept!.network, base.quoted_accept!.network], ["eip155:8453", "eip155:8453"]);
  assert.match(base.accept_note!, /^You sent network, so the two offers here are the ones on Base\./);
  const polygon = judge([POLYGON, BASE], "eip155:137");
  assert.equal(polygon.recommended_accept, null);
  assert.match(polygon.accept_note!, /Do not build a payment from it\./);
  assert.match(polygon.accept_note!, /no offer on Polygon passed/);
  assert.match(polygon.accept_note!, /An ALLOW there is about an offer on another chain/);
  assert.doesNotMatch(base.accept_note!, /An ALLOW there/);
  const none = judge([POLYGON, BASE], "eip155:42161");
  assert.deepEqual([none.recommended_accept, none.quoted_accept], [null, null]);
  assert.match(none.accept_note!, /found no offer on Arbitrum/);
  for (const seen of [base, polygon, none]) {
    for (const key of ["verdict", "format", "checks", "not_checked", "purchase_note", "reason_codes"] as const) assert.deepEqual(seen[key], plain[key], key);
  }
});

test("diagnose の口: network は slug でも受け、読めない網は 400", async () => {
  const deps = {
    hostLimit: async () => ({ allowed: true }) as never,
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    dbPresent: false,
    fetchImpl: (async () => new Response(challenge([POLYGON, BASE]), { status: 402 })) as never,
  };
  const call = (q: string) => handleDiagnose(new Request(`https://vet402.com/api/v1/diagnose?url=${encodeURIComponent(URL_A)}${q}`), deps);
  const ok = await call("&network=base");
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).quoted_accept.network, "eip155:8453");
  const bad = await call("&network=nochain");
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, "invalid_network");
});

test("住所の大文字と小文字: 文と、presign の実際の比べ方が同じ", () => {
  assert.match(CHECK_HOW_TO_READ, /Letter case counts in a Solana address and not in a 0x address\.$/);
  assert.match(PRESIGN_CODES.payee_mismatch.means, /Letter case counts on Solana and not in a 0x address\./);
  const decision = (network: string, asset: string, pay_to: string) => ({ verified_terms: { pay_to, asset, amount: "7000", decimals: 6, network, scheme: "exact", verified_at: "2026-12-28T00:00:00.000Z" }, verified_pay_to_by_network: [] }) as never;
  const EVM_TO = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
  const evm = { ...BASE, payTo: `0x${EVM_TO.slice(2).toUpperCase()}` };
  assert.equal(compareAccepts([evm], decision("eip155:8453", BASE.asset, EVM_TO))[0]!.terms_match, true);
  const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const to = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  const sol = (payTo: string) => compareAccepts([{ ...offer(SOL, MINT, "7000"), payTo }], decision(SOL, MINT, to))[0]!.terms_match;
  assert.deepEqual([sol(to), sol(to.toLowerCase())], [true, false]);
});

test("無料の回数: 1 日の数え方に入らない口を、実際の数え方のとおりに言う", () => {
  const saved = process.env.KEYLESS_DAILY_X402;
  try {
    process.env.KEYLESS_DAILY_X402 = "1";
    assert.match(freeRangeSentence(), /free on \/api\/v1\/check and \/api\/v1\/decision together, .*Find, presign and after-pay have no per-day count\.$/);
    // 数える口だけが 1 日の枠を読む。
    for (const f of ["src/app/api/v1/after-pay/route.ts", "src/lib/after-pay/handle.ts", "src/app/api/v1/find/route.ts"]) assert.doesNotMatch(readFileSync(f, "utf8"), /keyless-daily|keylessDaily/);
    delete process.env.KEYLESS_DAILY_X402;
    assert.doesNotMatch(freeRangeSentence(), /per-day/);
  } finally {
    if (saved === undefined) delete process.env.KEYLESS_DAILY_X402;
    else process.env.KEYLESS_DAILY_X402 = saved;
  }
});

test("入口: presign の 1 本は check の答えの物を使わせ、番号の無い時の行き先を言う。SDK の頁は Solana の道を言う", () => {
  const md = renderEntryMarkdown();
  assert.match(md, /on ALLOW, run the line in `summary\.next`/);
  assert.match(md, /No hash: \/docs\/after-payment\.md/);
  assert.match(renderSdkMarkdown(), /`payOrRefuse` also pays on Solana\. The journal is not used there, so a call after a restart can pay twice\./);
});
