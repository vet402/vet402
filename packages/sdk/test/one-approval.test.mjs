import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import { createPublicClient, createWalletClient, decodeFunctionData, encodeAbiParameters, http, keccak256, pad, parseAbi, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import {
  validateTerms,
} from "../dist/one-approval/terms.js";
import {
  permitTypedData,
  permitTypedDataHash,
} from "../dist/one-approval/permit-typed-data.js";
import { readPermission } from "../dist/one-approval/read-permission.js";
import { planPull } from "../dist/one-approval/plan-pull.js";
import { nextAfter, nextAfterTable } from "../dist/one-approval/next-after.js";
import { revokeCalls } from "../dist/one-approval/revoke-calls.js";
import { PERMIT2_ADDRESS, BASE_SEPOLIA_USDC, BASE_SEPOLIA_CHAIN_ID } from "../dist/one-approval/constants.js";

const here = dirname(fileURLToPath(import.meta.url));
const DIST = join(here, "../dist");
const PKG_JSON = join(here, "../package.json");
const SDK_INDEX = join(DIST, "index.js");

const OWNER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SPENDER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const NOW = Date.parse("2027-01-02T12:00:00.000Z");

function goodTerms(over = {}) {
  return {
    owner: OWNER,
    spender: SPENDER,
    chain_id: BASE_SEPOLIA_CHAIN_ID,
    token: BASE_SEPOLIA_USDC,
    total_units: "1000000",
    expires_at_ms: NOW + 24 * 60 * 60 * 1000,
    purpose: "test groceries",
    ...over,
  };
}

function validated(over = {}) {
  const r = validateTerms(goodTerms(over), NOW);
  assert.equal(r.ok, true);
  return r.terms;
}

// --- T1 ---
test("T1: valid Base Sepolia terms pass", () => {
  const r = validateTerms(goodTerms(), NOW);
  assert.equal(r.ok, true);
});

test("T1: unknown field fails", () => {
  const r = validateTerms({ ...goodTerms(), extra: 1 }, NOW);
  assert.equal(r.ok, false);
  assert.equal(r.code, "unknown_field");
});

test("T1: mainnet Base 8453 fails", () => {
  const r = validateTerms(goodTerms({ chain_id: 8453 }), NOW);
  assert.equal(r.ok, false);
  assert.equal(r.code, "unsupported_chain");
});

test("T1: mainnet Celo 42220 fails", () => {
  const r = validateTerms(goodTerms({ chain_id: 42220 }), NOW);
  assert.equal(r.ok, false);
  assert.equal(r.code, "unsupported_chain");
});

test("T1: mainnet Avalanche 43114 fails", () => {
  const r = validateTerms(goodTerms({ chain_id: 43114 }), NOW);
  assert.equal(r.ok, false);
  assert.equal(r.code, "unsupported_chain");
});

test("T1: zero total_units fails", () => {
  const r = validateTerms(goodTerms({ total_units: "0" }), NOW);
  assert.equal(r.ok, false);
  assert.equal(r.code, "total_units_zero");
});

test("T1: decimal total_units fails", () => {
  const r = validateTerms(goodTerms({ total_units: "1.5" }), NOW);
  assert.equal(r.ok, false);
  assert.equal(r.code, "total_units_decimal");
});

test("T1: over 5 USDC fails", () => {
  const r = validateTerms(goodTerms({ total_units: "5000001" }), NOW);
  assert.equal(r.ok, false);
  assert.equal(r.code, "total_units_over_cap");
});

test("T1: expired fails", () => {
  const r = validateTerms(goodTerms({ expires_at_ms: NOW - 1 }), NOW);
  assert.equal(r.ok, false);
  assert.equal(r.code, "expires_in_past");
});

test("T1: over 7 day window fails", () => {
  const r = validateTerms(goodTerms({ expires_at_ms: NOW + 7 * 24 * 60 * 60 * 1000 + 1 }), NOW);
  assert.equal(r.ok, false);
  assert.equal(r.code, "expires_over_max_window");
});

test("T1: owner equals spender fails", () => {
  const r = validateTerms(goodTerms({ spender: OWNER }), NOW);
  assert.equal(r.ok, false);
  assert.equal(r.code, "owner_equals_spender");
});

test("T1: empty purpose fails", () => {
  const r = validateTerms(goodTerms({ purpose: "" }), NOW);
  assert.equal(r.ok, false);
  assert.equal(r.code, "purpose_empty");
});

test("T1: uint160 overflow fails", () => {
  const overUint160 = ((1n << 160n) + 1n).toString();
  const r = validateTerms(goodTerms({ total_units: overUint160 }), NOW);
  assert.equal(r.ok, false);
  assert.equal(r.code, "total_units_uint160");
});

test("T1: a broken clock, a wrong checksum, the zero address, leading zeros and a long purpose fail", () => {
  for (const now of [NaN, Infinity, undefined]) assert.equal(validateTerms(goodTerms(), now).code, "invalid_now");
  assert.equal(validateTerms(goodTerms({ owner: "0xAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }), NOW).code, "invalid_owner");
  assert.equal(validateTerms(goodTerms({ spender: `0x${"0".repeat(40)}` }), NOW).code, "invalid_spender");
  assert.equal(validateTerms(goodTerms({ total_units: "0100" }), NOW).code, "invalid_total_units");
  assert.equal(validateTerms(goodTerms({ total_units: "9".repeat(100000) }), NOW).code, "invalid_total_units");
  assert.equal(validateTerms(goodTerms({ expires_at_ms: NOW + 1000.5 }), NOW).code, "invalid_expires_at");
  assert.equal(validateTerms(goodTerms({ purpose: "x".repeat(201) }), NOW).code, "purpose_too_long");
});

// --- T2 ---
const ANVIL = process.env.ANVIL_BIN ?? "anvil";
const anvilProbe = spawnSync(ANVIL, ["--version"], { encoding: "utf8" });
const ANVIL_SKIP = anvilProbe.error || anvilProbe.status !== 0
  ? "anvil not available"
  : false;

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

const PERMIT2_ABI = parseAbi([
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function allowance(address, address, address) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
  "struct PermitDetails { address token; uint160 amount; uint48 expiration; uint48 nonce; }",
  "struct PermitSingle { PermitDetails details; address spender; uint256 sigDeadline; }",
  "function permit(address owner, PermitSingle permitSingle, bytes signature)",
]);
// PUSH1 1, PUSH1 0, MSTORE, PUSH1 32, PUSH1 0, RETURN: a token whose every call answers true.
const TRUE_TOKEN = "0x600160005260206000f3";

test("T2: the signed permit, the pull and the three revoke calls work on the real Permit2 bytecode", { skip: ANVIL_SKIP, timeout: 120_000 }, async () => {
  const bytecode = readFileSync(join(here, "one-approval-permit2-bytecode.hex"), "utf8").trim();
  const port = await freePort();
  const anvil = spawn(ANVIL, ["--port", String(port), "--chain-id", String(BASE_SEPOLIA_CHAIN_ID), "--silent"], { stdio: "ignore" });
  try {
    const transport = http(`http://127.0.0.1:${port}`);
    const client = createPublicClient({ chain: baseSepolia, transport, pollingInterval: 50 });
    for (let i = 0; ; i++) {
      try { await client.getChainId(); break; } catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 100)); }
    }
    await client.request({ method: "anvil_setCode", params: [PERMIT2_ADDRESS, `0x${bytecode.replace(/^0x/, "")}`] });
    await client.request({ method: "anvil_setCode", params: [BASE_SEPOLIA_USDC, TRUE_TOKEN] });
    const owner = privateKeyToAccount(pad(toHex(11)));
    const spender = privateKeyToAccount(pad(toHex(12)));
    for (const a of [owner, spender]) await client.request({ method: "anvil_setBalance", params: [a.address, toHex(10n ** 18n)] });
    const wallet = (account) => createWalletClient({ account, chain: baseSepolia, transport });
    const send = async (account, call) => (await client.waitForTransactionReceipt({ hash: await wallet(account).sendTransaction({ ...call, gas: 500_000n }) })).status;
    const allowance = () => client.readContract({ address: PERMIT2_ADDRESS, abi: PERMIT2_ABI, functionName: "allowance", args: [owner.address, BASE_SEPOLIA_USDC, spender.address] });

    const nowMs = Number((await client.getBlock()).timestamp) * 1000;
    const r = validateTerms({ ...goodTerms(), owner: owner.address, spender: spender.address, expires_at_ms: nowMs + 86_400_000 }, nowMs);
    assert.equal(r.ok, true);
    const { terms } = r;
    const permit = async (nonce) => {
      const typed = permitTypedData({ terms, nonce, nowMs, sigDeadlineMs: nowMs + 600_000 });
      const signature = await owner.signTypedData(typed);
      return { typed, go: async () => (await client.waitForTransactionReceipt({ hash: await wallet(spender).writeContract({ address: PERMIT2_ADDRESS, abi: PERMIT2_ABI, functionName: "permit", args: [owner.address, typed.message, signature], gas: 500_000n }) })).status };
    };
    const expirationSec = Math.floor(terms.expiresAtMs / 1000);
    const pull = (units) => {
      const p = planPull({ terms, nowMs, snapshot: { priceUnits: units, spentUnits: 0n, permit2Amount: terms.totalUnits, permit2ExpirationSec: BigInt(expirationSec), erc20AllowanceToPermit2: terms.totalUnits, ownerBalance: terms.totalUnits, inFlightPayment: false } });
      assert.equal(p.ok, true);
      return send(spender, p.call);
    };

    assert.equal(permitTypedDataHash({ terms, nonce: 0, nowMs, sigDeadlineMs: nowMs + 600_000 }).length, 66);
    assert.equal(await (await permit(0)).go(), "success");
    assert.deepEqual([...(await allowance())], [1_000_000n, expirationSec, 1]);
    assert.equal(await pull(300_000n), "success");
    assert.equal((await allowance())[0], 700_000n);
    assert.equal(await pull(700_001n), "reverted");

    // A permit that was signed before the owner took the permission back.
    const waiting = await permit(1);
    const calls = revokeCalls({ terms, currentNonce: 1 });
    assert.equal(await send(owner, calls.lockdown), "success");
    assert.deepEqual([...(await allowance())].slice(0, 1).concat((await allowance())[2]), [0n, 1]);
    assert.equal(await send(owner, calls.invalidateNonce), "success");
    assert.equal(await send(owner, calls.clearErc20Approve), "success");
    assert.equal(await waiting.go(), "reverted");
    assert.equal(await pull(1n), "reverted");

    const domain = keccak256(encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
      [keccak256(toHex("EIP712Domain(string name,uint256 chainId,address verifyingContract)")), keccak256(toHex("Permit2")), BigInt(BASE_SEPOLIA_CHAIN_ID), PERMIT2_ADDRESS],
    ));
    assert.equal(await client.readContract({ address: PERMIT2_ADDRESS, abi: PERMIT2_ABI, functionName: "DOMAIN_SEPARATOR" }), domain);
  } finally {
    anvil.kill("SIGTERM");
  }
});

test("T2: a permit that stays open longer than 15 minutes or than the terms, or has a bad nonce, is not made", () => {
  const terms = validated({ expires_at_ms: NOW + 600_000 });
  const make = (over) => () => permitTypedData({ terms, nonce: 0, nowMs: NOW, sigDeadlineMs: NOW + 600_000, ...over });
  assert.doesNotThrow(make({}));
  assert.throws(make({ sigDeadlineMs: NOW + 600_001 }), /invalid_sig_deadline/);
  assert.throws(make({ terms: validated(), sigDeadlineMs: NOW + 900_001 }), /invalid_sig_deadline/);
  assert.throws(make({ sigDeadlineMs: NOW }), /invalid_sig_deadline/);
  assert.throws(make({ nowMs: NaN }), /invalid_sig_deadline/);
  for (const nonce of [-1, 0.5, NaN, 2 ** 48]) assert.throws(make({ nonce }), /invalid_nonce/);
});

// --- T3 ---
test("T3: readPermission unknown when any reader fails", async () => {
  const terms = validated();
  const fail = async () => ({ ok: false });
  const okReader = async () => ({ ok: true, amount: 5_000_000n });
  const base = {
    terms,
    neededUnits: 10_000n,
    nowMs: NOW,
    readers: {
      readOwnerBalance: okReader,
      readErc20AllowanceToPermit2: okReader,
      readPermit2Allowance: async () => ({ ok: true, amount: 5_000_000n, expiration: BigInt(Math.floor((NOW + 1e6) / 1000)), nonce: 0n }),
    },
  };
  assert.equal((await readPermission({ ...base, readers: { ...base.readers, readOwnerBalance: fail } })).status, "unknown");
  assert.equal((await readPermission({ ...base, readers: { ...base.readers, readErc20AllowanceToPermit2: fail } })).status, "unknown");
  assert.equal((await readPermission({ ...base, readers: { ...base.readers, readPermit2Allowance: fail } })).status, "unknown");
});

test("T3: each shortfall kind appears in demand order", async () => {
  const terms = validated();
  const exp = BigInt(Math.floor((NOW + 86400_000) / 1000));
  const mk = (bal, erc20, p2) => readPermission({
    terms,
    neededUnits: 100_000n,
    nowMs: NOW,
    readers: {
      readOwnerBalance: async () => ({ ok: true, amount: BigInt(bal) }),
      readErc20AllowanceToPermit2: async () => ({ ok: true, amount: BigInt(erc20) }),
      readPermit2Allowance: async () => ({ ok: true, amount: BigInt(p2), expiration: exp, nonce: 0n }),
    },
  });
  const a = await mk(50_000, 500_000, 500_000);
  const b = await mk(500_000, 50_000, 500_000);
  const c = await mk(500_000, 500_000, 50_000);
  assert.equal(a.status, "ok");
  assert.equal(b.status, "ok");
  assert.equal(c.status, "ok");
  assert.equal(a.shortfall, "owner_balance");
  assert.equal(b.shortfall, "erc20_approve_permit2");
  assert.equal(c.shortfall, "permit2_allowance");
});

test("T3: a reader that throws, or a broken clock, is unknown", async () => {
  const ok = async () => ({ ok: true, amount: 5_000_000n });
  const readers = { readOwnerBalance: ok, readErc20AllowanceToPermit2: ok, readPermit2Allowance: async () => ({ ok: true, amount: 5_000_000n, expiration: BigInt(NOW), nonce: 0n }) };
  const input = { terms: validated(), neededUnits: 1n, nowMs: NOW, readers };
  assert.equal((await readPermission(input)).status, "ok");
  for (const name of Object.keys(readers)) {
    for (const bad of [() => { throw new Error("x"); }, async () => { throw new Error("x"); }]) {
      assert.equal((await readPermission({ ...input, readers: { ...readers, [name]: bad } })).status, "unknown", name);
    }
  }
  assert.equal((await readPermission({ ...input, nowMs: NaN })).status, "unknown");
});

// --- T4 ---
test("T4: planPull succeeds for exact price within caps", () => {
  const terms = validated({ total_units: "500000" });
  const expSec = BigInt(Math.floor(terms.expires_at_ms / 1000));
  const r = planPull({
    terms,
    nowMs: terms.expires_at_ms - 1,
    snapshot: {
      priceUnits: 100_000n,
      spentUnits: 400_000n,
      permit2Amount: 500_000n,
      permit2ExpirationSec: expSec,
      erc20AllowanceToPermit2: 500_000n,
      ownerBalance: 500_000n,
      inFlightPayment: false,
    },
  });
  assert.equal(r.ok, true);
  const decoded = decodeFunctionData({
    abi: parseAbi(["function transferFrom(address from, address to, uint160 amount, address token)"]),
    data: r.call.data,
  });
  assert.equal(decoded.args[2], 100_000n);
  assert.equal(decoded.args[1].toLowerCase(), SPENDER.toLowerCase());
});

test("T4: planPull refuses when price exceeds permit2 by one unit", () => {
  const terms = validated();
  const r = planPull({
    terms,
    nowMs: NOW,
    snapshot: {
      priceUnits: 100_001n,
      spentUnits: 0n,
      permit2Amount: 100_000n,
      permit2ExpirationSec: BigInt(Math.floor(terms.expires_at_ms / 1000)),
      erc20AllowanceToPermit2: 500_000n,
      ownerBalance: 500_000n,
      inFlightPayment: false,
    },
  });
  assert.equal(r.ok, false);
});

test("T4: expiry boundary — 1ms before ok, exactly expired not ok", () => {
  const terms = validated();
  const expSec = BigInt(Math.floor(terms.expires_at_ms / 1000));
  const expMs = Number(expSec) * 1000;
  const snap = {
    priceUnits: 10_000n,
    spentUnits: 0n,
    permit2Amount: 500_000n,
    permit2ExpirationSec: expSec,
    erc20AllowanceToPermit2: 500_000n,
    ownerBalance: 500_000n,
    inFlightPayment: false,
  };
  assert.equal(planPull({ terms, nowMs: expMs - 1, snapshot: snap }).ok, true);
  assert.equal(planPull({ terms, nowMs: expMs, snapshot: snap }).ok, false);
});

test("T4: in-flight payment blocks pull", () => {
  const terms = validated();
  assert.equal(planPull({
    terms,
    nowMs: NOW,
    snapshot: {
      priceUnits: 10_000n,
      spentUnits: 0n,
      permit2Amount: 500_000n,
      permit2ExpirationSec: BigInt(Math.floor(terms.expires_at_ms / 1000)),
      erc20AllowanceToPermit2: 500_000n,
      ownerBalance: 500_000n,
      inFlightPayment: true,
    },
  }).ok, false);
});

test("T4: spent plus price equals total ok, one unit over budget not ok", () => {
  const terms = validated({ total_units: "100000" });
  const expSec = BigInt(Math.floor(terms.expires_at_ms / 1000));
  const base = {
    priceUnits: 40_000n,
    permit2Amount: 500_000n,
    permit2ExpirationSec: expSec,
    erc20AllowanceToPermit2: 500_000n,
    ownerBalance: 500_000n,
    inFlightPayment: false,
  };
  assert.equal(planPull({ terms, nowMs: NOW, snapshot: { ...base, spentUnits: 60_000n } }).ok, true);
  assert.equal(planPull({ terms, nowMs: NOW, snapshot: { ...base, spentUnits: 60_001n } }).ok, false);
});

test("T4: an unknown or negative ledger, a low approve to Permit2, an unknown read and a broken clock stop the pull", () => {
  const terms = validated();
  const snap = { priceUnits: 10_000n, spentUnits: 0n, permit2Amount: 500_000n, permit2ExpirationSec: BigInt(Math.floor(terms.expires_at_ms / 1000)), erc20AllowanceToPermit2: 10_000n, ownerBalance: 10_000n, inFlightPayment: false };
  const reason = (over, nowMs = NOW) => { const r = planPull({ terms, nowMs, snapshot: { ...snap, ...over } }); return r.ok ? "ok" : r.reason; };
  assert.equal(reason({}), "ok");
  assert.equal(reason({ spentUnits: "unknown" }), "unknown_spent");
  assert.equal(reason({ spentUnits: -1n }), "unknown_spent");
  assert.equal(reason({ erc20AllowanceToPermit2: 9_999n }), "erc20_allowance_insufficient");
  assert.equal(reason({ ownerBalance: 9_999n }), "owner_balance_insufficient");
  for (const key of ["permit2Amount", "permit2ExpirationSec", "erc20AllowanceToPermit2", "ownerBalance"]) assert.equal(reason({ [key]: "unknown" }), "unknown_onchain_reads", key);
  assert.equal(reason({}, NaN), "invalid_now");
  const end = Number(snap.permit2ExpirationSec) - 3600;
  assert.equal(reason({ permit2ExpirationSec: BigInt(end) }, end * 1000 - 1), "ok");
  assert.equal(reason({ permit2ExpirationSec: BigInt(end) }, end * 1000), "permit2_not_live");
});

// --- T5 ---
const PULLS = ["none", "sent", "confirmed", "failed", "unknown"];
const PAYS = ["none", "sent", "settled", "rejected_before_send", "unknown"];
const EXPECTED_25 = [
  ["none", "none", "pull"],
  ["none", "sent", "ask_human"],
  ["none", "settled", "ask_human"],
  ["none", "rejected_before_send", "ask_human"],
  ["none", "unknown", "ask_human"],
  ["sent", "none", "ask_human"],
  ["sent", "sent", "ask_human"],
  ["sent", "settled", "ask_human"],
  ["sent", "rejected_before_send", "ask_human"],
  ["sent", "unknown", "ask_human"],
  ["confirmed", "none", "pay"],
  ["confirmed", "sent", "ask_human"],
  ["confirmed", "settled", "done"],
  ["confirmed", "rejected_before_send", "return_to_owner"],
  ["confirmed", "unknown", "ask_human"],
  ["failed", "none", "ask_human"],
  ["failed", "sent", "ask_human"],
  ["failed", "settled", "ask_human"],
  ["failed", "rejected_before_send", "ask_human"],
  ["failed", "unknown", "ask_human"],
  ["unknown", "none", "ask_human"],
  ["unknown", "sent", "ask_human"],
  ["unknown", "settled", "ask_human"],
  ["unknown", "rejected_before_send", "ask_human"],
  ["unknown", "unknown", "ask_human"],
];

test("T5: all 25 flow pairs match the fixed table", () => {
  const table = nextAfterTable();
  for (const [pull, pay, want] of EXPECTED_25) {
    assert.equal(table[pull][pay], want, `${pull}/${pay}`);
    assert.equal(nextAfter({ pull, pay }), want, `nextAfter ${pull}/${pay}`);
  }
  assert.equal(PULLS.length * PAYS.length, 25);
});

test("T5: any unknown phase yields ask_human", () => {
  for (const pull of PULLS) {
    for (const pay of PAYS) {
      const snap = { pull: pull === "unknown" ? "unknown" : pull, pay: pay === "unknown" ? "unknown" : pay };
      if (snap.pull === "unknown" || snap.pay === "unknown") {
        assert.equal(nextAfter(snap), "ask_human", `${snap.pull}/${snap.pay}`);
      }
    }
  }
});

// --- T6 ---
test("T6: revokeCalls decode to lockdown spender/token and approve zero to Permit2", () => {
  const terms = validated();
  const { lockdown, invalidateNonce, clearErc20Approve } = revokeCalls({ terms, currentNonce: 4 });
  const lockAbi = parseAbi(["function lockdown((address token, address spender)[] approvals)"]);
  const ercAbi = parseAbi(["function approve(address spender, uint256 amount)"]);
  const lock = decodeFunctionData({ abi: lockAbi, data: lockdown.data });
  const appr = decodeFunctionData({ abi: ercAbi, data: clearErc20Approve.data });
  assert.equal(lock.args[0][0].token.toLowerCase(), BASE_SEPOLIA_USDC.toLowerCase());
  assert.equal(lock.args[0][0].spender.toLowerCase(), SPENDER.toLowerCase());
  assert.equal(appr.args[0].toLowerCase(), PERMIT2_ADDRESS.toLowerCase());
  assert.equal(appr.args[1], 0n);
  const inval = decodeFunctionData({ abi: parseAbi(["function invalidateNonces(address token, address spender, uint48 newNonce)"]), data: invalidateNonce.data });
  assert.deepEqual([inval.args[0].toLowerCase(), inval.args[1].toLowerCase(), inval.args[2]], [BASE_SEPOLIA_USDC.toLowerCase(), SPENDER, 5]);
  for (const bad of [-1, 1.5, NaN, 2 ** 48]) assert.throws(() => revokeCalls({ terms, currentNonce: bad }), /invalid_nonce/);
  assert.equal(lockdown.to.toLowerCase(), PERMIT2_ADDRESS.toLowerCase());
});

// --- T7 ---
function stripComments(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

function staticSpecifiers(code) {
  const src = stripComments(code);
  const out = [];
  const re = /(?:^|[;}\n])\s*(?:import|export)\b(?!\s*\()(?:[^;]*?\bfrom)?\s*["']([^"']+)["']\s*;?/g;
  for (const m of src.matchAll(re)) out.push(m[1]);
  return out;
}

function staticGraphFrom(entry, existsSync, readFileSyncFn, resolveFn, dirnameFn) {
  const seen = new Set();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    for (const spec of staticSpecifiers(readFileSyncFn(file, "utf8"))) {
      if (!spec.startsWith(".")) continue;
      queue.push(resolveFn(dirnameFn(file), spec));
    }
  }
  return seen;
}

test("T7: package exports omit one-approval", () => {
  const pkg = JSON.parse(readFileSync(PKG_JSON, "utf8"));
  const blob = JSON.stringify(pkg.exports ?? {});
  assert.equal(blob.includes("one-approval"), false);
});

test("T7: dist index static graph does not reach one-approval", () => {
  const files = staticGraphFrom(SDK_INDEX, existsSync, readFileSync, resolve, dirname);
  for (const f of files) {
    assert.equal(f.includes("one-approval"), false, f);
  }
});
