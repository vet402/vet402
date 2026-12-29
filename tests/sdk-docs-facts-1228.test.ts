// SDK の文書（/docs/sdk.md・/docs/safe-pay・/x402/agent-payment-safety）の文を、頁が名指しする版の @vet402/sdk（packages/sdk）で 1 つずつ確かめる。
// 売り手・署名の検査・残高は公式の x402 の部品（tests/_official-x402-seller.mjs）。外へは何も出ない。
import "./helpers/css-module-stub";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { before, test } from "node:test";
import ts from "typescript";
import type * as Sdk from "@vet402/sdk";
import { LOCAL_MCP_TOOLS } from "@/components/docs/local-mcp-tools";
import * as D from "@/lib/docs/safe-pay-details";
import { FETCH_WRAPPER, PAY_FUNCTION, SAFE_PAY_ACROSS_PROCESSES, SAFE_PAY_KEEPS, SAFE_PAY_RULES } from "@/lib/docs/safe-pay-page-text";
import { renderSdkMarkdown, SDK_PAGE_EXAMPLE } from "@/lib/front-door/sdk-page";
import { AGENT_PAYMENT_SAFETY_PAGE, AGENT_PAYMENT_SAFETY_PAY_OR_REFUSE } from "@/lib/x402/agent-payment-safety-sections";
import { loadSdk, SDK_DIR, SDK_TYPES } from "./helpers/released-sdk";
import { createOfficialWorld, SELLER } from "./_official-x402-seller.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
let sdkPackage: typeof Sdk;
before(async () => {
  sdkPackage = await loadSdk();
});
const safePay: typeof Sdk.safePay = (...a) => sdkPackage.safePay(...a);
const PRICE = 10_000n;
const OTHER = `0x${"9".repeat(40)}`;

/** 1 つの世界。decision を書き換え、通った順番を残す。 */
function world(o: { world?: Any; decision?: (d: Any) => void; noRecord?: "host unknown" | "host known"; down?: boolean; journal?: Any } = {}) {
  const w: Any = createOfficialWorld(o.world ?? {});
  const log: string[] = [];
  const doFetch = async (input: Any, init: Any) => {
    const url = String(input?.url ?? input);
    const paid = new Headers(input?.headers ?? init?.headers).has("payment-signature");
    const api = url.startsWith("https://vet402.com/");
    log.push(url.startsWith(SELLER) ? (paid ? "pay" : "402") : !api ? "chain" : /\/decision\b/.test(url) ? "decision" : new URL(url).pathname.replace("/api/v1/", ""));
    if (api && o.down) return Response.json({ error: "internal_error" }, { status: 500 });
    if (o.noRecord && log.at(-1) === "resolve") return Response.json({ resource: null, endpoint: null });
    if (o.noRecord && log.at(-1) === "decision") return Response.json({ error: "not_found", host_known: o.noRecord === "host known" }, { status: 404 });
    const res = await w.fetch(input, init);
    if (!o.decision || log.at(-1) !== "decision") return res;
    const body = await res.json();
    o.decision(body);
    return Response.json(body);
  };
  const account = { address: w.buyer.address, signTypedData: (t: Any) => (log.push(`sign ${t.primaryType}`), w.buyer.signTypedData(t)) };
  const call = (path: string, opts: Any = {}): Promise<Any> => safePay(`${SELLER}${path}`, undefined, { account, maxUsd: 0.05, fetch: doFetch as Any, fallback: "off", ...opts });
  const signed = () => log.filter((l) => l === "sign TransferWithAuthorization").length;
  return { w, log, doFetch: doFetch as Any, account, call, signed };
}
function journal(fail: { get?: boolean; putsBeforeFailure?: number } = {}, log: string[] = []) {
  const rows = new Map<string, Any>();
  let puts = 0;
  return {
    get: async (k: string) => {
      if (fail.get) throw new Error("disk");
      return rows.get(k) ?? null;
    },
    put: async (k: string, v: Any) => {
      if (++puts > (fail.putsBeforeFailure ?? Infinity)) throw new Error("disk");
      log.push(`journal ${v.state}`);
      rows.set(k, v);
    },
  };
}
const row = (t: D.DocTableData, ...starts: string[]) => {
  const hit = t.rows.find((r) => starts.every((s, i) => r[i]!.startsWith(s)));
  assert.ok(hit, `${t.label}: ${starts.join(", ")}`);
  return hit;
};

