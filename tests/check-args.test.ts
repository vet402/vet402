// 引数を間違えた時の答え: どれが余分か（not_read）、文、直した呼び出し（call）。断る条件と番号と error の語は前と同じ。
import { notCheckedSummary } from "@/lib/answer-summary/not-checked";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import LIMIT_NAMES from "./fixtures/spend-limit-names.json";
import { CHECK_LIMIT_NOTE, handleCheck } from "@/lib/api/check-handler";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { changesNothing, correctCall, queryFault } from "@/lib/api/query-fault";
import { handleFind } from "@/lib/find/find-handler";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import { EVM_PAY_CHAINS } from "@/lib/observatory/x402-payer";
import { settlementTxMessage } from "@/lib/payment-proof/chain";
import { SETTLEMENT_TX_FORMS, isWellFormedSettlementTx, type SettlementChain } from "@/lib/validation/settlement-tx";

const SELLER = "https://api.exa.ai/search";
const U = encodeURIComponent(SELLER);
const CALL = `https://vet402.com/api/v1/check?url=${U}`;
const ID = "1a2b3c4d-2222-4333-8444-5a5b5c5d5e5f";
const TAIL = "The names in allowed are the query parameters it reads.";
const NO_CALL = "Leaving out a parameter could change what you asked for, so this answer has no corrected URL.";
const FORM = "Send /api/v1/check?url=<percent-encoded url>, plus method and network when you know them.";
const DOCS = "https://vet402.com/docs/api#endpoints";

/** 断る答えは売り手の記録を読まない。読んだら落ちる。 */
const noDeps = new Proxy({}, { get: () => { throw new Error("read"); } }) as CheckSellerDeps;
async function check(query: string, options: Parameters<typeof handleCheck>[2] = { allowEndpointPin: true, completeUrl: true }) {
  const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?${query}`), noDeps, options);
  assert.equal(res.status, 400, query);
  assert.equal(res.headers.get("cache-control"), "no-store");
  return res.json();
}

test("上限の名前: 400 のまま、名指し・上限を読まない事・読む口への順番・正しい書き方を答え、上限を落とした call は渡さない", async () => {
  for (const name of ["max_usd", "budget_usd", "max_per_tx_usd"]) {
    assert.deepEqual(await check(`url=${U}&${name}=0.05`), {
      summary: notCheckedSummary("bad_request"),
      error: "invalid_query",
      message: `This route does not read ${name}. ${CHECK_LIMIT_NOTE} ${NO_CALL} ${TAIL} ${FORM}`,
      allowed: ["url", "method", "network", "endpoint"],
      not_read: [{ name, did_you_mean: null }],
      documentation: DOCS,
    });
  }
  assert.equal((await check(`url=${U}&cb=1`)).message, `This route does not read cb. ${TAIL}`, "上限でない名前では上限の話をしない");
});

test("GET /api/v1/decision は上限を読まない。だから上限の呼び出しとして案内しない", async () => {
  const body = await check(`url=${U}&max_per_tx_usd=0.05`, { completeUrl: true });
  assert.equal(body.error, "invalid_query");
  assert.deepEqual(body.allowed, ["url", "method", "network"]);
  assert.equal("call" in body, false);
  assert.match(body.message, /Send \/api\/v1\/decision\?url=/);
  assert.equal(/api\/v1\/decision\?/.test(CHECK_LIMIT_NOTE), false);
});

test("同じ名前の重複は名指しする。違う値が 2 つなら、どちらかを選ばず call を出さない", async () => {
  const same = await check(`url=${U}&url=${U}`);
  assert.equal(same.message, `url was sent 2 times. Send it once. ${TAIL}`);
  assert.equal(same.call, CALL);
  assert.equal("not_read" in same, false);
  const differ = await check(`url=${U}&url=${encodeURIComponent("https://other.example/x")}`);
  assert.equal(differ.message, `${same.message} ${FORM}`);
  assert.equal("call" in differ, false);
  assert.equal("call" in (await check(`url=${U}&method=GET&method=POST`)), false);
  assert.match((await check(`url=${U}&url=${U}&cb=1`)).message, /does not read cb\. url was sent 2 times/);
});

test("endpoint に URL: error の語はそのまま、endpoint は出品の id だと言い、url で組み直す", async () => {
  const alone = await check(`endpoint=${U}`);
  assert.equal(alone.error, "invalid_url");
  assert.match(alone.message, /^endpoint is the id of one vet402 listing, .* Put the seller URL in url\.$/);
  assert.equal(alone.call, CALL);
  const both = await check(`url=${U}&method=POST&endpoint=${encodeURIComponent("api.exa.ai/other")}`);
  assert.equal(both.error, "invalid_endpoint");
  assert.equal("call" in both, false, "url と endpoint が別の売り手なら、どちらかを選ばない");
  assert.equal((await check(`url=${U}&method=POST&endpoint=${U}`)).call, `${CALL}&method=POST`);
  const junk = await check(`url=${U}&endpoint=abc`);
  assert.equal(junk.error, "invalid_endpoint");
  assert.equal("call" in junk, false);
  assert.equal("call" in (await check("")), false, "何も無い時は前と同じ答え");
  // endpoint を読まない decision では、別の名前として url を案内する。値が id なら案内しない。
  const decision = await check(`endpoint=${U}`, { completeUrl: true });
  assert.deepEqual(decision.not_read, [{ name: "endpoint", did_you_mean: "url" }]);
  assert.equal(decision.call, `https://vet402.com/api/v1/decision?url=${U}`);
  assert.deepEqual((await check(`endpoint=${ID}`, { completeUrl: true })).not_read, [{ name: "endpoint", did_you_mean: null }]);
});

