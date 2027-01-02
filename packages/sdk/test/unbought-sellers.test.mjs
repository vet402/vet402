// unboughtSellers: payments without a matching record pass inside the caller's limit. No network, no money, no real wallet.
// The answers have the shape read from production on 2027-01-02.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { createFileUnboughtLedger, vet402BeforePaymentHook, vet402BeforeSign, vet402OnPaymentRequested } from "../dist/index.js";

// The copy of @x402/core that @x402/evm signs with. The SDK does not install its own.
const { x402Client, x402HTTPClient } = createRequire(import.meta.resolve("@x402/evm/exact/client"))("@x402/core/client");

const BASE = "eip155:8453";
const POLYGON = "eip155:137";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAY_TO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";
const URL_ = "https://new.seller.example/v1/forecast";
const CAP = { network: BASE, asset: USDC, maxPerPayment: "5000", maxTotal: "12000" };
const REFUSE = { onUnknown: "refuse", onLookupError: "refuse" };

const offer = (over = {}) => ({ scheme: "exact", network: BASE, amount: "1000", asset: USDC, payTo: PAY_TO, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" }, ...over });
const need = (...accepts) => ({ x402Version: 2, resource: { url: URL_ }, accepts: accepts.length ? accepts : [offer()] });

const row = (a, index, match, codes) => ({ index, readable: true, scheme: a.scheme, network: a.network, asset: a.asset, amount: a.amount, pay_to: a.payTo, terms_match: match, reason_codes: codes });
const listed = (recommendation, reason_codes, match, codes, over = {}) => (accepts) => ({
  recommendation, reason_codes, not_in_catalog: false, network_unmatched: null, spending_halted: false,
  accepts: accepts.map((a, i) => (a.network === BASE ? row(a, i, match, codes) : row(a, i, false, ["evidence_unavailable"]))), ...over,
});
const NOT_BOUGHT = ["l0_pass", "l1_not_attempted", "l2_not_checked"];
const unbought = listed("WARN", NOT_BOUGHT, false, ["price_unverified"]);
const unlisted = (accepts) => ({ recommendation: null, reason_codes: [], not_in_catalog: true, network_unmatched: null, spending_halted: false, accepts: accepts.map((a, i) => row(a, i, null, ["resource_uncatalogued"])) });
const ANSWERS = {
  "ALLOW, terms match": listed("ALLOW", ["l0_pass", "l1_delivered", "l2_conform"], true, []),
  "WARN, terms match": listed("WARN", ["l0_pass", "l1_stale"], true, []),
  "WARN, listed and not bought yet": unbought,
  BLOCK: listed("BLOCK", ["l1_never_delivered"], false, ["price_unverified"]),
  "Not listed": unlisted,
  "No answer": null,
};

/** POST /check/presign. `answer` null: vet402 is down. */
const api = (answer) => async (_url, init) => {
  const { challenge, url } = JSON.parse(init.body);
  const body = typeof answer === "function" ? answer(challenge.accepts, url) : null;
  return body instanceof Response ? body : body === null ? new Response("{}", { status: 503 }) : Response.json(body);
};

/** A ledger that keeps what it was asked. */
function watched(maxCalls = Infinity) {
  const taken = [];
  return { taken, reserve: async (amount, max) => {
    const sum = taken.reduce((a, b) => a + b, 0n);
    if (taken.length >= maxCalls || sum + amount > max) return false;
    taken.push(amount);
    return true;
  } };
}

const hookOf = (answer, options = {}) => vet402BeforePaymentHook({ fetch: api(answer), ...options });
const ask = (hook, paymentRequired = need(), selectedRequirements = paymentRequired.accepts[0]) => hook({ paymentRequired, selectedRequirements });
const codeOf = (decision) => /\(([a-z0-9_]+)\)/.exec(decision?.reason ?? "")?.[1];

/** The real client of @x402/core with a wallet that counts its signatures. */
function wallet(options, calledUrl = URL_) {
  const account = privateKeyToAccount(generatePrivateKey());
  const seen = { signatures: 0 };
  const signer = { address: account.address, signTypedData: (m) => { seen.signatures += 1; return account.signTypedData(m); } };
  const client = new x402Client().register(BASE, new ExactEvmScheme(signer));
  const http = vet402BeforeSign(client, new x402HTTPClient(client), options);
  seen.pay = async (paymentRequired) => {
    await http.handlePaymentRequired(paymentRequired, calledUrl);
    return client.createPaymentPayload(paymentRequired).then(() => "signed", (e) => e.message);
  };
  return seen;
}

test("every cell of the README table, with the three hooks", async () => {
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  const lines = readme.slice(readme.indexOf("| What vet402 answers |")).split("\n\n")[0].split("\n").slice(2).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
  assert.deepEqual(lines.map((l) => l[0]), Object.keys(ANSWERS));
  for (const [name, ...cells] of lines) {
    for (const [i, cell] of cells.entries()) {
      const ledger = watched();
      const make = () => ({ fetch: api(ANSWERS[name]), ...(i % 2 ? REFUSE : {}), ...(i > 1 ? { unboughtSellers: { ...CAP, ledger } } : {}) });
      const say = `${name} / column ${i + 1}`;
      const signs = cell !== "stop";
      assert.equal((await ask(vet402BeforePaymentHook(make()))) === undefined, signs, `${say} hook`);
      assert.equal(await vet402OnPaymentRequested(make())({ paymentRequired: need() }), signs, `${say} requested`);
      const w = wallet(make());
      assert.equal((await w.pay(need())) === "signed", signs, `${say} before sign`);
      assert.equal(w.signatures, signs ? 1 : 0, say);
      assert.deepEqual(ledger.taken, cell === "count" ? [1000n, 1000n, 1000n] : [], `${say} counted`);
    }
  }
});

test("a payment that does not count answers word for word as without the setting", async () => {
  const mismatch = listed("ALLOW", ["l0_pass", "l1_delivered"], false, ["payee_mismatch"]);
  const many = need(offer(), offer({ network: POLYGON }));
  for (const answer of [ANSWERS["ALLOW, terms match"], ANSWERS["WARN, terms match"], ANSWERS.BLOCK, mismatch]) {
    for (const required of [need(), many]) {
      const ledger = watched();
      const cap = { unboughtSellers: { ...CAP, ledger } };
      assert.deepEqual(await ask(hookOf(answer, cap), required), await ask(hookOf(answer), required));
      const asked = (o) => vet402OnPaymentRequested({ fetch: api(answer), ...o })({ paymentRequired: required });
      assert.equal(await asked(cap), await asked({}));
      assert.deepEqual(ledger.taken, []);
    }
  }
});

test("a WARN with any other reason stops as before", async () => {
  const broken = {
    "a problem": listed("WARN", [...NOT_BOUGHT, "offer_drifting"], false, ["price_unverified"]),
    "a word this version does not know": listed("WARN", [...NOT_BOUGHT, "some_new_code"], false, ["price_unverified"]),
    "no word about a purchase": listed("WARN", ["l0_pass"], false, ["price_unverified"]),
    "a second reason on the option": listed("WARN", NOT_BOUGHT, false, ["price_unverified", "payee_mismatch"]),
    "another recipient": listed("WARN", NOT_BOUGHT, false, ["payee_mismatch"]),
    "no reason on the option": listed("WARN", NOT_BOUGHT, false, []),
    "vet402 stopped buying": listed("WARN", NOT_BOUGHT, false, ["price_unverified"], { spending_halted: true }),
  };
  for (const [name, answer] of Object.entries(broken)) {
    const ledger = watched();
    const got = await ask(hookOf(answer, { unboughtSellers: { ...CAP, ledger } }));
    assert.equal(got?.abort, true, name);
    assert.deepEqual(got, await ask(hookOf(answer)), name);
    assert.deepEqual(ledger.taken, [], name);
  }
});

test("an answer that says listed and not listed at once is not a shop vet402 has not bought from", async () => {
  const both = listed("WARN", NOT_BOUGHT, false, ["price_unverified"], { not_in_catalog: true });
  const ledger = watched();
  assert.equal((await ask(hookOf(both, { ...REFUSE, unboughtSellers: { ...CAP, ledger } })))?.abort, true);
  assert.deepEqual(ledger.taken, []);
});

test("the payment has to fit the limit, for a listed and for an unlisted seller", async () => {
  const cases = [
    [offer({ amount: "5000" }), undefined],
    [offer({ amount: "5001" }), "unbought_max_per_payment"],
    [offer({ network: "base" }), undefined],
    [offer({ asset: USDC.toLowerCase() }), undefined],
    [offer({ asset: PAY_TO }), "unbought_network_or_asset"],
    [offer({ scheme: "upto" }), "unbought_scheme"],
    [offer({ amount: undefined, maxAmountRequired: "700" }), undefined],
    [offer({ amount: "700", maxAmountRequired: "9000" }), "unbought_payment_unreadable"],
    [offer({ amount: "1.5" }), "unbought_payment_unreadable"],
    [offer({ amount: "-5" }), "unbought_payment_unreadable"],
  ];
  for (const [o, code] of cases) {
    const got = await ask(hookOf(unlisted, { unboughtSellers: CAP }), need(o));
    assert.equal(codeOf(got), code, JSON.stringify(o));
  }
  assert.equal(codeOf(await ask(hookOf(unbought, { unboughtSellers: CAP }), need(offer({ amount: "5001" })))), "unbought_max_per_payment");
  assert.equal(codeOf(await ask(hookOf(unlisted, { unboughtSellers: CAP }), need(offer({ network: POLYGON })))), "unbought_network_or_asset");
});

test("a chain vet402 does not read and a URL it cannot look up count too", async () => {
  const unread = () => Response.json({ error: "invalid_network" }, { status: 400 });
  const far = need(offer({ network: "eip155:999999" }));
  assert.equal(await ask(hookOf(unread), far), undefined);
  assert.equal(codeOf(await ask(hookOf(unread, { unboughtSellers: CAP }), far)), "unbought_network_or_asset");
  const ledger = watched();
  const local = { ...need(), resource: { url: "http://localhost:9/x" } };
  assert.equal(await ask(hookOf(unlisted, { unboughtSellers: { ...CAP, ledger } }), local), undefined);
  assert.deepEqual(ledger.taken, [1000n]);
  const w = wallet({ fetch: api(unlisted), unboughtSellers: { ...CAP, maxTotal: "5000", ledger } }, "http://localhost:9/x");
  assert.equal(await w.pay(need(offer({ amount: "4000" }))), "signed");
  assert.match(await w.pay(need(offer({ amount: "1" }))), /unbought_max_total/);
  assert.equal(w.signatures, 1);
});

test("the total: exactly at it, one unit over it, and fifty calls at once", async () => {
  const hook = hookOf(unbought, { unboughtSellers: { ...CAP, maxPerPayment: "6000" } });
  assert.equal(await ask(hook, need(offer({ amount: "6000" }))), undefined);
  assert.equal(await ask(hook, need(offer({ amount: "6000" }))), undefined);
  assert.equal(codeOf(await ask(hook, need(offer({ amount: "1" })))), "unbought_max_total");
  const many = hookOf(unbought, { unboughtSellers: { ...CAP, maxTotal: "12999" } });
  const got = await Promise.all(Array.from({ length: 50 }, () => ask(many)));
  assert.equal(got.filter((d) => d === undefined).length, 12);
});

test("one 402 object that is paid twice counts twice", async () => {
  const w = wallet({ fetch: api(unbought), unboughtSellers: { ...CAP, maxPerPayment: "1999", maxTotal: "1999" } });
  const same = need();
  assert.equal(await w.pay(same), "signed");
  assert.match(await w.pay(same), /unbought_max_total/);
  assert.equal(w.signatures, 1);
});

test("a stop or a matching record of the URL named in the 402 reserves nothing, and any other pass reserves once", async () => {
  const other = "https://other.seller.example/v1";
  for (const [answer, taken, signs] of [[ANSWERS.BLOCK, [], false], [ANSWERS["ALLOW, terms match"], [], true], [unbought, [1000n], true], [unlisted, [1000n], true]]) {
    const ledger = watched();
    const w = wallet({ fetch: api((a, url) => (url === URL_ ? unlisted : answer)(a, url)), unboughtSellers: { ...CAP, ledger } });
    assert.equal((await w.pay({ ...need(), resource: { url: other } })) === "signed", signs);
    assert.deepEqual(ledger.taken, taken);
  }
});

test("a 402 with several options: the chosen one counts, and nothing counts before one is chosen", async () => {
  const two = need(offer(), offer({ network: POLYGON }));
  const ledger = watched();
  const o = { fetch: api(unbought), unboughtSellers: { ...CAP, ledger } };
  assert.equal(await ask(vet402BeforePaymentHook(o), two), undefined);
  assert.deepEqual(ledger.taken, [1000n]);
  assert.equal(await vet402OnPaymentRequested(o)({ paymentRequired: two }), false);
  assert.equal(codeOf(await vet402BeforePaymentHook({ ...o, fetch: api(unlisted) })({ paymentRequired: two })), "unbought_option_not_known");
  assert.deepEqual(ledger.taken, [1000n]);
});

test("onAllowed hears the payment before the signature, and can stop it", async () => {
  const heard = [];
  assert.equal(await ask(hookOf(unbought, { unboughtSellers: { ...CAP, onAllowed: (p) => heard.push(p) } })), undefined);
  assert.deepEqual(heard, [{ network: BASE, asset: USDC, amount: "1000", payTo: PAY_TO }]);
  for (const onAllowed of [() => { throw new Error("no"); }, async () => { throw new Error("no"); }]) {
    const ledger = watched();
    const w = wallet({ fetch: api(unbought), unboughtSellers: { ...CAP, ledger, onAllowed } });
    assert.match(await w.pay(need()), /unbought_on_allowed_failed/);
    assert.deepEqual(ledger.taken, [1000n], "what was reserved is not given back");
    assert.equal(w.signatures, 0);
  }
});

test("a ledger that throws or answers anything but true stops the payment", async () => {
  for (const reserve of [async () => { throw new Error("disk"); }, async () => undefined, async () => 1, async () => "yes"]) {
    assert.equal((await ask(hookOf(unbought, { unboughtSellers: { ...CAP, ledger: { reserve } } })))?.abort, true);
  }
});

test("a setting that is missing or unreadable throws when the hook is made", () => {
  const bad = [null, "on", {}, { ...CAP, network: undefined }, { ...CAP, asset: " " }, { ...CAP, maxPerPayment: undefined }, { ...CAP, maxTotal: undefined }, { ...CAP, ledger: {} }, ...[null, "log", 1, {}].map((onAllowed) => ({ ...CAP, onAllowed })), { ...CAP, maxPerPayment: "12001" },
    ...["0", "00", "-1", "1.5", "1e3", "", " 5", 5, 5n].map((maxPerPayment) => ({ ...CAP, maxPerPayment }))];
  for (const unboughtSellers of bad) {
    assert.throws(() => vet402BeforePaymentHook({ unboughtSellers }), TypeError);
    assert.throws(() => vet402OnPaymentRequested({ unboughtSellers }), TypeError);
    assert.throws(() => wallet({ unboughtSellers }), TypeError);
  }
  vet402BeforePaymentHook({ unboughtSellers: undefined });
});

test("the file keeps the total for the next process, and two processes share it", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "unbought-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "deep", "unbought.json");
  const worker = fileURLToPath(new URL("./unbought-ledger-worker.mjs", import.meta.url));
  const run = () => promisify(execFile)(process.execPath, [worker, file, "25", "1000", "30500"]).then((r) => Number(r.stdout));
  const [a, b] = await Promise.all([run(), run()]);
  assert.equal(a + b, 30);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { version: 1, held: "30000" });
  assert.deepEqual(await readdir(join(dir, "deep")), ["unbought.json"]);
  const hook = hookOf(unbought, { unboughtSellers: { ...CAP, maxTotal: "31000", ledger: createFileUnboughtLedger(file) } });
  assert.equal(await ask(hook), undefined);
  assert.equal(codeOf(await ask(hook)), "unbought_max_total");
  await rm(file);
  assert.equal(codeOf(await ask(hook)), "unbought_ledger_failed", "a file that is gone does not start the limit again in this process");
});

test("a file that cannot be read stops the payment and stays as it is", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "unbought-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "unbought.json");
  for (const text of ["", "{", "null", "{}", '{"version":2,"held":"0"}', '{"version":1,"held":0}', '{"version":1,"held":"-5"}']) {
    await writeFile(file, text);
    const got = await ask(hookOf(unbought, { unboughtSellers: { ...CAP, ledger: createFileUnboughtLedger(file) } }));
    assert.equal(codeOf(got), "unbought_ledger_failed", text);
    assert.equal(await readFile(file, "utf8"), text);
  }
  assert.throws(() => createFileUnboughtLedger(""), TypeError);
});
