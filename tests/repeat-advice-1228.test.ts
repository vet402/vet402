// 支払いの後の「次にする事」の文を、頁が名指しする版の @vet402/sdk（packages/sdk）で動かす表。
// 組: 前の支払いの状態 × idempotencyKey × paymentJournal × 起動し直し × 経った時間 × 払った売り手 × 呼び方（safePay か、仕事ごとに包んだ fetch）。どの助言も、払うのは合わせて 1 回。
// 文は頁を描いて拾い、tests/repeat-advice-1228.json に種類つきで全部載っている事を見る。新しい文は、種類を決めて載せるまで通らない。
import "./helpers/css-module-stub";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import type * as Sdk from "@vet402/sdk";
import { renderDocsMarkdown } from "@/app/docs/md/pages";
import * as Mcp from "@/lib/docs/mcp-page-text";
import * as D from "@/lib/docs/safe-pay-details";
import { renderSdkMarkdown } from "@/lib/front-door/sdk-page";
import { renderSdkProgramMarkdown } from "@/lib/front-door/sdk-program-page";
import { renderAgentPaymentSafetyMarkdown, renderX402PaymentTimeoutRetryMarkdown } from "@/lib/markdown/public-pages";
import { X402_ERRORS } from "@/lib/x402-errors/catalog";
import { renderX402ErrorMarkdown, renderX402ErrorsMarkdown } from "@/lib/x402-errors/markdown";
import { renderStill402Markdown } from "@/lib/x402-errors/still-402";
import { linkModules, SDK_DIR } from "./helpers/released-sdk";
import { createOfficialWorld, SELLER } from "./_official-x402-seller.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const PRICE = 10_000n;
const DAY = 24;
const SHAPE = "a".repeat(64);
const realNow = Date.now;
const root = mkdtempSync(join(tmpdir(), "vet402-sdk-"));
/** 同じ版を別の場所から読むと、記憶を分け合わない。起動し直した process をこれで表す。 */
let first: typeof Sdk;
let restarted: typeof Sdk;
before(async () => {
  linkModules(root);
  const load = async (name: string) => {
    mkdirSync(join(root, name));
    for (const part of ["dist", "package.json"]) cpSync(join(SDK_DIR, part), join(root, name, part), { recursive: true });
    return (await import(pathToFileURL(join(root, name, "dist/index.js")).href)) as typeof Sdk;
  };
  first = await load("first");
  restarted = await load("restarted");
});
after(() => rmSync(root, { recursive: true, force: true }));

/** settled: 金は動き、答えが届かない。open: 署名は売り手の手元に在り、まだ動いていない（期限の前なら後から動く）。 */
type Case = { state: "settled" | "open"; key: boolean; journal: boolean; restart: boolean; hours: 0 | 1 | 25; seller: "same" | "alternative"; via: "safePay" | "wrapper" };
const CASES: Case[] = [];
for (const state of ["settled", "open"] as const)
  for (const key of [true, false])
    for (const journal of [true, false])
      for (const restart of [false, true])
        for (const hours of [0, 1, 25] as const) for (const seller of ["same", "alternative"] as const)
          for (const via of ["safePay", "wrapper"] as const) CASES.push({ state, key, journal, restart, hours, seller, via });
const name = (c: Case) => `${c.state} key=${c.key} journal=${c.journal} restart=${c.restart} +${c.hours}h ${c.seller} ${c.via}`;
/** 文が「確かめてから」と言う 2 つの組。REPEAT_SAFELY と REPEAT_MEMORY の読み方。 */
const recordIsGone = (c: Case) => (!c.journal && c.restart) || (!c.key && c.hours >= DAY);