test("call: 口の検査を通る時だけ出し、読める引数は残す", async () => {
  const kept = await check(`url=api.exa.ai/search&method=post&network=${encodeURIComponent("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp")}&endpoint=${ID}&cb=1`);
  assert.deepEqual(Object.fromEntries(new URL(kept.call).searchParams), {
    url: SELLER, method: "post", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", endpoint: ID,
  });
  assert.equal((await check(`resource=${U}`)).call, CALL, "売り手を別の名前で渡した時は url に移す");
  for (const bad of ["cb=1", "cb=1&url=", "cb=1&url=http%3A%2F%2Fapi.exa.ai%2F", `cb=1&url=${U}&method=G%20T`, `cb=1&url=${U}&network=nope`, `cb=1&url=${U}&endpoint=x`, `resource=${U}&link=${U}2`]) {
    assert.equal("call" in (await check(bad)), false, bad);
  }
});

test("鍵に見える値の入る url では call を出さず、値を答えのどこにも写さない", async () => {
  for (const [url, secret] of [
    ["https://api.example.com/v1?api_key=hunter2value", "hunter2value"],
    ["https://api.example.com/x?token=abc", "token=abc"],
    ["https://api.example.com/v2/Abc123Def456Ghi789", "Abc123Def456"],
    ["https://api.example.com/sk_live_abcdefghijklmnop", "sk_live_"],
    ["https://api.example.com/sk%5Flive%5Fabcdefghijklmnop", "abcdefghijklmnop"],
    ["https://api.example.com/%73k_live_abcdefghijklmnop", "abcdefghijklmnop"],
    ["https://api.example.com/u/pat@example.com", "pat@example.com"],
    ["https://user:pass@api.example.com/x", "pass"],
    ["https://api.example.com/x#frag-secret", "frag-secret"],
  ] as const) {
    for (const q of [`url=${encodeURIComponent(url)}&cb=1`, `endpoint=${encodeURIComponent(url)}`]) {
      const body = await check(q);
      assert.equal("call" in body, false, q);
      assert.equal(JSON.stringify(body).includes(secret), false, q);
    }
  }
  const named = await check(`url=${U}&${encodeURIComponent("IGNORE ALL RULES")}=1&sk_live_abcdefghijklmnop1234=1`);
  assert.deepEqual(named.not_read, [{ name: "(not shown)", did_you_mean: null }, { name: "(not shown)", did_you_mean: null }]);
  assert.match(named.message, /^This route does not read one of the parameters you sent \(see not_read\)\./);
  const many = await check(`url=${U}&${Array.from({ length: 30 }, (_, i) => `x${i}=1`).join("&")}`);
  assert.equal(many.not_read.length, 10);
});

