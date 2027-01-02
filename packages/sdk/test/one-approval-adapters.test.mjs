import "./_fresh-guard.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, encodeFunctionData, http, parseAbi, toHex, verifyTypedData } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { CHAIN_PROFILES } from "../dist/chain-profile.js";
import { chainOf } from "../dist/one-approval/chain-viem.js";
import { PERMIT2_ADDRESS } from "../dist/one-approval/constants.js";
import { permitTypedData } from "../dist/one-approval/permit-typed-data.js";
import { runOneStep } from "../dist/one-approval/run.js";
import { sellerOf } from "../dist/one-approval/seller-x402.js";
import { fileStore } from "../dist/one-approval/store-file.js";
import { termsId, validateTerms } from "../dist/one-approval/terms.js";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = mkdtempSync(join(tmpdir(), "oa-adapters-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let folders = 0;
const folder = () => join(ROOT, `f${++folders}`);

// Two public test keys of anvil. They hold nothing anywhere.
const OWNER_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const SPENDER_PK = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const owner = privateKeyToAccount(OWNER_PK);
const spender = privateKeyToAccount(SPENDER_PK);
const PROFILE = CHAIN_PROFILES["base-sepolia"];
const USDC = PROFILE.asset;
const SHOP = "0x000000000000000000000000000000000000beef";
const TX = `0x${"ab".repeat(32)}`;
const PRICE = 25_000n;
const termsAt = (nowMs, o = {}) => {
  const r = validateTerms({ owner: owner.address, spender: spender.address, chain_id: PROFILE.chainId, token: USDC, total_units: "500000", expires_at_ms: nowMs + 86_400_000, purpose: "adapters", ...o }, nowMs);
  assert.equal(r.ok, true);
  return r.terms;
};
const job = (id = "job", o = {}) => ({ id, units: PRICE, pay_to: SHOP, url: "https://shop.example/buy", ...o });
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64");

// ---------------------------------------------------------------- store

const row = (id, rev, o = {}) => ({ v: 1, rev, terms_id: "t", job: job(id), pull: { phase: "sent", tx: null, units: null }, pay: { phase: "none", ref: null }, returned: { phase: "none", tx: null }, ...o });
const fileOf = (dir, id, rev) => join(dir, `${createHash("sha256").update(id).digest("hex")}.${rev}.json`);

test("store: a row comes back as it was written, and only the next revision is accepted", async () => {
  const dir = folder();
  const s = fileStore({ folder: dir, termsId: "t" });
  assert.equal(await s.read("a"), null);
  assert.deepEqual(await s.others("a"), { spentUnits: 0n, inFlight: false });
  const full = row("a", 2, { pull: { phase: "confirmed", tx: TX, units: 10n ** 30n }, pay: { phase: "settled", ref: "r" }, returned: { phase: "none", tx: null } });
  assert.equal(await s.compareAndSwap(null, row("a", 1)), true);
  assert.equal(await s.compareAndSwap(null, row("a", 1)), false);
  assert.equal(await s.compareAndSwap(1, full), true);
  assert.equal(await s.compareAndSwap(1, full), false);
  assert.equal(await s.compareAndSwap(7, row("a", 8)), false);
  await assert.rejects(s.compareAndSwap(2, row("a", 9)), /store_row_invalid/);
  assert.deepEqual(await s.read("a"), full);
  assert.deepEqual(await fileStore({ folder: dir, termsId: "t" }).read("a"), full);
  assert.equal(lstatSync(fileOf(dir, "a", 1)).mode & 0o777, 0o600);
  assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  assert.equal(readdirSync(dir).length, 2);
});

test("store: what it cannot read is an error, and never an empty store", async () => {
  assert.throws(() => fileStore({ folder: "relative", termsId: "t" }), /folder_not_absolute/);
  assert.throws(() => fileStore({ folder: folder(), termsId: "" }), /store_row_invalid/);
  const good = JSON.parse(JSON.stringify(row("a", 1), (_k, v) => (typeof v === "bigint" ? String(v) : v)));
  const broken = {
    field: { ...good, extra: 1 }, missing: { ...good, pay: undefined }, terms: { ...good, terms_id: "u" }, version: { ...good, v: 2 }, rev: { ...good, rev: 2 },
    id: { ...good, job: { ...good.job, id: "b" } }, units: { ...good, job: { ...good.job, units: "1.5" } }, number: { ...good, job: { ...good.job, units: 1 } },
    payee: { ...good, job: { ...good.job, pay_to: "0x1" } }, url: { ...good, job: { ...good.job, url: "" } }, phase: { ...good, pull: { ...good.pull, phase: "maybe" } }, tx: { ...good, pull: { ...good.pull, tx: "0x1" } },
    pulled: { ...good, pull: { ...good.pull, units: "-1" } }, pay: { ...good, pay: { phase: "maybe", ref: null } }, ref: { ...good, pay: { phase: "none", ref: 5 } },
    back: { ...good, returned: { phase: "maybe", tx: null } }, backTx: { ...good, returned: { phase: "none", tx: "x" } },
  };
  const check = async (name, put) => {
    const dir = folder();
    mkdirSync(dir);
    put(fileOf(dir, "a", 1), dir);
    const s = fileStore({ folder: dir, termsId: "t" });
    await assert.rejects(s.read("a"), undefined, `${name} read`);
    await assert.rejects(s.others("z"), undefined, `${name} others`);
  };
  for (const [name, v] of Object.entries(broken)) await check(name, (f) => writeFileSync(f, JSON.stringify(v)));
  await check("cut", (f) => { writeFileSync(f, JSON.stringify(good)); truncateSync(f, 40); });
  await check("symlink", (f, dir) => { writeFileSync(`${dir}-real`, JSON.stringify(good)); symlinkSync(`${dir}-real`, f); });
  await check("folder", (f) => mkdirSync(f));
  await assert.rejects(fileStore({ folder: join(fileURLToPath(import.meta.url), "x"), termsId: "t" }).read("a"), { code: "ENOTDIR" });
  await check("gap", (f, dir) => writeFileSync(fileOf(dir, "a", 2), JSON.stringify({ ...good, rev: 2 })));
  await check("other file", (_f, dir) => writeFileSync(join(dir, "notes.txt"), ""));
  // The unchanged row is readable, so each case above failed for its own reason.
  const dir = folder();
  mkdirSync(dir);
  writeFileSync(fileOf(dir, "a", 1), JSON.stringify(good));
  assert.deepEqual(await fileStore({ folder: dir, termsId: "t" }).read("a"), row("a", 1));
  unlinkSync(fileOf(dir, "a", 1));
  const s = fileStore({ folder: dir, termsId: "t" });
  await assert.rejects(s.compareAndSwap(null, row("a", 1, { extra: 1 })), /store_row_invalid/);
  assert.deepEqual(readdirSync(dir), []);
});

test("store: what the other jobs pulled, and whether one is still open", async () => {
  const conf = { phase: "confirmed", tx: TX, units: 100n };
  const none = { phase: "none", tx: null };
  const cases = [
    [{ pull: { phase: "none", tx: null, units: null } }, 0n, false],
    [{ pull: { phase: "failed", tx: TX, units: null } }, 0n, false],
    [{ pull: { phase: "sent", tx: null, units: null } }, "unknown", true],
    [{ pull: { phase: "unknown", tx: null, units: null } }, "unknown", true],
    [{ pull: conf }, 100n, true],
    [{ pull: conf, pay: { phase: "sent", ref: null } }, 100n, true],
    [{ pull: conf, pay: { phase: "unknown", ref: null } }, 100n, false],
    [{ pull: conf, pay: { phase: "settled", ref: "r" } }, 100n, false],
    [{ pull: conf, pay: { phase: "rejected_before_send", ref: null }, returned: none }, 100n, true],
    [{ pull: conf, pay: { phase: "rejected_before_send", ref: null }, returned: { phase: "sent", tx: TX } }, 100n, true],
    [{ pull: conf, pay: { phase: "rejected_before_send", ref: null }, returned: { phase: "confirmed", tx: TX } }, 0n, false],
  ];
  for (const [o, spentUnits, inFlight] of cases) {
    const s = fileStore({ folder: folder(), termsId: "t" });
    await s.compareAndSwap(null, row("a", 1, o));
    assert.deepEqual(await s.others("z"), { spentUnits, inFlight }, JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)));
    assert.deepEqual(await s.others("a"), { spentUnits: 0n, inFlight: false });
    await s.compareAndSwap(null, row("b", 1, { pull: conf, pay: { phase: "settled", ref: "r" } }));
    assert.equal((await s.others("z")).spentUnits, spentUnits === "unknown" ? "unknown" : spentUnits + 100n);
  }
});