let jobs = 0;
type Later = {
  first: Any;
  /** もう 1 度の呼び出し。 */
  repeat: (over?: Any, url?: string) => Promise<Any>;
  /** 失敗の辞典の確かめる手順の答え。 */
  chain: () => "USED" | "STILL OPEN" | "EXPIRED UNUSED";
  verdict: (v: "ALLOW" | "WARN") => void;
};
/** 1 回めを払い、答えが届かない所から act を動かし、待っていた支払いも届けた後の、払った回数。 */
async function payments(c: Case, act: (x: Later) => Promise<unknown>): Promise<number> {
  const w: Any = createOfficialWorld();
  const rows = new Map<string, Any>();
  const store = { get: async (k: string) => rows.get(k) ?? null, put: async (k: string, v: Any) => void rows.set(k, structuredClone(v)) };
  const id = `job-${++jobs}`;
  let verdict = c.seller === "same" ? "ALLOW" : "WARN";
  let asked = "";
  let held: { request: Request; authorization: Any } | null = null;
  const doFetch = async (input: Any, init: Any): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (request.headers.has("payment-signature") && held === null) {
      held = { request: request.clone(), authorization: JSON.parse(Buffer.from(request.headers.get("payment-signature")!, "base64").toString()).payload.authorization };
      if (c.state === "settled") await w.fetch(request);
      throw new TypeError("fetch failed");
    }
    if (url.pathname.endsWith("/resolve")) asked = url.searchParams.get("q") ?? "";
    const res: Response = await w.fetch(input, init);
    if (!/\/decision$/.test(url.pathname)) return res;
    const alternatives = [{ resourceUrl: `${SELLER}/v2/other`, network: "eip155:8453", method: "GET", inputShapeHash: SHAPE, payTo: null, amount: null }];
    return Response.json({ ...(await res.json()), recommendation: asked.endsWith("/v2/other") ? "ALLOW" : verdict, inputShapeHash: SHAPE, alternatives });
  };
  const call = async (sdk: typeof Sdk, over: Any = {}, url = `${SELLER}/v2/quote`): Promise<Any> => {
    const options = {
      maxUsd: 0.05, chainCheckMs: 50, fallback: c.seller === "same" ? ("off" as const) : ("same-use" as const),
      ...(c.key ? { idempotencyKey: id } : {}), ...(c.journal ? { paymentJournal: store } : {}), ...over,
    };
    if (c.via === "safePay") return sdk.safePay(url, undefined, { account: w.buyer, fetch: doFetch as Any, ...options });
    // 頁の例と同じく、呼ぶたびに包み直す。
    let seen: Any = null;
    await sdk.wrapFetchWithSafePay(doFetch as Any, w.buyer, { ...options, onResult: (r) => (seen = r) })(url).catch((e: unknown) => assert.ok(e instanceof sdk.SafePayError, String(e)));
    return seen;
  };
  w.chain.down = true;
  const result = await call(first);
  assert.deepEqual([result.status, result.paymentState], ["failed", "may_have_paid"], name(c));
  assert.equal(new URL(held!.request.url).pathname, c.seller === "same" ? "/v2/quote" : "/v2/other");
  w.chain.down = false;
  verdict = "ALLOW";
  w.chain.timeShift = w.chain.apiShift = c.hours * 3600;
  Date.now = () => realNow() + c.hours * 3600_000;
  try {
    const { authorization, request } = held!;
    await act({
      first: result,
      repeat: (over, url) => call(c.restart ? restarted : first, over, url),
      chain: () => (w.used.has(authorization.nonce.toLowerCase()) ? "USED" : Date.now() / 1000 >= Number(authorization.validBefore) ? "EXPIRED UNUSED" : "STILL OPEN"),
      verdict: (v) => (verdict = v),
    });
    if (c.state === "open") await w.fetch(request);
  } finally {
    Date.now = realNow;
  }
  return Number(w.moved() / PRICE);
}

/** 助言の種類ごとの動き。文の側は repeat-advice-1228.json の種類がここを指す。 */
const ADVICE: Record<string, (c: Case, x: Later) => Promise<unknown>> = {
  // 同じ名前と記録で繰り返す。どちらかが欠けて記録が残らない組では、先に確かめる。
  repeat_safely: async (c, x) => {
    if (recordIsGone(c) && x.chain() !== "EXPIRED UNUSED") return;
    await x.repeat();
  },
  // 名前と記録の有無によらず、EXPIRED UNUSED と読めた後だけ署名する。
  chain_first: async (_c, x) => {
    if (x.chain() === "EXPIRED UNUSED") await x.repeat();
  },
  stop: async () => undefined,
  // ほかの売り手は not_paid の時だけ。この 1 回めは not_paid でない。
  other_seller: async (_c, x) => {
    if (x.first.paymentState === "not_paid") await x.repeat({}, `${SELLER}/v2/other`);
  },
};

test("助言のとおりに動くと、どの組でも払うのは 1 回まで。動いた支払いは 1 回のまま", async (t) => {
  const over: string[] = [];
  let runs = 0;
  for (const [kind, act] of Object.entries(ADVICE))
    for (const c of CASES) {
      runs++;
      const n = await payments(c, (x) => act(c, x));
      if (n > 1) over.push(`${kind}: ${name(c)}`);
      // 期限が過ぎて動かなかった支払いは、助言のとおりに払い直して 1 回になる。
      const buys = c.state === "settled" || c.hours === 0 || kind === "repeat_safely" || kind === "chain_first";
      assert.equal(n >= 1, buys, `${kind}: ${name(c)}: ${n}`);
    }
  t.diagnostic(`助言どおり: ${CASES.length} 組 x ${Object.keys(ADVICE).length} 種 = ${runs}、2 回払う: ${over.length}`);
  assert.deepEqual(over, []);
});

test("文が「確かめてから」と言う組は、測った組と同じ", async () => {
  for (const c of CASES) {
    const n = await payments(c, (x) => x.repeat());
    const canStillMove = c.state === "settled" || c.hours === 0;
    assert.equal(n, canStillMove && recordIsGone(c) ? 2 : 1, name(c));
  }
  const says = (key: string, kept: string) => D.REPEAT_MEMORY.rows.find((r) => r[0] === key && r[1] === kept)!;
  assert.deepEqual([says("no", "no")[3], says("yes", "no")[3], says("yes", "yes")[3]], ["For 24 hours", "Until the process ends", "With no time limit"]);
  assert.match(says("no", "yes")[3]!, /^For 24 hours/);
  for (const text of [D.REPEAT_SAFELY, renderSdkMarkdown()]) assert.match(text, /Without the journal, a call after a restart can pay twice\. Without the key, a call after 24 hours can/);
  assert.match(D.REPEAT_SAFELY, /In those two cases run the authorization check at \S+\/errors\/settle-unconfirmed first, and call after it says EXPIRED UNUSED$/);
});