test("読む順番は SAFE_PAY_ORDER のとおり", async () => {
  const { call, log, w } = world();
  const r = await call("/v2/quote", { paymentJournal: journal({}, log) });
  assert.equal(r.status, "paid");
  assert.deepEqual(log.slice(0, 7), ["402", "resolve", "decision", "402", "journal signing", "sign TransferWithAuthorization", "pay"]);
  assert.equal(w.moved(), PRICE);
  assert.deepEqual(D.SAFE_PAY_ORDER.map((s) => /earlier payment|read its 402|vet402's decision|402 again|paymentJournal\.$|to sign, and send|answer to its end|safePay receipt/.exec(s)?.[0]), [
    "earlier payment", "read its 402", "vet402's decision", "402 again", "paymentJournal.", "to sign, and send", "answer to its end", "safePay receipt",
  ]);
  assert.ok(log.indexOf("sign SafePayReceipt") > log.indexOf("pay"));
  const p = world();
  await sdkPackage.payOrRefuse({ payee: p.w.payTo, resource: `${SELLER}/v2/quote`, amountUsd: 0.05, fetch: p.doFetch, account: p.account } as Any);
  assert.ok(p.log.indexOf("decision") < p.log.indexOf("402"), p.log.join());
  // 前の支払いが残っている時は、売り手にも vet402 にも聞かずに止まる。
  const again = world();
  const opts = { paymentJournal: journal() };
  assert.equal((await again.call("/v2/drop", opts)).paymentState, "paid");
  again.log.length = 0;
  assert.equal((await again.call("/v2/drop", opts)).status, "already_paid");
  assert.ok(!again.log.includes("402") && !again.log.includes("decision"), again.log.join());
});