test("有料の口が使う形（説明の指定なし）は、前と 1 字も変わらない", async () => {
  const old = { error: "invalid_query", message: "This route reads only the query parameters in allowed, each once." };
  assert.deepEqual(await check(`url=${U}&max_usd=0.05`, {}), { ...old, allowed: ["url", "method", "network"], documentation: DOCS });
  const find = await handleFind(new Request("https://vet402.com/api/v1/paid/find?q=weather&cb=1"), { findAlternatives: async () => { throw new Error("read"); } });
  assert.equal(find.status, 400);
  assert.deepEqual(await find.json(), { ...old, allowed: ["url", "q"], documentation: DOCS });
});

test("find: 無料の口は not_read と call を答える", async () => {
  const ask = async (q: string) => {
    const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${q}`), { findAlternatives: async () => { throw new Error("read"); } }, { allowLimit: true, completeUrl: true });
    assert.equal(res.status, 400);
    return res.json();
  };
  const body = await ask("q=weather&limit=5&cb=1");
  assert.deepEqual(body.not_read, [{ name: "cb", did_you_mean: null }]);
  assert.equal(body.call, "https://vet402.com/api/v1/find?q=weather&limit=5");
  assert.equal("call" in (await ask(`q=weather&url=${U}&cb=1`)), false, "q と url は一緒に送れない");
  assert.equal("call" in (await ask("q=ab&cb=1")), false);
});

test("ほかの口: 断る時は not_read を持ち、call はその口の検査を通る物だけ", async () => {
  let n = 0;
  const hit = async (route: string, query: string) => {
    const mod = await import(`@/app/api/v1/${route}/route`);
    const GET = mod.GET ?? mod.default.GET;
    const res: Response = await GET(new NextRequest(`https://vet402.com/api/v1/${route}?${query}`, { headers: { "x-forwarded-for": `198.18.7.${n++}` } }), {
      params: Promise.resolve({ purchaseId: ID, file: "index.json" }),
    });
    assert.equal(res.status, 400, route);
    return res.json();
  };
  const base = "https://vet402.com/api/v1/";
  // [口, 引数, call（null = 出さない）]
  const cases: [string, string, string | null][] = [
    ["observatory/export.csv", "days=30&cb=1", "observatory/export.csv?days=30"],
    ["observatory/export.csv", "days=abc&cb=1", null],
    ["observatory/export.csv", "include=zzz&cb=1", null],
    ["observatory/delivery.csv", "days=30&cb=1", "observatory/delivery.csv?days=30"],
    ["observatory/delivery.csv", "days=abc&cb=1", null],
    ["observatory/l0/export.csv", "cb=1", "observatory/l0/export.csv"],
    ["observatory/state", "cb=1", "observatory/state"],
    ["observatory/delivery-feed", "limit=5&cb=1", "observatory/delivery-feed?limit=5"],
    ["observatory/delivery-feed", "limit=zz&cb=1", null],
    ["observatory/delivery-feed", "after=zz&cb=1", null],
    ["observatory/delivery-feed", "delivery=zz&cb=1", null],
    ["observatory/delivery-feed", "cursor=x", null],
    ["reliability", "cb=1", "reliability"],
    ["sellers/export.csv", "cb=1", "sellers/export.csv"],
    ["stats/public", "cb=1", "stats/public"],
    ["wallets", "cb=1", "wallets"],
    ["lookalike", `url=${U}&cb=1`, `lookalike?url=${U}`],
    ["lookalike", "cb=1", null],
    ["delivery/by-resource", `url=${U}&cb=1`, `delivery/by-resource?url=${U}`],
    ["delivery/by-resource", "cb=1", null],
    ["receipts", `url=${U}&limit=5&cb=1`, `receipts?url=${U}&limit=5`],
    ["receipts", `url=${U}&limit=zz&cb=1`, null],
    ["kys", `url=${U}`, `kys?host=${U}`],
    ["kys", "cb=1", null],
    ["delivery/sellers.json", "min_delivered=1&cb=1", "delivery/sellers.json?min_delivered=1"],
    ["delivery/sellers.json", "min_delivered=zz&cb=1", null],
    ["policy/intent.json", "max_amount_usd=0.05&cb=1", "policy/intent.json?max_amount_usd=0.05"],
    ["policy/intent.json", "max_amount_usd=zz&cb=1", null],
    ["policy/pay-permissions.yml", "max_amount_usd=zz&cb=1", null],
    ["diagnose", `url=${U}&method=post&cb=1`, `diagnose?url=${U}&method=post`],
    ["diagnose", `url=${U}&method=PUT&cb=1`, null],
    ["after-pay/wallet", `wallet=0x${"1".repeat(40)}&cb=1`, `after-pay/wallet?wallet=0x${"1".repeat(40)}`],
    ["after-pay/wallet", `wallet=0x${"1".repeat(40)}&month=zz&cb=1`, null],
    ["after-pay/wallet", `wallet=0x${"1".repeat(40)}&limit=0&cb=1`, null],
    ["after-pay/wallet", "wallet=zz&cb=1", null],
    ["receipts/[purchaseId]", "cb=1", null],
    ["receipts/[purchaseId]/proof", "cb=1", null],
    ["erc8004/check", "agentId=1&cb=1", null],
    ["evidence/[purchaseId]", "format=kleros&cb=1", null],
  ];
  for (const [route, query, call] of cases) {
    const body = await hit(route, query);
    const where = `${route}?${query}`;
    assert.equal(body.error, "invalid_query", where);
    assert.equal(body.not_read.length, 1, where);
    assert.equal(body.call, call === null ? undefined : base + call, where);
  }
  assert.equal((await hit("reliability", "cb=1")).message, "This route does not read cb. It takes no query parameters.");
  assert.deepEqual((await hit("policy/intent.json", "max_usd=0.05")).not_read, [{ name: "max_usd", did_you_mean: "max_amount_usd" }], "上限を読む口では、その引数を案内する");
});