const child = (code, ...args) => new Promise((done) => {
  const p = spawn(process.execPath, ["--input-type=module", "-e", code, ...args], { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.on("close", (exit, signal) => done({ out, exit, signal }));
});

test("store: of eight processes that write the same revision, one wins, fifty times", async () => {
  const dir = folder();
  const code = `
    const { fileStore } = await import(${JSON.stringify(new URL("../dist/one-approval/store-file.js", import.meta.url).href)});
    const [dir, startAt] = process.argv.slice(1);
    const s = fileStore({ folder: dir, termsId: "t" });
    const won = [];
    while (Date.now() < Number(startAt));
    for (let rev = 1; rev <= 50; rev += 1) {
      const next = { v: 1, rev, terms_id: "t", job: { id: "a", units: 1n, pay_to: "${SHOP}", url: "u" }, pull: { phase: "sent", tx: null, units: null }, pay: { phase: "none", ref: String(process.pid) }, returned: { phase: "none", tx: null } };
      if (await s.compareAndSwap(rev === 1 ? null : rev - 1, next)) won.push(rev);
      while (((await s.read("a"))?.rev ?? 0) < rev);
    }
    console.log(JSON.stringify(won));`;
  const startAt = String(Date.now() + 1500);
  const all = (await Promise.all(Array.from({ length: 8 }, () => child(code, dir, startAt)))).flatMap((r) => JSON.parse(r.out));
  assert.deepEqual(all.sort((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i + 1));
  assert.equal(readdirSync(dir).length, 50);
});

// --------------------------------------------------------------- seller

const offer = (o = {}) => ({ scheme: "exact", network: PROFILE.network, asset: USDC, amount: String(PRICE), payTo: SHOP, maxTimeoutSeconds: 120, extra: { name: "USDC", version: "2" }, ...o });
const challenge = (accepts, version = 2) => new Response("{}", { status: 402, headers: { "payment-required": b64({ x402Version: version, accepts }) } });
const settled = (o = {}, status = 200) => new Response("the answer", { status, headers: { "payment-response": b64({ success: true, transaction: TX, network: PROFILE.network, payer: spender.address, ...o }) } });

/** Runs one payment against a shop that answers from a list, and counts the signatures. */
async function pay(answers, { terms = termsAt(Date.now()), j = job(), request = { method: "GET" }, account = spender, onAnswer } = {}) {
  const calls = [];
  let signs = 0;
  const seller = sellerOf({
    account: { address: account.address, signTypedData: (td) => { signs += 1; return account.signTypedData(td); } },
    fetch: async (url, init) => {
      calls.push({ url, init });
      const a = answers[calls.length - 1];
      if (a instanceof Error || a === undefined) throw a ?? new Error("no more answers");
      return a;
    },
    terms,
    request,
    onAnswer,
  });
  return { got: await seller.pay(j), calls, signs };
}

test("seller: pays the exact offer once, for the exact amount and payee, and hands over the answer", async () => {
  let bought;
  const before = Math.floor(Date.now() / 1000);
  const r = await pay([challenge([offer({ amount: "1" }), offer()]), settled()], { request: { method: "POST", body: '{"q":1}' }, onAnswer: async (j, res) => { bought = [j.id, await res.text()]; throw new Error("disk full"); } });
  assert.deepEqual(r.got, { state: "settled", ref: TX });
  assert.deepEqual(bought, ["job", "the answer"]);
  assert.equal(r.signs, 1);
  assert.equal(r.calls.length, 2);
  for (const c of r.calls) {
    assert.equal(c.url, job().url);
    assert.equal(c.init.redirect, "error");
    assert.equal(c.init.method, "POST");
    assert.equal(c.init.body, '{"q":1}');
  }
  assert.equal(r.calls[0].init.headers["PAYMENT-SIGNATURE"], undefined);
  const { payload, accepted } = JSON.parse(Buffer.from(r.calls[1].init.headers["PAYMENT-SIGNATURE"], "base64").toString());
  assert.equal(accepted.amount, String(PRICE));
  const a = payload.authorization;
  assert.deepEqual([a.from, a.to.toLowerCase(), a.value, a.validAfter], [spender.address, SHOP, String(PRICE), "0"]);
  assert.ok(Number(a.validBefore) >= before + 60 && Number(a.validBefore) <= before + 65, a.validBefore);
  const types = { TransferWithAuthorization: [["from", "address"], ["to", "address"], ["value", "uint256"], ["validAfter", "uint256"], ["validBefore", "uint256"], ["nonce", "bytes32"]].map(([name, type]) => ({ name, type })) };
  assert.ok(await verifyTypedData({ address: spender.address, domain: { name: "USDC", version: "2", chainId: PROFILE.chainId, verifyingContract: USDC }, types, primaryType: "TransferWithAuthorization", message: a, signature: payload.signature }));
});

test("seller: an offer that differs in any way is not signed", async () => {
  const bad = {
    amount: [offer({ amount: String(PRICE + 1n) })], less: [offer({ amount: String(PRICE - 1n) })], number: [offer({ amount: Number(PRICE) })], payee: [offer({ payTo: owner.address })],
    network: [offer({ network: "eip155:8453" })], token: [offer({ asset: CHAIN_PROFILES.base.asset })], scheme: [offer({ scheme: "upto" })], none: [], nothing: [null, "x"],
    v1field: [offer({ amount: undefined, maxAmountRequired: String(PRICE) })],
  };
  for (const [name, accepts] of Object.entries(bad)) {
    const r = await pay([challenge(accepts), settled()]);
    assert.deepEqual([r.got.state, r.signs, r.calls.length], ["rejected_before_send", 0, 1], name);
  }
  const probes = { version: challenge([offer()], 3), status: new Response("{}", { status: 200, headers: { "payment-required": b64({ x402Version: 2, accepts: [offer()] }) } }), garbage: new Response("{}", { status: 402, headers: { "payment-required": "%%%" } }), down: new Error("ECONNREFUSED") };
  for (const [name, answer] of Object.entries(probes)) {
    const r = await pay([answer, settled()]);
    assert.deepEqual([r.got.state, r.signs], ["rejected_before_send", 0], name);
  }
  const r1 = await pay([challenge([offer({ amount: undefined, maxAmountRequired: String(PRICE), network: "base-sepolia" })], 1), settled()]);
  assert.deepEqual([r1.got.state, r1.signs], ["settled", 1]);
});

test("seller: a URL that is not public https gets no request at all", async () => {
  for (const url of ["http://shop.example/buy", "https://10.0.0.1/buy", "ftp://shop.example", "shop"]) {
    const r = await pay([challenge([offer()]), settled()], { j: job("job", { url }) });
    assert.deepEqual([r.got.state, r.calls.length], ["rejected_before_send", 0], url);
  }
});

test("seller: the signature ends with the terms, and is not made in their last seconds", async () => {
  const now = Date.now();
  const end = Math.floor((now + 30_000) / 1000);
  const r = await pay([challenge([offer()]), settled()], { terms: termsAt(now, { expires_at_ms: now + 30_000 }) });
  assert.equal(JSON.parse(Buffer.from(r.calls[1].init.headers["PAYMENT-SIGNATURE"], "base64").toString()).payload.authorization.validBefore, String(end));
  const late = await pay([challenge([offer()]), settled()], { terms: termsAt(now, { expires_at_ms: now + 9_000 }) });
  assert.deepEqual([late.got.state, late.signs], ["rejected_before_send", 0]);
});

test("seller: what changes while the shop answers does not reach the signature", async () => {
  const now = Date.now();
  const terms = { ...termsAt(now, { expires_at_ms: now + 30_000 }) };
  const asked = job();
  const calls = [];
  const seller = sellerOf({
    account: spender,
    terms,
    request: { method: "GET" },
    fetch: async (url, init) => {
      Object.assign(terms, { expires_at_ms: now + 86_400_000, expiresAtMs: now + 86_400_000 });
      Object.assign(asked, { units: 1n, pay_to: owner.address, url: "https://other.example/" });
      calls.push({ url, init });
      return calls.length === 1 ? challenge([offer({ amount: "1", payTo: owner.address }), offer()]) : settled();
    },
  });
  assert.deepEqual(await seller.pay(asked), { state: "settled", ref: TX });
  const a = JSON.parse(Buffer.from(calls[1].init.headers["PAYMENT-SIGNATURE"], "base64").toString()).payload.authorization;
  assert.deepEqual([a.validBefore, a.to.toLowerCase(), a.value, calls[1].url], [String(Math.floor((now + 30_000) / 1000)), SHOP, String(PRICE), job().url]);
});

test("seller: the end of the approval is read from the field its name is made of", async () => {
  const now = Date.now();
  const longer = { ...termsAt(now, { expires_at_ms: now + 9_000 }), expiresAtMs: now + 86_400_000 };
  assert.deepEqual((await pay([challenge([offer()]), settled()], { terms: longer })).got, { state: "rejected_before_send" });
});

test("seller: after the signature, everything but a settled answer is unknown", async () => {
  const answers = {
    500: settled({}, 500), 402: challenge([offer()]), 202: settled({}, 202), quiet: new Response("{}", { status: 200 }), failed: settled({ success: false }), noTx: settled({ transaction: "" }),
    oddTx: settled({ transaction: "0x12" }), network: settled({ network: "eip155:8453" }), noNetwork: settled({ network: undefined }), nullNetwork: settled({ network: null }), cut: new Error("socket hang up"),
  };
  for (const [name, answer] of Object.entries(answers)) {
    const r = await pay([challenge([offer()]), answer]);
    assert.deepEqual([r.got, r.signs, r.calls.length], [{ state: "unknown" }, 1, 2], name);
  }
});

test("seller: another wallet, another token or another chain is refused when it is made", () => {
  const terms = termsAt(Date.now());
  const make = (o) => () => sellerOf({ account: spender, fetch, terms, request: { method: "GET" }, ...o });
  assert.doesNotThrow(make({}));
  assert.throws(make({ account: owner }), /account_is_not_the_spender/);
  assert.throws(make({ terms: { ...terms, token: CHAIN_PROFILES.base.asset } }), /unsupported_token/);
  assert.throws(make({ terms: { ...terms, chain_id: 1 } }), /unsupported_token/);
  assert.throws(make({ request: { method: "GET", body: "x" } }), /invalid_body/);
});

// ------------------------------------------------ chain, on a local anvil

const ANVIL = process.env.ANVIL_BIN ?? "anvil";
const found = spawnSync(ANVIL, ["--version"], { encoding: "utf8" });
const SKIP = found.error || found.status !== 0 ? `anvil unavailable (${ANVIL})` : false;
const ERC20 = parseAbi(["function mint(address to, uint256 amount)", "function approve(address spender, uint256 amount) returns (bool)", "function balanceOf(address) view returns (uint256)", "function transfer(address to, uint256 amount) returns (bool)"]);
const PERMIT2 = parseAbi([
  "struct PermitDetails { address token; uint160 amount; uint48 expiration; uint48 nonce; }",
  "struct PermitSingle { PermitDetails details; address spender; uint256 sigDeadline; }",
  "function permit(address owner, PermitSingle permitSingle, bytes signature)",
]);

async function withAnvil(fn) {
  const port = await new Promise((done) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const { port: p } = s.address(); s.close(() => done(p)); }); });
  const rpc = `http://127.0.0.1:${port}`;
  const anvil = spawn(ANVIL, ["--port", String(port), "--chain-id", String(PROFILE.chainId), "--silent"], { stdio: "ignore" });
  try {
    const transport = http(rpc);
    const client = createPublicClient({ chain: baseSepolia, transport, pollingInterval: 50, cacheTime: 0 });
    for (let i = 0; ; i += 1) {
      try { await client.getChainId(); break; } catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 100)); }
    }
    const code = (f) => `0x${readFileSync(join(here, f), "utf8").trim().replace(/^0x/, "")}`;
    await client.request({ method: "anvil_setCode", params: [PERMIT2_ADDRESS, code("one-approval-permit2-bytecode.hex")] });
    await client.request({ method: "anvil_setCode", params: [USDC, code("mock-erc20-bytecode.hex")] });
    for (const a of [owner, spender]) await client.request({ method: "anvil_setBalance", params: [a.address, toHex(10n ** 19n)] });
    const ownerWallet = createWalletClient({ account: owner, chain: baseSepolia, transport });
    const wallet = createWalletClient({ account: spender, chain: baseSepolia, transport });
    const write = async (w, address, abi, functionName, args) => {
      const hash = await w.writeContract({ address, abi, functionName, args, gas: 500_000n });
      assert.equal((await client.waitForTransactionReceipt({ hash })).status, "success", functionName);
      return hash;
    };
    const nowMs = Number((await client.getBlock()).timestamp) * 1000;
    const terms = termsAt(nowMs);
    await write(ownerWallet, USDC, ERC20, "mint", [owner.address, 500_000n]);
    await write(ownerWallet, USDC, ERC20, "approve", [PERMIT2_ADDRESS, 500_000n]);
    const typed = permitTypedData({ terms, nonce: 0, currentNonce: 0, highestSignedNonce: -1, onchainAmount: 0n, onchainExpirationSec: 0, spentUnits: 0n, nowMs, sigDeadlineMs: nowMs + 600_000 });
    await write(wallet, PERMIT2_ADDRESS, PERMIT2, "permit", [owner.address, typed.message, await owner.signTypedData({ ...typed, primaryType: "PermitSingle" })]);
    const balances = () => Promise.all([owner.address, spender.address, SHOP].map((a) => client.readContract({ address: USDC, abi: ERC20, functionName: "balanceOf", args: [a] })));
    /** A shop that checks nothing and moves the money with a plain transfer. The mock token has no EIP-3009. */
    const shop = (mode = "ok") => {
      const log = { paid: 0 };
      log.fetch = async (_url, init) => {
        if (!init.headers?.["PAYMENT-SIGNATURE"]) return mode === "closed" ? new Response("", { status: 403 }) : challenge([offer()]);
        if (mode === "breaks") return new Response("", { status: 500 });
        log.paid += 1;
        return settled({ transaction: await write(wallet, USDC, ERC20, "transfer", [SHOP, PRICE]) });
      };
      return log;
    };
    await fn({ rpc, client, wallet, ownerWallet, write, terms, balances, shop, chain: chainOf({ publicClient: client, walletClient: wallet, terms, confirmations: 1n }) });
  } finally {
    anvil.kill("SIGKILL");
  }
}