test("名前を変える・足す・落とす、allowRepeatPayment: 文のとおり、前の支払いを待たない", async () => {
  const note = D.REPEAT_NOTES.find((t) => t.startsWith("A repeat with another idempotencyKey"))!;
  assert.match(note, /one the first call did not have, or without the one it had .* can pay twice\. So can allowRepeatPayment: true\./);
  const c = (key: boolean): Case => ({ state: "settled", key, journal: true, restart: false, hours: 0, seller: "same", via: "safePay" });
  for (const [key, over] of [[true, { idempotencyKey: "another" }], [false, { idempotencyKey: "added" }], [true, { idempotencyKey: undefined }], [true, { allowRepeatPayment: true }]] as const)
    assert.equal(await payments(c(key), (x) => x.repeat(over)), 2, JSON.stringify(over));
  const avoid = X402_ERRORS.find((e) => e.slug === "settle-unconfirmed")!.avoid.join("\n");
  for (const word of [/allowRepeatPayment/, /switch to a new idempotencyKey/, /new process without the saved paymentJournal/, /after 24 hours when the first call had no idempotencyKey/, /did not have, and do not leave out one that it had/]) assert.match(avoid, word);
});

test("not_paid の後のほかの売り手: 前の支払いを覚えている間、not_paid とは答えない", async () => {
  for (const c of CASES.filter((x) => x.state === "settled" && x.seller === "same")) {
    let state = "";
    await payments(c, async (x) => {
      x.verdict("WARN");
      state = (await x.repeat()).paymentState;
    });
    assert.equal(state === "not_paid", recordIsGone(c), name(c));
  }
  // 前の支払いが無ければ、not_paid の後にほかの売り手へ払っても 1 回。
  const w: Any = createOfficialWorld({ verdict: "WARN" });
  const opts = { account: w.buyer, maxUsd: 0.05, fetch: w.fetch, fallback: "off" as const, idempotencyKey: "clean" };
  assert.equal((await first.safePay(`${SELLER}/v2/quote`, undefined, opts)).paymentState, "not_paid");
  await first.safePay(`${SELLER}/v2/other`, undefined, { ...opts, allowWarn: true });
  assert.equal(w.moved(), PRICE);
  assert.match(D.STATUS_AND_MONEY.rows.find((r) => r[1] === "not_paid")![3]!, /Another seller is safe to try when no earlier call for the job ended in may_have_paid$/);
});

const WORDS =
  /\b(again|repeat\w*|retr(?:y|ies)|same call|later|twice|(?:an)?other sellers?|safe to|sign (?:a|one|the) new|new payment|second (?:one|payment|call|purchase)|pay for|before you (?:sign|pay|call)|not_paid|may_have_paid|top up|add funds)\b/i;
async function sentences(): Promise<string[]> {
  const pages = [
    renderSdkMarkdown(), renderSdkProgramMarkdown(), await renderDocsMarkdown("safe-pay"), await renderDocsMarkdown("langchain"), await renderDocsMarkdown("langchain-test"), renderAgentPaymentSafetyMarkdown(), JSON.stringify(Mcp, null, 1), D.MCP_TOOLS_NOTE, readFileSync("public/llms.txt", "utf8"),
    renderX402ErrorsMarkdown(), ...X402_ERRORS.map((e) => renderX402ErrorMarkdown(e, null)), renderStill402Markdown(null), renderX402PaymentTimeoutRetryMarkdown(),
  ];
  const parts = pages.join("\n").split("\n").flatMap((l) => l.split(" | ")).flatMap((l) => l.split(/(?<=[.?!:])\s+(?=[A-Z`"])/));
  return [...new Set(parts.map((s) => s.replace(/^\s*(?:[-*#|]+|\d+\.)\s*|\s*\|?\s*$/g, "")).filter((s) => WORDS.test(s)))];
}

test("頁の文は、1 つずつ種類が決まっている", async () => {
  const book = JSON.parse(readFileSync("tests/repeat-advice-1228.json", "utf8")) as Record<string, string[]>;
  // no_payment: 金を動かさない読み直しか、事実の説明。払う事を勧めない。
  assert.deepEqual(Object.keys(book).sort(), [...Object.keys(ADVICE), "no_payment"].sort());
  const kept = Object.values(book).flat();
  assert.equal(new Set(kept).size, kept.length, "1 つの文は 1 つの種類");
  const shown = await sentences();
  assert.deepEqual(shown.filter((s) => !kept.includes(s)), [], "種類の決まっていない文");
  assert.deepEqual(kept.filter((s) => !shown.includes(s)), [], "頁に無い文");
});