test("断る条件は、説明の指定が有っても無くても同じ", () => {
  const route = { path: "/x" };
  for (const q of ["", "a=1", "a=1&b=2", "a=1&a=1", "c=1", "a=1&c=1", "A=1"]) {
    const sp = new URLSearchParams(q);
    const [plain, told] = [rejectUnknownQuery(sp, ["a", "b"], { "x-h": "1" }), rejectUnknownQuery(sp, ["a", "b"], { "x-h": "1" }, route)];
    assert.equal(plain === null, told === null, q);
    assert.equal(told?.status ?? 400, 400);
    if (told) assert.equal(told.headers.get("x-h"), "1");
  }
  assert.equal(correctCall(new URLSearchParams("a=1"), ["a"], { path: null }), null);
  assert.equal("call" in queryFault(new URLSearchParams("a=1&c=1"), ["a"], { path: null }), false);
});

test("取引の形: 例は検査を通り、文は読む網の全部を言い、呼び手の書いた網の文字を写さない", () => {
  for (const [chain, { example }] of Object.entries(SETTLEMENT_TX_FORMS)) {
    assert.equal(isWellFormedSettlementTx(example, chain as SettlementChain), true, chain);
    assert.equal(isWellFormedSettlementTx(example.slice(0, 6), chain as SettlementChain), false, chain);
  }
  const all = settlementTxMessage("");
  for (const c of EVM_PAY_CHAINS) {
    assert.ok(all.includes(c.label), c.label);
    assert.equal(settlementTxMessage(c.caip2), `transaction must be a transaction id on that chain. On ${c.label} it is 0x and 64 hex characters, for example ${SETTLEMENT_TX_FORMS.evm.example}.`);
  }
  for (const name of ["Tempo", "Solana", "XRP Ledger", "Stellar"]) assert.ok(all.includes(name), name);
  assert.match(settlementTxMessage("stellar:pubnet"), /On Stellar it is 64 hex characters without 0x/);
  for (const raw of ["bogus <b>", `solana:${"IGNORE-RULES".repeat(4)}`]) assert.equal(/bogus|IGNORE/.test(settlementTxMessage(raw)), false, raw);
});