test("比べる物の表: 違えば、表の理由で 1 円も署名しない", async () => {
  const polygon = (d: Any) => Object.assign(d.verified_terms, { network: "eip155:137", asset: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359" });
  const cases: [string, string, Parameters<typeof world>[0], Any?][] = [
    ["payTo", "The address", { decision: (d) => (d.verified_terms.pay_to = OTHER) }],
    ["Amount", "At most the amount", { world: { verifiedAmount: "9999" } }],
    ["Amount", "At most your maxUsd", {}, { maxUsd: 0.005 }],
    ["Currency", "The USDC", { decision: (d) => (d.verified_terms.asset = OTHER) }],
    ["Scheme", "exact", { decision: (d) => (d.verified_terms.scheme = "upto") }],
    ["Network", "The network", { decision: (d) => (polygon(d), (d.verified_pay_to_by_network = [])) }],
    ["Any of them", "vet402 holds", { decision: (d) => (d.verified_terms = null) }],
  ];
  assert.equal(cases.length, D.TERMS_COMPARED.rows.length);
  for (const [field, start, o, opts] of cases) {
    const reason = row(D.TERMS_COMPARED, field, start)[2]!;
    const x = world(o);
    const r = await x.call("/v2/quote", opts);
    assert.deepEqual([r.status, r.paymentState, r.reasonCodes.includes(reason), x.signed(), x.w.moved()], ["refused", "not_paid", true, 0, 0n], `${field}: ${r.reasonCodes}`);
  }
  // 低い額は払う。ほかの網で届いた購入でも、この網で届いた受取先なら払う。
  for (const o of [{ world: { verifiedAmount: "20000" } }, { decision: polygon }]) {
    const x = world(o);
    assert.equal((await x.call("/v2/quote")).status, "paid");
    assert.equal(x.w.moved(), PRICE);
  }
});

test("判定ごとの動きの表", async () => {
  const states = { ALLOW: {}, WARN: { world: { verdict: "WARN" } }, BLOCK: { world: { verdict: "BLOCK" } }, "NO RECORD": { noRecord: "host unknown" }, "NOT CHECKED": { down: true } } as const;
  const head = D.VERDICT_BY_FUNCTION.head;
  const says = (fn: string, state: string) => row(D.VERDICT_BY_FUNCTION, fn)[head.findIndex((h) => h.startsWith(state))]!;
  const run = async (o: Parameters<typeof world>[0], opts: Any = {}) => {
    const x = world(o);
    const r = await x.call("/v2/quote", opts);
    return { r, moved: x.w.moved(), signed: x.signed() };
  };
  for (const [state, o] of Object.entries(states)) {
    const { moved, signed } = await run(o);
    assert.equal(moved === PRICE, says("safePay", state).startsWith("Pays"), `safePay ${state}`);
    if (moved === 0n) assert.ok(signed === 0 && says("safePay", state).startsWith("Stops"));
    const x = world(o);
    const p: Any = await sdkPackage.payOrRefuse({ payee: x.w.payTo, resource: `${SELLER}/v2/quote`, amountUsd: 0.05, fetch: x.doFetch, account: x.account } as Any);
    // 記録なしの時、Base では受取先の点が ALLOW なら払う（この世界の点は ALLOW）。
    const pays = says("payOrRefuse", state).startsWith("Pays") || state === "NO RECORD";
    assert.equal(p.status === "paid", pays, `payOrRefuse ${state}: ${p.decision?.reason_codes}`);
    const hook = async (opts: Any = {}) => sdkPackage.vet402BeforePay({ fetch: world(o).doFetch, ...opts })({ resource: `${SELLER}/v2/quote` }).then(() => true, () => false);
    assert.equal(await hook(), says("vet402BeforePay", state).startsWith("Goes ahead"), `hook ${state}`);
    if (state === "WARN") assert.equal(await hook({ refuseWarn: true }), false);
    if (state === "NOT CHECKED") assert.equal(await hook({ onLookupError: "refuse" }), false);
  }
  assert.equal((await run(states.WARN, { allowWarn: true })).moved, PRICE);
  // 記録なし: 知らないホストなら受取先の点で決め、ホストを知っている時は止まる。
  assert.equal((await run(states["NO RECORD"], { allowUnknown: true })).moved, PRICE);
  assert.equal((await run({ noRecord: "host known" }, { allowUnknown: true })).moved, 0n);
  const known = world({ noRecord: "host known" });
  const refused: Any = await sdkPackage.payOrRefuse({ payee: known.w.payTo, resource: `${SELLER}/v2/quote`, amountUsd: 0.05, fetch: known.doFetch, account: known.account } as Any);
  assert.deepEqual([refused.status, known.signed()], ["refused", 0]);
  for (const o of [states.BLOCK, states["NOT CHECKED"]]) assert.equal((await run(o, { allowWarn: true, allowUnknown: true })).moved, 0n);
  assert.match(says("payOrRefuse", "NO RECORD"), /^Stops when vet402 knows another URL on that host.*payee score has to be ALLOW/);
});

test("売り手の側の middleware: 既定と block-only", async () => {
  const { createTrustGate } = await import("../packages/middleware/src/core");
  const says = (i: number) => row(D.VERDICT_BY_FUNCTION, "@vet402/middleware")[i]!;
  const act = async (body: Any, status = 200, policy?: "block-only") => {
    const at = new Date().toISOString();
    const reply = async () => Response.json({ score: 90, degraded: false, signalsUnavailable: [], scoredAt: at, ...body }, { status });
    const gate = createTrustGate({ apiUrl: "https://vet402.com/api/v1", apiKey: "test", fetch: reply as Any, ...(policy ? { policy } : {}) });
    return (await gate.evaluate(OTHER)).action !== "block";
  };
  const states: [Any, number][] = [[{ recommendation: "ALLOW" }, 200], [{ recommendation: "WARN" }, 200], [{ recommendation: "BLOCK" }, 200], [{ recommendation: null }, 200], [{}, 500]];
  for (const [i, [body, status]] of states.entries()) assert.equal(await act(body, status), says(i + 1).startsWith("Goes ahead"), says(i + 1));
  assert.equal(await act({ recommendation: "WARN" }, 200, "block-only"), true);
});

test("fallback の既定は same-use で、合わせて 3 つまで。off は 1 つ", async () => {
  assert.equal(sdkPackage.DEFAULT_SAFE_PAY_MAX_ATTEMPTS, 3);
  assert.match(D.FALLBACK_NOTE, /The default is "same-use".*up to two other sellers.*fallback: "off"/);
  const hash = "a".repeat(64);
  const alternative = (n: number) => ({ resourceUrl: `${SELLER}/v2/alt${n}`, network: "eip155:8453", method: "GET", inputShapeHash: hash, payTo: null, amount: null });
  for (const [fallback, tried] of [[undefined, 3], ["same-use", 3], ["off", 1]] as const) {
    const x = world({ world: { verdict: "WARN" }, decision: (d) => Object.assign(d, { inputShapeHash: hash, alternatives: [1, 2, 3, 4].map(alternative) }) });
    const r = await x.call("/v2/quote", { fallback });
    assert.equal(r.attempts.length, tried, `${fallback}: ${JSON.stringify(r.attempts.map((a: Any) => a.url))}`);
    assert.equal(x.signed(), 0);
  }
  for (const text of [PAY_FUNCTION, FETCH_WRAPPER, SDK_PAGE_EXAMPLE, renderSdkMarkdown(), AGENT_PAYMENT_SAFETY_PAGE.sections.refuse.body]) assert.match(text, /fallback/);
});

test("status と paymentState の表: 届き方ごと", async () => {
  const at = (status: string, money: string) => row(D.STATUS_AND_MONEY, status, money);
  for (const [path, status, money, response] of [
    ["/v2/quote", "paid", "paid", true], ["/v2/s204", "paid", "paid", true], ["/v2/cut", "failed", "paid", true], ["/v2/boom", "failed", "paid", true], ["/v2/drop", "failed", "paid", false],
  ] as const) {
    const x = world();
    const r = await x.call(path);
    assert.deepEqual([r.status, r.paymentState, r.response !== null], [status, money, response], path);
    at(status, money);
    if (path === "/v2/s204") assert.ok(r.reasonCodes.includes("answer_empty"));
    if (status === "failed") assert.ok(r.refundRequest !== null, path);
    const again = await x.call(path, path === "/v2/quote" ? { maxUsd: 0.001 } : {});
    if (path !== "/v2/quote") {
      assert.deepEqual([again.status, again.paymentState, x.w.moved()], ["already_paid", "paid", PRICE], path);
      assert.ok(again.previousPayment?.txHash, path);
    }
  }
  at("already_paid", "paid");
  const lost = world();
  lost.w.chain.down = true;
  const r = await lost.call("/v2/drop", { chainCheckMs: 50 });
  assert.deepEqual([r.status, r.paymentState], ["failed", "may_have_paid"]);
  const held = await lost.call("/v2/drop", { chainCheckMs: 50 });
  assert.deepEqual([held.status, held.paymentState, lost.signed()], ["authorization_pending", "may_have_paid", 1]);
  at("failed", "may_have_paid");
  at("authorization_pending", "may_have_paid");
});

test("覚えている長さの表: 答えの無い支払いの 25 時間後と、答えが届いた後の同じ呼び出し", async () => {
  const realNow = Date.now;
  let jobs = 0;
  for (const key of ["no", "yes"])
    for (const kept of ["no", "yes"]) {
      const [, , where, unfinished, finished] = row(D.REPEAT_MEMORY, key, kept);
      const opts = () => ({ ...(key === "yes" ? { idempotencyKey: `job-${++jobs}` } : {}), ...(kept === "yes" ? { paymentJournal: journal() } : {}) });
      const lost = world();
      const o1 = opts();
      await lost.call("/v2/drop", o1);
      assert.equal((await lost.call("/v2/drop", o1)).status, "already_paid", "すぐの 2 回目は払わない");
      lost.w.chain.timeShift = lost.w.chain.apiShift = 25 * 3600;
      Date.now = () => realNow() + 25 * 3600_000;
      try {
        await lost.call("/v2/drop", o1);
      } finally {
        Date.now = realNow;
      }
      assert.equal(lost.signed() === 2, unfinished!.startsWith("For 24 hours"), `${key} ${kept}: 25 時間後に署名した回数 ${lost.signed()}`);
      const done = world();
      const o2 = opts();
      await done.call("/v2/quote", o2);
      const second = await done.call("/v2/quote", o2);
      assert.equal(second.status, finished!.startsWith("Buys again") ? "paid" : "already_paid", `${key} ${kept}`);
      assert.equal(where, kept === "yes" ? "The journal" : "This process");
    }
  // 1 つの process の中で同時に呼ぶと、2 つめは止まる。
  const both = world();
  const slow = async (i: Any, init: Any) => {
    const res = await both.doFetch(i, init);
    if (both.log.at(-1) === "pay") await new Promise((r) => setTimeout(r, 50));
    return res;
  };
  const two = await Promise.all([both.call("/v2/quote", { fetch: slow }), both.call("/v2/quote", { fetch: slow })]);
  assert.deepEqual(two.map((r) => r.status).sort(), ["authorization_pending", "paid"]);
  assert.equal(both.w.moved(), PRICE);
  // 記録を分け合わない 2 つの記録（空の記録を同時に読んだのと同じ）では、名前があっても 2 回払いうる。
  assert.match(D.REPEAT_NOTES.at(-1)!, /if both use one paymentJournal object\. Create it once\. With one per call, or two processes that start together, both can pay\. Give each job to one worker\./);
});

test("may_have_paid の後: 名前か記録が欠けると 2 回払いうる。両方あれば払わない。文はそう言う", async () => {
  const realNow = Date.now;
  for (const [named, kept, restart, later, pays] of [
    [true, true, true, true, 1n], [true, false, false, true, 1n], [true, false, true, false, 2n], [false, true, true, true, 2n], [false, false, false, true, 2n],
  ] as const) {
    const x = world();
    x.w.chain.down = true;
    const store = journal();
    const opts = (j: Any) => ({ chainCheckMs: 50, ...(named ? { idempotencyKey: `lost-${named}-${kept}-${restart}-${later}` } : {}), paymentJournal: j });
    // 記録を渡さない process の中の記録と、起動し直した後の空の記録を、新しい入れ物で表す。
    assert.equal((await x.call("/v2/drop", opts(store))).paymentState, "may_have_paid");
    x.w.chain.down = false;
    if (later) x.w.chain.timeShift = x.w.chain.apiShift = 25 * 3600;
    if (later) Date.now = () => realNow() + 25 * 3600_000;
    try {
      await x.call("/v2/drop", opts(!kept && restart ? journal() : store));
    } finally {
      Date.now = realNow;
    }
    assert.equal(x.w.moved(), PRICE * pays, `${named} ${kept} ${restart} ${later}`);
  }
  for (const [status, money] of [["failed", "may_have_paid"], ["authorization_pending", "may_have_paid"]] as const) assert.equal(row(D.STATUS_AND_MONEY, status, money)[3], D.REPEAT_SAFELY);
  assert.match(D.REPEAT_SAFELY, /same idempotencyKey and the same paymentJournal.*Without the journal, .*restart can pay twice\. Without the key, .*24 hours can pay twice/);
  assert.match(renderSdkMarkdown(), /On `may_have_paid`, repeat the same call later \(Retries\)\.[\s\S]*createFilePaymentJournal[\s\S]*after a restart can pay twice/);
  assert.match(SAFE_PAY_ACROSS_PROCESSES, /idempotencyKey: .*paymentJournal/);
});

test("記録の失敗の表", async () => {
  const says = (what: string) => row(D.JOURNAL_FAILURES, what)[1]!;
  const unread = world();
  const r = await unread.call("/v2/quote", { paymentJournal: journal({ get: true }) });
  assert.deepEqual([r.status, r.reasonCodes.includes("journal_unreadable"), unread.signed()], ["authorization_pending", true, 0]);
  assert.match(says("get, before"), /authorization_pending with journal_unreadable/);
  for (const named of [{}, { idempotencyKey: "k" }]) {
    const full = world();
    await assert.rejects(full.call("/v2/quote", { paymentJournal: journal({ putsBeforeFailure: 0 }), ...named }), /^Error: payment_journal_unwritable/);
    assert.equal(full.signed(), 0);
    const late = world();
    const l = await late.call("/v2/quote", { paymentJournal: journal({ putsBeforeFailure: 1 }), ...named });
    assert.deepEqual([l.status, l.reasonCodes.includes("journal_update_failed"), late.w.moved()], ["paid", "idempotencyKey" in named, PRICE]);
  }
  const none = world();
  await assert.rejects(none.call("/v2/quote", { paymentJournal: {} }), /invalid_payment_journal/);
  assert.equal(none.signed(), 0);
  assert.match(says("put, before") + says("put, after") + says("The object"), /payment_journal_unwritable.*journal_update_failed.*invalid_payment_journal/);
});

test("網の表: 知らない網と、その網の USDC の無い売り手では署名しない", async () => {
  const bad = world();
  await assert.rejects(bad.call("/v2/quote", { network: "polygon" }), /invalid_network/);
  const other = world();
  const r = await other.call("/v2/quote", { network: "base-sepolia" });
  assert.deepEqual([r.paymentState, other.signed()], ["not_paid", 0]);
  assert.ok(r.reasonCodes.includes("no_eligible_accept"), String(r.reasonCodes));
  assert.match(D.NETWORKS_NOTE, /no_eligible_accept/);
});

test("支払いの後に vet402 へ送る物は、文のとおりの欄だけ", async () => {
  const x = world();
  let sent: Any = null;
  const spy = async (i: Any, init: Any) => {
    if (String(i?.url ?? i).endsWith("/payments/x402")) sent = { body: JSON.parse(init.body), auth: new Headers(init.headers).get("authorization") };
    return x.doFetch(i, init);
  };
  await x.call("/v2/quote", { fetch: spy });
  assert.deepEqual(Object.keys(sent.body).sort(), ["amount", "authNonce", "network", "resource", "source", "txHash", "wallet"]);
  assert.equal(sent.body.wallet.toLowerCase(), x.w.payTo.toLowerCase());
  assert.equal(sent.auth, null);
  // 文に書いた止め方: その 1 本だけを自分で答える fetch でも、支払いの結果は同じ。
  const y = world();
  const quiet = await y.call("/v2/quote", { fetch: async (i: Any, init: Any) => (String(i?.url ?? i) === "https://vet402.com/api/v1/payments/x402" ? new Response(null, { status: 403 }) : y.doFetch(i, init)) });
  assert.deepEqual([quiet.status, quiet.paymentState, y.log.includes("payments/x402"), y.w.moved()], ["paid", "paid", false, PRICE]);
  assert.match(SAFE_PAY_KEEPS.join("\n"), /payee, transaction, amount, network, URL with its query, and authorization nonce \(POST \/api\/v1\/payments\/x402\)/);
  assert.match(readFileSync("src/app/api/v1/payments/x402/route.ts", "utf8"), /async function handlePOST[^}]*?authenticateApiRequest\(request\);\s*if \(!auth\.ok\) return auth\.error;/);
});

/** 頁の例。読み手が持っている物だけを宣言で足す。 */
const EXAMPLES: [string, string, string][] = [
  ["/docs/sdk.md", SDK_PAGE_EXAMPLE, "declare const account: import('viem').LocalAccount; declare function handle(r: Response): void; declare function report(...a: unknown[]): void;"],
  ["/docs/safe-pay pay function", PAY_FUNCTION, ""],
  ["/docs/safe-pay fetch wrapper", FETCH_WRAPPER, "declare const account: import('viem').LocalAccount; declare const body: string; declare function log(v: unknown): void;"],
  ["/docs/safe-pay journal", SAFE_PAY_ACROSS_PROCESSES, "declare const account: import('viem').LocalAccount; declare const url: string; declare const init: RequestInit | undefined;"],
];

test("例は、頁が名指しする版の型で strict の検査を通る", () => {
  const files = new Map(
    EXAMPLES.map(([, code, given], i) => {
      const imports = code.match(/^import .*;$/gm)!.join("\n");
      const rest = code.replace(/^import .*;$/gm, "");
      return [resolve(`tests/__sdk_example_${i}.ts`), /^export /m.test(rest) ? `${imports}\n${given}\n${rest}` : `${imports}\n${given}\nexport async function example() {\n${rest}\n}`];
    }),
  );
  const options: ts.CompilerOptions = {
    strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: [], paths: SDK_TYPES,
  };
  const host = ts.createCompilerHost(options);
  const { readFile, fileExists, getSourceFile } = host;
  host.readFile = (f) => files.get(f) ?? readFile(f);
  host.fileExists = (f) => files.has(f) || fileExists(f);
  host.getSourceFile = (f, v, ...rest) => (files.has(f) ? ts.createSourceFile(f, files.get(f)!, v) : getSourceFile(f, v, ...rest));
  const program = ts.createProgram([...files.keys()], options, host);
  const problems = ts.getPreEmitDiagnostics(program).map((d) => `${d.file?.fileName.split("/").pop()}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
  assert.deepEqual(problems, []);
  const sdk = program.getSourceFiles().map((f) => f.fileName).filter((f) => /@vet402\/sdk|packages\/sdk\/dist/.test(f));
  assert.ok(sdk.length > 0 && sdk.every((f) => f.startsWith(join(SDK_DIR, "dist/"))), "頁が名指しする版の型を読む");
});

test("/docs/sdk.md の例は、途中で切れた答えを受け取らない", async () => {
  const body = SDK_PAGE_EXAMPLE.replace(/^import .*;$/m, "").replace('"https://api.example.com/v1/quote"', "url").replace('"quote-1234"', "url");
  const js = ts.transpileModule(`async function run() {${body}}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const [path, want] of [["quote", "handled"], ["cut", "failed"], ["boom", "failed"], ["drop", "failed"]] as const) {
    const x = world();
    let out = "";
    const pay = (u: string, i: Any, o: Any) => safePay(u, i, { ...o, fetch: x.doFetch });
    await new Function("safePay", "createFilePaymentJournal", "account", "url", "handle", "report", `${js}; return run();`)(pay, () => journal(), x.account, `${SELLER}/v2/${path}`, () => (out = "handled"), (s: string, _r: unknown, money: string) => (out = `${s}`) && assert.equal(money, "paid"));
    assert.equal(out, want, path);
  }
});

test("どの package か: 名前・道具・版が実物と同じ", () => {
  const text = D.PACKAGES.rows.flat().join("\n");
  const pkg = (dir: string) => JSON.parse(readFileSync(`packages/${dir}/package.json`, "utf8")) as { name: string };
  for (const [dir, name] of [["sdk", "@vet402/sdk"], ["vet402", "vet402"], ["mcp-server", "@vet402/mcp-server"], ["middleware", "@vet402/middleware"]] as const) {
    assert.equal(pkg(dir).name, name);
    assert.ok(text.includes(name));
  }
  const hosted = readFileSync("src/lib/mcp/tools.ts", "utf8");
  for (const tool of ["find_and_pay", "safe_pay"]) {
    assert.ok(LOCAL_MCP_TOOLS.includes(tool) && D.MCP_TOOLS_NOTE.includes(tool));
    assert.ok(!hosted.includes(`"${tool}"`), `${tool} は hosted の道具でない`);
  }
  for (const tool of ["check_x402_seller", "safe_pay_plan"]) assert.ok(hosted.includes(`"${tool}"`) && text.includes(tool));
  assert.equal(JSON.parse(readFileSync(join(SDK_DIR, "package.json"), "utf8")).version, "0.16.0");
});

test("4 つの頁が同じ事を言う", () => {
  const sdk = renderSdkMarkdown();
  const safety = `${AGENT_PAYMENT_SAFETY_PAGE.sections.refuse.body} ${AGENT_PAYMENT_SAFETY_PAGE.sections.after.body} ${AGENT_PAYMENT_SAFETY_PAY_OR_REFUSE}`;
  assert.match(SAFE_PAY_RULES[0]!, /reads the seller's 402, then vet402's decision/);
  assert.match(sdk, /reads the seller's 402, reads vet402's decision, then reads the 402 again/);
  for (const t of [sdk, safety, row(D.TERMS_COMPARED, "Amount")[1]!]) assert.match(t, /[Aa] lower amount (?:passes|is paid)/i);
  assert.match(safety, /by default it may pay another seller with the same input shape/);
  for (const t of [sdk, D.VERDICT_BY_FUNCTION.head.join(" ")]) for (const w of ["ALLOW", "WARN", "BLOCK", "NO RECORD", "NOT CHECKED"]) assert.ok(t.includes(w), w);
  const flag = process.env.KEYLESS_DAILY_X402;
  try {
    for (const v of ["0", "1"]) {
      process.env.KEYLESS_DAILY_X402 = v;
      const size = renderSdkMarkdown().length / 3.3;
      assert.ok(size <= 800, `${v}: ${size}`);
    }
  } finally {
    if (flag === undefined) delete process.env.KEYLESS_DAILY_X402;
    else process.env.KEYLESS_DAILY_X402 = flag;
  }
});