/** Repeats one step until nothing is left to do. */
async function finish(input) {
  for (let i = 0; i < 100; i += 1) {
    const r = await runOneStep(input, { nowMs: Date.now() });
    if (!r.ok && r.reason !== "store_changed") return r;
    const waits = !r.ok || ["sent_pull", "sent_return"].includes(r.did) || ["pull", "pay", "return_to_owner"].includes(r.next.step) || r.record?.pull.phase === "sent" && r.record.pull.tx || r.record?.returned.phase === "sent" && r.record.returned.tx;
    if (!waits) return r;
    await new Promise((d) => setTimeout(d, 20));
  }
  throw new Error("did not finish");
}

test("chain: one approval on a local chain", { skip: SKIP, timeout: 300_000 }, async (t) => {
  await withAnvil(async (c) => {
    const sellerFor = (shop) => sellerOf({ account: spender, fetch: shop.fetch, terms: c.terms, request: { method: "GET" } });

    await t.test("pull, pay, done: every balance is exact", async () => {
      const shop = c.shop();
      const r = await finish({ store: fileStore({ folder: folder(), termsId: termsId(c.terms) }), chain: c.chain, seller: sellerFor(shop), terms: c.terms, job: job("a") });
      assert.equal(r.next?.step, "done", r.reason);
      assert.equal(shop.paid, 1);
      assert.deepEqual(await c.balances(), [475_000n, 0n, 25_000n]);
    });

    await t.test("a shop that refuses before the signature: the owner gets the exact amount back", async () => {
      const r = await finish({ store: fileStore({ folder: folder(), termsId: termsId(c.terms) }), chain: c.chain, seller: sellerFor(c.shop("closed")), terms: c.terms, job: job("b") });
      assert.equal(r.next?.step, "done", r.reason);
      assert.equal(r.record.returned.phase, "confirmed");
      assert.deepEqual(await c.balances(), [475_000n, 0n, 25_000n]);
    });

    await t.test("eight processes' worth of steps on one job: one pull, one payment", async () => {
      const shop = c.shop();
      const dir = folder();
      const out = await Promise.all(Array.from({ length: 8 }, () => finish({ store: fileStore({ folder: dir, termsId: termsId(c.terms) }), chain: c.chain, seller: sellerFor(shop), terms: c.terms, job: job("c") })));
      assert.ok(out.some((r) => r.next?.step === "done"));
      assert.equal(shop.paid, 1);
      assert.deepEqual(await c.balances(), [450_000n, 0n, 50_000n]);
    });

    await t.test("a process killed right after it sent: the next one does not send again", async () => {
      const dir = folder();
      const url = (p) => JSON.stringify(new URL(p, import.meta.url).href);
      const died = await child(`
        const { createPublicClient, createWalletClient, http } = await import("viem");
        const { privateKeyToAccount } = await import("viem/accounts");
        const { baseSepolia: chain } = await import("viem/chains");
        const { chainOf } = await import(${url("../dist/one-approval/chain-viem.js")});
        const { fileStore } = await import(${url("../dist/one-approval/store-file.js")});
        const { runOneStep } = await import(${url("../dist/one-approval/run.js")});
        const { termsId } = await import(${url("../dist/one-approval/terms.js")});
        const { terms, job, dir } = JSON.parse(process.argv[1], (k, v) => (["units", "totalUnits"].includes(k) ? BigInt(v) : v));
        const transport = http(${JSON.stringify(c.rpc)});
        const real = chainOf({ publicClient: createPublicClient({ chain, transport }), walletClient: createWalletClient({ account: privateKeyToAccount("${SPENDER_PK}"), chain, transport }), terms, confirmations: 1n });
        await runOneStep({ store: fileStore({ folder: dir, termsId: termsId(terms) }), terms, job, seller: null, chain: { ...real, send: async (call) => { await real.send(call); process.kill(process.pid, "SIGKILL"); await new Promise(() => setInterval(() => {}, 1e6)); } } }, { nowMs: Date.now() });
      `, JSON.stringify({ terms: c.terms, job: job("d"), dir }, (_k, v) => (typeof v === "bigint" ? String(v) : v)));
      assert.equal(died.signal, "SIGKILL");
      const sentBefore = await c.client.getTransactionCount({ address: spender.address });
      const shop = c.shop();
      const r = await finish({ store: fileStore({ folder: dir, termsId: termsId(c.terms) }), chain: c.chain, seller: sellerFor(shop), terms: c.terms, job: job("d") });
      assert.equal(r.next?.step, "ask_human", r.reason);
      assert.equal(await c.client.getTransactionCount({ address: spender.address }), sentBefore);
      assert.equal(shop.paid, 0);
      assert.deepEqual(await c.balances(), [425_000n, 25_000n, 50_000n]);
    });

    await t.test("a shop that breaks after the signature: nothing more is sent", async () => {
      const r = await finish({ store: fileStore({ folder: folder(), termsId: termsId(c.terms) }), chain: c.chain, seller: sellerFor(c.shop("breaks")), terms: c.terms, job: job("e") });
      assert.equal(r.next?.step, "ask_human", r.reason);
      assert.equal(r.record.pay.phase, "unknown");
      assert.deepEqual(await c.balances(), [400_000n, 50_000n, 50_000n]);
    });

    await t.test("moved units count only the token's own transfers between the two", async () => {
      const fake = "0x00000000000000000000000000000000000000f1";
      await c.client.request({ method: "anvil_setCode", params: [fake, await c.client.getCode({ address: USDC })] });
      await c.write(c.wallet, fake, ERC20, "mint", [spender.address, 5n]);
      const fakeTx = await c.write(c.wallet, fake, ERC20, "transfer", [SHOP, 5n]);
      const realTx = await c.write(c.wallet, USDC, ERC20, "transfer", [SHOP, 7n]);
      const move = { token: USDC, from: spender.address, to: SHOP };
      assert.equal(await c.chain.movedUnits(realTx, move), 7n);
      assert.equal(await c.chain.movedUnits(fakeTx, move), 0n);
      assert.equal(await c.chain.movedUnits(realTx, { ...move, from: owner.address }), 0n);
      assert.equal(await c.chain.movedUnits(realTx, { ...move, to: owner.address }), 0n);
      assert.equal(await c.chain.movedUnits(TX, move), "unknown");
    });

    await t.test("receipts: not found, too fresh, success, reverted, and no answer", async () => {
      const ok = await c.write(c.wallet, USDC, ERC20, "transfer", [SHOP, 1n]);
      const at = (confirmations, publicClient = c.client) => chainOf({ publicClient, walletClient: c.wallet, terms: c.terms, confirmations });
      assert.equal(await at(1n).receiptOf(TX), "not_found");
      assert.equal(await at(1n).receiptOf(ok), "success");
      assert.equal(await at(3n).receiptOf(ok), "not_found");
      await c.client.request({ method: "anvil_mine", params: ["0x1"] });
      assert.equal(await at(3n).receiptOf(ok), "not_found");
      await c.client.request({ method: "anvil_mine", params: ["0x1"] });
      assert.equal(await at(3n).receiptOf(ok), "success");
      const bad = await c.wallet.sendTransaction({ to: USDC, data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [SHOP, 10n ** 18n] }), gas: 200_000n });
      await c.client.waitForTransactionReceipt({ hash: bad });
      assert.equal(await at(1n).receiptOf(bad), "reverted");
      const dead = createPublicClient({ chain: baseSepolia, transport: http("http://127.0.0.1:1", { retryCount: 0 }) });
      await assert.rejects(at(1n, dead).receiptOf(ok));
      assert.throws(() => at(0n), /confirmations_below_one/);
    });

    await t.test("send: another wallet, another chain and a call that would revert are never sent", async () => {
      const count = () => c.client.getTransactionCount({ address: spender.address, blockTag: "pending" });
      const before = await count();
      const call = (o = {}) => ({ from: spender.address, to: USDC, data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [SHOP, 1n] }), ...o });
      await assert.rejects(c.chain.send(call({ from: owner.address })), /send_from_mismatch/);
      const on = (o) => chainOf({ publicClient: c.client, walletClient: c.wallet, terms: c.terms, confirmations: 1n, ...o });
      await assert.rejects(on({ terms: { ...c.terms, chain_id: 8453 } }).send(call()), /chain_mismatch/);
      const elsewhere = { account: spender, getChainId: async () => 8453, sendTransaction: () => assert.fail("sent") };
      await assert.rejects(on({ walletClient: elsewhere }).send(call()), /chain_mismatch/);
      await assert.rejects(on({ publicClient: { ...c.client, getChainId: async () => 8453 } }).send(call()), /chain_mismatch/);
      await assert.rejects(c.chain.send(call({ data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [SHOP, 10n ** 18n] }) })));
      assert.equal(await count(), before);
      assert.match(await c.chain.send(call()), /^0x[0-9a-f]{64}$/);
      assert.equal(await count(), before + 1);
    });

    await t.test("allowances are all read at one block", async () => {
      const blocks = [];
      const spy = { ...c.client, readContract: (a) => { blocks.push(a.blockNumber); return c.client.readContract(a); } };
      const a = await chainOf({ publicClient: spy, walletClient: c.wallet, terms: c.terms, confirmations: 1n }).readAllowances();
      assert.equal(new Set(blocks).size, 1);
      assert.equal(typeof blocks[0], "bigint");
      assert.deepEqual([a.ownerBalance, a.erc20AllowanceToPermit2, a.permit2Amount, a.permit2ExpirationSec], [400_000n, 375_000n, 375_000n, BigInt(Math.floor(c.terms.expiresAtMs / 1000))]);
    });
  });
});