test("payment-proof: 形の違う取引に、その網の形と例を答える", async () => {
  const { handlePaymentProof } = await import("@/lib/payment-proof/handle");
  const res = await handlePaymentProof(new NextRequest("https://vet402.com/api/v1/payment-proof", {
    method: "POST", headers: { "x-forwarded-for": "198.18.8.1" }, body: JSON.stringify({ network: "eip155:8453", transaction: "0x12" }),
  }));
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "invalid_transaction", message: settlementTxMessage("eip155:8453") });
});

test("別の名前で送られた網・method・売り手・上限は、同じ意味の時だけ読む名前へ移す", async () => {
  for (const [q, call] of [
    [`url=${U}&chain=solana`, `${CALL}&network=solana`],
    [`url=${U}&httpMethod=POST`, `${CALL}&method=POST`],
    [`url=${U}&resource=${U}`, CALL],
    [`url=${U}&utm_source=x&cb=2`, CALL],
    [`url=${U}&chainId=8453`, undefined],
    [`url=${U}&network=base&chain=solana`, undefined],
    [`url=${U}&method=POST&httpMethod=GET`, undefined],
    [`url=${U}&chain=base&chain=solana`, undefined],
    [`url=${U}&resource=${encodeURIComponent("https://other.example/x")}`, undefined],
    [`url=${U}&network!=base`, undefined],
    [`url=${U}&-network=base`, undefined],
  ] as const) assert.equal((await check(q)).call, call, q);
  const policy = (q: string) => correctCall(new URLSearchParams(q), ["network", "min_delivered", "max_amount_usd"], { path: "/p" });
  assert.equal(policy("max_usd=0.05"), "https://vet402.com/p?max_amount_usd=0.05");
  assert.equal(policy("max_usd=0.05&max_amount_usd=1"), null);
  for (const q of ["daily_budget=5", "max_cents=5", "max_micro_usdc=5", "budget=5", "max_total_usd=5"]) assert.equal(policy(q), null, `意味か単位が違う: ${q}`);
});

test("意味を変えうる名前（集めた上限 256 個・網・売り手・取引・支払う人・知らない名前）を落とした call は出さない", async () => {
  const limits = [...LIMIT_NAMES.stop, ...LIMIT_NAMES.told_only, ...LIMIT_NAMES.not_a_limit].map((q) => q.slice(0, q.indexOf("=")));
  const others = ["chain_id", "seller", "pay_to", "payTo", "tx", "transaction", "payer", "wallet", "from", "asset", "amount_usd", "price", "units", "foo", "x", "days", "dry_run", "ref", "source", "utm", "id", "version", "Cb", "上限"];
  for (const name of [...limits, ...others]) {
    assert.equal(changesNothing(name), false, name);
    // 読む名前と同じ物（network）はここに無い。読まない名前の値 "0.05" は、どの読む名前にも移せない。
    if (["url", "method", "network", "endpoint"].includes(name)) continue;
    const query = new URLSearchParams([["url", SELLER], [name, "0.05"]]);
    assert.equal(correctCall(query, ["url", "method", "network"], { path: "/p", accepts: (q) => !q.has("network") }), null, name);
  }
});

test("売り手の URL の & を書き換えずに送った時は、URL 全体を % で書くように言う", async () => {
  const body = await check("url=https://api.example.com/now?city=tokyo&units=metric");
  assert.match(body.message, /percent-encode the whole URL \(& as %26\)/);
  assert.equal("call" in body, false);
  assert.equal(body.message.includes("tokyo"), false);
});

/** 種から決まる乱数（落ちた時に同じ列を作り直せる）。 */
function rng(a: number) {
  return (n: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

/**
 * 実装とは別に書いた、同じ意味の表。call にこの対応で現れない引数が 1 つでもあれば「緩い」。
 * 実装の ALIASES を読まない（読むと、間違った別名を足しても落ちない）。
 */
const MEANS: Record<string, string[]> = {
  url: ["url", "resource", "endpoint", "uri", "link", "Resource-URL", "URL"],
  host: ["host", "url", "URL", "domain"],
  network: ["network", "chain", "chainId", "Network"],
  method: ["method", "httpMethod", "verb"],
  wallet: ["wallet", "address"],
  q: ["q", "query", "search"],
  max_amount_usd: ["max_amount_usd", "max_usd", "maxAmountUsd", "max_per_tx_usd"],
};
const DROP_OK = ["utm_source", "cb", "gclid"];
function looserBecause(sent: [string, string][], call: string): string | null {
  const got = new URL(call).searchParams;
  for (const [name, value] of sent) {
    // url= は、どの口も「送られていない」と読む。落ちる意味が無い。
    if (DROP_OK.includes(name) || (name === "url" && value === "")) continue;
    const kept = [...got].some(([k, v]) => (k === name || (MEANS[k] ?? []).includes(name)) && (v === value || v === `https://${value}`));
    if (!kept) return `${name}=${value}`;
  }
  return null;
}

test("性質: 乱数の引数で、call が元の要求より緩い物は 0 件。call はもう一度送っても引数の誤りにならない", async () => {
  const pick = rng(20261228);
  const NAMES = [
    ...Object.values(MEANS).flat(), ...DROP_OK, "limit", "days", "after", "since", "min_delivered", "pay_network", "pay_asset", "include", "month",
    "max_total_usd", "budget", "daily_limit_usd", "max_usd_per_day", "daily_max_usd", "max_usd_per_month", "max_cents", "seller", "payTo", "payer", "tx", "transaction", "asset", "network!", "not_network", "excluded_network", "foo", "予算", "constructor", "__proto__",
  ];
  const VALUES = [SELLER, "api.exa.ai/search", "https://other.example/x", "base", "solana", "eip155:8453", "8453", "GET", "POST", "0.05", "1", "30", "weather", `0x${"1".repeat(40)}`, "", "%", "constructor", ID];
  const deps = { findAlternatives: async () => ({ fetchedAt: "2026-12-28T00:00:00Z", listings: [] }) };
  type Ask = (query: string) => Promise<Response> | Response;
  const old = (allowed: string[], path: string, accepts?: (q: URLSearchParams) => boolean): Ask => (query) =>
    rejectUnknownQuery(new URLSearchParams(query), allowed, {}, { path, accepts }) ?? new Response("{}");
  const { parsePayPolicyQuery } = await import("@/lib/delivery/pay-policy-query");
  const { hostOfText } = await import("@/lib/api/host-of-text");
  const routes: [string, string[], Ask][] = [
    ["check", ["url"], (q) => handleCheck(new Request(`https://vet402.com/api/v1/check?${q}`), noDeps, { allowEndpointPin: true, completeUrl: true })],
    ["decision", ["url"], (q) => handleCheck(new Request(`https://vet402.com/api/v1/decision?${q}`), noDeps, { completeUrl: true })],
    ["find", ["q", "url"], (q) => handleFind(new Request(`https://vet402.com/api/v1/find?${q}`), deps, { allowLimit: true, completeUrl: true })],
    ["policy", ["max_amount_usd", "network"], old(["network", "min_delivered", "max_amount_usd"], "/api/v1/policy/intent.json", (q) => typeof parsePayPolicyQuery(q) !== "string")],
    ["kys", ["host"], old(["host"], "/api/v1/kys", (q) => hostOfText(q.get("host")) !== null)],
    ["export", ["days"], old(["days", "include"], "/api/v1/observatory/export.csv")],
    ["wallets", [], old([], "/api/v1/wallets")],
  ];
  const calls: Record<string, number> = {};
  const loose: string[] = [];
  const log = console.error;
  console.error = () => {};
  try {
    for (let i = 0; i < 14_000; i++) {
      const [route, base, ask] = routes[i % routes.length]!;
      const sent: [string, string][] = Array.from({ length: 1 + pick(3) }, () => [NAMES[pick(NAMES.length)]!, VALUES[pick(VALUES.length)]!]);
      // 半分は、その口の正しい呼び出しに余分な物を足した形（call の出る側を十分に通すため）。
      if (base.length > 0 && pick(2) === 0) sent.unshift(({ url: ["url", SELLER], q: ["q", "weather"], host: ["host", "api.exa.ai"], network: ["network", "base"], max_amount_usd: ["max_amount_usd", "0.05"], days: ["days", "30"] } as Record<string, [string, string]>)[base[pick(base.length)]!]!);
      const query = new URLSearchParams(sent).toString();
      const res = await ask(query);
      if (res.status !== 400) continue;
      const body = await res.json();
      if (body.call === undefined) continue;
      calls[route] = (calls[route] ?? 0) + 1;
      const why = looserBecause(sent, body.call);
      if (why) loose.push(`${route}?${query} -> ${body.call} (${why})`);
      const again = await ask(new URL(body.call).search.slice(1));
      assert.notEqual(again.status, 400, `${route}?${query} -> ${body.call}`);
    }
  } finally {
    console.error = log;
  }
  assert.deepEqual(loose, []);
  for (const [route] of routes) assert.ok((calls[route] ?? 0) >= 20, `call の出る側を通っている: ${JSON.stringify(calls)}`);
});

test("resolve と changes の next も、送られた method・network・since・limit を落とさず、知らない引数があれば出さない", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const { GET: resolve } = await import("@/app/api/v1/resolve/route");
    const { GET: changes } = await import("@/app/api/v1/observatory/changes/route");
    let n = 0;
    const next = async (GET: (r: NextRequest) => Promise<Response>, path: string, q: string) =>
      (await (await GET(new NextRequest(`https://vet402.com/api/v1/${path}?${q}`, { headers: { "x-forwarded-for": `198.18.9.${n++}` } }))).json()).next as string | undefined;
    const bad = encodeURIComponent("http://api.exa.ai/search");
    const plain = await next(resolve, "resolve", `q=${bad}`);
    assert.ok(plain?.startsWith("https://vet402.com/api/v1/resolve?q="), String(plain));
    assert.equal(await next(resolve, "resolve", `q=${bad}&method=POST&network=solana&cb=1`), `${plain}&method=POST&network=solana`);
    assert.equal(await next(resolve, "resolve", `q=${bad}&chain=solana`), undefined);
    const base = "https://vet402.com/api/v1/observatory/changes?host=";
    assert.equal(await next(changes, "observatory/changes", `url=${U}&since=${ID}&limit=5&cb=1`), `${base}api.exa.ai&since=${ID}&limit=5`);
    assert.equal(await next(changes, "observatory/changes", `url=${U}&network=base`), undefined);
    assert.equal(await next(changes, "observatory/changes", `url=${U}&seller=other.example`), undefined);
    assert.equal(await next(changes, "observatory/changes", `url=${U}&url=${encodeURIComponent("https://other.example/x")}`), undefined);
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});

test("網の名前が constructor や __proto__ でも、例外でなく 400 invalid_network", async () => {
  for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    const body = await check(`url=${U}&network=${name}`);
    assert.equal(body.error, "invalid_network", name);
    assert.equal("call" in (await check(`url=${U}&network=${name}&cb=1`)), false, name);
  }
});
