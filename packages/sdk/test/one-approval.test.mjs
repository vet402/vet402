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
  revalidateTerms,
} from "../dist/one-approval/terms.js";
import {
  permitTypedData,
  permitTypedDataHash,
  permitSingleMessage,
  permitTypedDataDomain,
  permitSingleTypes,
} from "../dist/one-approval/permit-typed-data.js";
import { readPermission } from "../dist/one-approval/read-permission.js";
import { planPull } from "../dist/one-approval/plan-pull.js";
import { nextAfter, nextAfterTable } from "../dist/one-approval/next-after.js";
import { nextRevokeStep } from "../dist/one-approval/revoke-calls.js";
import { PERMIT2_UNLIMITED } from "../dist/one-approval/permit2-allowance.js";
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

/** Off-chain signature the helper may refuse while a live allowance remains. */
async function signUnsentPermit(owner, terms, { nonce, amount, nowMs }) {
  const message = {
    details: {
      token: terms.token,
      amount,
      expiration: Math.floor(terms.expiresAtMs / 1000),
      nonce,
    },
    spender: terms.spender,
    sigDeadline: BigInt(Math.floor((nowMs + 600_000) / 1000)),
  };
  const signature = await owner.signTypedData({
    domain: permitTypedDataDomain(terms.chain_id),
    types: permitSingleTypes,
    primaryType: "PermitSingle",
    message,
  });
  return { message, signature };
}

function permitInput(terms, over = {}) {
  return {
    terms,
    nonce: 0,
    currentNonce: 0,
    highestSignedNonce: -1,
    onchainAmount: 0n,
    onchainExpirationSec: 0n,
    spentUnits: 0n,
    nowMs: NOW,
    sigDeadlineMs: NOW + 600_000,
    ...over,
  };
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
  for (const now of [NaN, Infinity, undefined, -1, 0]) assert.equal(validateTerms(goodTerms(), now).code, "invalid_now");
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

const REVOKE_ABI = parseAbi([
  "function lockdown((address token, address spender)[] approvals)",
  "function invalidateNonces(address token, address spender, uint48 newNonce)",
]);
const PERMIT2_ABI = parseAbi([
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function allowance(address, address, address) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
  "struct PermitDetails { address token; uint160 amount; uint48 expiration; uint48 nonce; }",
  "struct PermitSingle { PermitDetails details; address spender; uint256 sigDeadline; }",
  "function permit(address owner, PermitSingle permitSingle, bytes signature)",
  "function transferFrom(address from, address to, uint160 amount, address token)",
]);
const ERC20_ABI = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);

async function withAnvilPermit2(fn, timeoutMs = 120_000) {
  const bytecode = readFileSync(join(here, "one-approval-permit2-bytecode.hex"), "utf8").trim();
  const erc20Bytecode = readFileSync(join(here, "mock-erc20-bytecode.hex"), "utf8").trim();
  const port = await freePort();
  const anvil = spawn(ANVIL, ["--port", String(port), "--chain-id", String(BASE_SEPOLIA_CHAIN_ID), "--silent"], { stdio: "ignore" });
  try {
    const transport = http(`http://127.0.0.1:${port}`);
    const client = createPublicClient({ chain: baseSepolia, transport, pollingInterval: 50 });
    for (let i = 0; ; i++) {
      try { await client.getChainId(); break; } catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 100)); }
    }
    await client.request({ method: "anvil_setCode", params: [PERMIT2_ADDRESS, `0x${bytecode.replace(/^0x/, "")}`] });
    await client.request({ method: "anvil_setCode", params: [BASE_SEPOLIA_USDC, `0x${erc20Bytecode.replace(/^0x/, "")}`] });
    const owner = privateKeyToAccount(pad(toHex(11)));
    const spender = privateKeyToAccount(pad(toHex(12)));
    const wallet = (account) => createWalletClient({ account, chain: baseSepolia, transport });
    const send = async (account, call) => (await client.waitForTransactionReceipt({ hash: await wallet(account).sendTransaction({ account, to: call.to, data: call.data, gas: 500_000n }) })).status;
    const allowance = () => client.readContract({ address: PERMIT2_ADDRESS, abi: PERMIT2_ABI, functionName: "allowance", args: [owner.address, BASE_SEPOLIA_USDC, spender.address] });
    const erc20Allowance = () => client.readContract({ address: BASE_SEPOLIA_USDC, abi: ERC20_ABI, functionName: "allowance", args: [owner.address, PERMIT2_ADDRESS] });

    const nowMs = Number((await client.getBlock()).timestamp) * 1000;
    const r = validateTerms({ ...goodTerms(), owner: owner.address, spender: spender.address, expires_at_ms: nowMs + 86_400_000 }, nowMs);
    assert.equal(r.ok, true);
    const { terms } = r;
    const minted = 2_000_000n;
    const fund = async (account) => {
      await client.request({ method: "anvil_setBalance", params: [account.address, toHex(10n * 10n ** 18n)] });
    };
    await fund(owner);
    await fund(spender);
    const mintHash = await wallet(owner).writeContract({ address: BASE_SEPOLIA_USDC, abi: ERC20_ABI, functionName: "mint", args: [owner.address, minted], gas: 200_000n });
    assert.equal((await client.waitForTransactionReceipt({ hash: mintHash })).status, "success");
    const apprHash = await wallet(owner).writeContract({ address: BASE_SEPOLIA_USDC, abi: ERC20_ABI, functionName: "approve", args: [PERMIT2_ADDRESS, minted], gas: 200_000n });
    assert.equal((await client.waitForTransactionReceipt({ hash: apprHash })).status, "success");

    await fn({ client, owner, spender, wallet, send, allowance, erc20Allowance, terms, nowMs, minted });
  } finally {
    anvil.kill("SIGTERM");
  }
}

async function runRevokeLoop({ terms, owner, send, allowance, highestSignedNonce, nowMs }) {
  let hsn = highestSignedNonce;
  for (let i = 0; i < 30; i++) {
    const [amount, , nonce] = await allowance();
    const step = nextRevokeStep({
      terms,
      currentNonce: Number(nonce),
      highestSignedNonce: hsn,
      onchainAmount: amount
    });
    if (step.kind === "done" || step.kind === "unreadable") return step;
    assert.equal(step.call.from.toLowerCase(), owner.address.toLowerCase());
    assert.equal(await send(owner, step.call), "success");
  }
  throw new Error("revoke step loop exceeded");
}

test("T2: the signed permit, the pull and stepwise revoke work on the real Permit2 bytecode", { skip: ANVIL_SKIP, timeout: 120_000 }, async () => {
  await withAnvilPermit2(async ({ client, owner, spender, wallet, send, allowance, erc20Allowance, terms, nowMs, minted }) => {
    let highestSignedNonce = -1;
    const expirationSec = Math.floor(terms.expiresAtMs / 1000);
    const permitAt = async (state) => {
      const [onAmt, onExp, onNonce] = await allowance();
      const inp = permitInput(terms, {
        terms,
        nonce: Number(onNonce),
        currentNonce: Number(onNonce),
        highestSignedNonce,
        onchainAmount: onAmt,
        onchainExpirationSec: onExp,
        spentUnits: state.spentUnits,
        nowMs,
        sigDeadlineMs: nowMs + 600_000,
      });
      const typed = permitTypedData(inp);
      assert.equal(typed.message.details.amount, state.expectRemaining);
      const signature = await owner.signTypedData(typed);
      highestSignedNonce = Number(onNonce);
      const go = async () => {
        const hash = await wallet(spender).writeContract({
          address: PERMIT2_ADDRESS,
          abi: PERMIT2_ABI,
          functionName: "permit",
          args: [owner.address, typed.message, signature],
          gas: 500_000n,
        });
        return (await client.waitForTransactionReceipt({ hash })).status;
      };
      return { typed, go };
    };

    const pull = async (units, spent) => {
      const [p2a, p2e] = await allowance();
      const p = planPull({
        terms,
        nowMs,
        snapshot: {
          priceUnits: units,
          spentUnits: spent,
          permit2Amount: p2a,
          permit2ExpirationSec: p2e,
          erc20AllowanceToPermit2: minted,
          ownerBalance: minted,
          inFlightPayment: false,
        },
      });
      assert.equal(p.ok, true);
      assert.equal(p.call.from.toLowerCase(), spender.address.toLowerCase());
      return send(spender, p.call);
    };

    assert.equal(permitTypedDataHash(permitInput(terms, { nowMs, sigDeadlineMs: nowMs + 600_000 })).length, 66);
    assert.equal(await (await permitAt({ spentUnits: 0n, expectRemaining: 1_000_000n })).go(), "success");
    assert.deepEqual([...(await allowance())], [1_000_000n, expirationSec, 1]);
    assert.equal(await pull(300_000n, 0n), "success");
    assert.equal((await allowance())[0], 700_000n);
    assert.equal(planPull({
      terms,
      nowMs,
      snapshot: {
        priceUnits: 700_001n,
        spentUnits: 300_000n,
        permit2Amount: 700_000n,
        permit2ExpirationSec: BigInt(expirationSec),
        erc20AllowanceToPermit2: minted,
        ownerBalance: minted,
        inFlightPayment: false,
      },
    }).ok, false);

    const unsent = await signUnsentPermit(owner, terms, { nonce: 1, amount: 700_000n, nowMs });
    highestSignedNonce = 1;
    const waiting = {
      go: async () => {
        const hash = await wallet(spender).writeContract({
          address: PERMIT2_ADDRESS,
          abi: PERMIT2_ABI,
          functionName: "permit",
          args: [owner.address, unsent.message, unsent.signature],
          gas: 500_000n,
        });
        return (await client.waitForTransactionReceipt({ hash })).status;
      },
    };
    const done = await runRevokeLoop({ terms, owner, send, allowance, highestSignedNonce, nowMs });
    assert.equal(done.kind, "done");
    assert.equal(await waiting.go(), "reverted");
    const [finalAmt, finalExp] = await allowance();
    assert.equal(
      planPull({
        terms,
        nowMs,
        snapshot: {
          priceUnits: 1n,
          spentUnits: 300_000n,
          permit2Amount: finalAmt,
          permit2ExpirationSec: finalExp,
          erc20AllowanceToPermit2: minted,
          ownerBalance: minted,
          inFlightPayment: false,
        },
      }).ok,
      false,
    );
    assert.ok((await erc20Allowance()) > 0n, "revoke must not send erc20 approve(0)");
  });
});

test("T2: a permit that stays open longer than 15 minutes or than the terms, or has a bad nonce, is not made", () => {
  const terms = validated({ expires_at_ms: NOW + 600_000 });
  const base = permitInput(terms);
  const make = (over) => () => permitTypedData({ ...base, ...over });
  assert.doesNotThrow(make({}));
  assert.throws(make({ sigDeadlineMs: NOW + 600_001 }), /invalid_sig_deadline/);
  assert.throws(make({ terms: validated(), sigDeadlineMs: NOW + 900_001 }), /invalid_sig_deadline/);
  assert.throws(make({ sigDeadlineMs: NOW }), /invalid_sig_deadline/);
  assert.throws(make({ nowMs: NaN }), /invalid_now/);
  for (const nonce of [-1, 0.5, NaN, 2 ** 48]) {
    assert.throws(make({ nonce, currentNonce: Number.isFinite(nonce) && nonce >= 0 ? nonce : 0 }), /invalid_nonce|nonce_not_current/);
  }
});

// --- T3 ---
test("T3: readPermission unknown when any reader fails", async () => {
  const terms = validated();
  const fail = async () => ({ ok: false });
  const okReader = async () => ({ ok: true, amount: 5_000_000n });
  const base = {
    terms,
    neededUnits: 10_000n,
    spentUnits: 0n,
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
    spentUnits: 0n,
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
  const input = { terms: validated(), neededUnits: 1n, spentUnits: 0n, nowMs: NOW, readers };
  assert.equal((await readPermission(input)).status, "ok");
  for (const name of Object.keys(readers)) {
    for (const bad of [() => { throw new Error("x"); }, async () => { throw new Error("x"); }]) {
      assert.equal((await readPermission({ ...input, readers: { ...readers, [name]: bad } })).status, "unknown", name);
    }
  }
  for (const badNow of [NaN, -1, 0]) {
    assert.equal((await readPermission({ ...input, nowMs: badNow })).status, "unknown", String(badNow));
  }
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
      permit2Amount: 100_000n,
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
    permit2Amount: 40_000n,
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
    const step = nextAfter({ pull, pay }).step;
    if (want === "return_to_owner") assert.equal(step, "ask_human", `nextAfter ${pull}/${pay}`);
    else assert.equal(step, want, `nextAfter ${pull}/${pay}`);
  }
  assert.equal(PULLS.length * PAYS.length, 25);
});

test("T5: return_to_owner needs positive pulledUnits", () => {
  assert.deepEqual(nextAfter({ pull: "confirmed", pay: "rejected_before_send", pulledUnits: 300_000n }), { step: "return_to_owner", units: 300_000n });
  for (const bad of ["unknown", 0n, undefined]) {
    assert.deepEqual(nextAfter({ pull: "confirmed", pay: "rejected_before_send", pulledUnits: bad }), { step: "ask_human" });
  }
  assert.deepEqual(nextAfter({ pull: "nope", pay: "none" }), { step: "ask_human" });
});

test("T5: any unknown phase yields ask_human", () => {
  for (const pull of PULLS) {
    for (const pay of PAYS) {
      const snap = { pull: pull === "unknown" ? "unknown" : pull, pay: pay === "unknown" ? "unknown" : pay };
      if (snap.pull === "unknown" || snap.pay === "unknown") {
        assert.equal(nextAfter(snap).step, "ask_human", `${snap.pull}/${snap.pay}`);
      }
    }
  }
});

// --- audit fix tests (high / medium) ---

test("high1-1: permitSingleMessage signs remaining only and refuses live overwrite", () => {
  const terms = validated();
  const exp = BigInt(Math.floor(terms.expiresAtMs / 1000));
  const live = permitInput(terms, { spentUnits: 600_000n, onchainAmount: 400_000n, onchainExpirationSec: exp, currentNonce: 1, nonce: 1, highestSignedNonce: 0 });
  assert.throws(() => permitSingleMessage(live), /permit_would_overwrite/);
  // An amount at its last second, and one that ended a year ago, block it too: the chain's clock decides, not ours.
  const now = BigInt(Math.floor(NOW / 1000));
  for (const end of [now, now - 31_536_000n, 0n]) {
    assert.throws(() => permitSingleMessage({ ...live, onchainExpirationSec: end }), /permit_would_overwrite/, String(end));
  }
  for (const bad of [-1n, 0, "0", null]) assert.throws(() => permitSingleMessage({ ...live, onchainAmount: bad }), /unknown_onchain_reads/);
  const msg = permitSingleMessage(permitInput(terms, { spentUnits: 600_000n, onchainAmount: 0n, onchainExpirationSec: 0n, currentNonce: 1, nonce: 1, highestSignedNonce: 0 }));
  assert.equal(msg.details.amount, 400_000n);
});

test("high1-1b: each reason not to sign a permit is told apart", () => {
  const terms = validated();
  const msg = (over) => () => permitSingleMessage(permitInput(terms, over));
  assert.doesNotThrow(msg({ nonce: 1, currentNonce: 1, highestSignedNonce: 0 }));
  assert.throws(msg({ nonce: 1, currentNonce: 1, highestSignedNonce: 1 }), /unsent_permit_outstanding/);
  assert.throws(msg({ highestSignedNonce: "unknown" }), /unknown_signed_nonce/);
  // Unlimited and already expired: nothing is live, but it is still not ours to sign over.
  assert.throws(msg({ onchainAmount: PERMIT2_UNLIMITED, onchainExpirationSec: 1n }), /permit2_unlimited/);
});

test("high1-3b: a price over the terms is refused for that reason even when the chain would allow it", () => {
  const terms = validated();
  const exp = BigInt(Math.floor(terms.expiresAtMs / 1000));
  const r = planPull({
    terms,
    nowMs: NOW,
    snapshot: {
      priceUnits: 500_001n, spentUnits: 500_000n, permit2Amount: 500_001n, permit2ExpirationSec: exp,
      erc20AllowanceToPermit2: 9_000_000n, ownerBalance: 9_000_000n, inFlightPayment: false,
    },
  });
  assert.deepEqual(r, { ok: false, reason: "over_terms_budget" });
});

test("high1-2: frozen terms cannot widen totalUnits", () => {
  const r = validateTerms(goodTerms(), NOW);
  assert.equal(r.ok, true);
  assert.throws(() => {
    "use strict";
    r.terms.totalUnits = PERMIT2_UNLIMITED;
  }, /Cannot assign|read only/);
  assert.throws(() => {
    "use strict";
    r.terms.total_units = String(PERMIT2_UNLIMITED);
  }, /Cannot assign|read only/);
  assert.equal(validateTerms({ ...goodTerms(), total_units: String(PERMIT2_UNLIMITED) }, NOW).ok, false);
});

test("high1-3: planPull rejects chain amount above terms budget", () => {
  const terms = validated();
  const exp = BigInt(Math.floor(terms.expiresAtMs / 1000));
  const r = planPull({
    terms,
    nowMs: NOW,
    snapshot: {
      priceUnits: 400_000n,
      spentUnits: 600_000n,
      permit2Amount: 1_000_000n,
      permit2ExpirationSec: exp,
      erc20AllowanceToPermit2: 2_000_000n,
      ownerBalance: 2_000_000n,
      inFlightPayment: false,
    },
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "permit2_amount_above_terms");
});

test("high1-5: on-chain second permit at total trips planPull budget guard", { skip: ANVIL_SKIP, timeout: 120_000 }, async () => {
  await withAnvilPermit2(async ({ client, owner, spender, wallet, send, allowance, terms, nowMs, minted }) => {
    const permit0 = permitTypedData(permitInput(terms, { nowMs, sigDeadlineMs: nowMs + 600_000 }));
    const sig0 = await owner.signTypedData(permit0);
    await client.waitForTransactionReceipt({
      hash: await wallet(spender).writeContract({
        address: PERMIT2_ADDRESS,
        abi: PERMIT2_ABI,
        functionName: "permit",
        args: [owner.address, permit0.message, sig0],
        gas: 500_000n,
      }),
    });
    const pullData = planPull({
      terms,
      nowMs,
      snapshot: {
        priceUnits: 600_000n,
        spentUnits: 0n,
        permit2Amount: (await allowance())[0],
        permit2ExpirationSec: (await allowance())[1],
        erc20AllowanceToPermit2: minted,
        ownerBalance: minted,
        inFlightPayment: false,
      },
    });
    assert.equal(pullData.ok, true);
    await send(spender, pullData.call);
    const [amt, exp, nonce] = await allowance();
    assert.equal(amt, 400_000n);
    const bad = await signUnsentPermit(owner, terms, { nonce: Number(nonce), amount: 1_000_000n, nowMs });
    await client.waitForTransactionReceipt({
      hash: await wallet(spender).writeContract({
        address: PERMIT2_ADDRESS,
        abi: PERMIT2_ABI,
        functionName: "permit",
        args: [owner.address, bad.message, bad.signature],
        gas: 500_000n,
      }),
    });
    const guarded = planPull({
      terms,
      nowMs,
      snapshot: {
        priceUnits: 400_000n,
        spentUnits: 600_000n,
        permit2Amount: (await allowance())[0],
        permit2ExpirationSec: exp,
        erc20AllowanceToPermit2: minted,
        ownerBalance: minted,
        inFlightPayment: false,
      },
    });
    assert.equal(guarded.ok, false);
    assert.equal(guarded.reason, "permit2_amount_above_terms");
  });
});

test("high1-4: planPull rejects unlimited permit2 amount", () => {
  const terms = validated();
  const exp = BigInt(Math.floor(terms.expiresAtMs / 1000));
  const r = planPull({
    terms,
    nowMs: NOW,
    snapshot: {
      priceUnits: 1n,
      spentUnits: 0n,
      permit2Amount: PERMIT2_UNLIMITED,
      permit2ExpirationSec: exp,
      erc20AllowanceToPermit2: PERMIT2_UNLIMITED,
      ownerBalance: PERMIT2_UNLIMITED,
      inFlightPayment: false,
    },
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "permit2_unlimited");
});

test("medium1: readPermission caps usable units and flags unlimited / terms expiry", async () => {
  const terms = validated();
  const exp = BigInt(Math.floor((NOW + 86400_000) / 1000));
  const readers = {
    readOwnerBalance: async () => ({ ok: true, amount: 10_000_000n }),
    readErc20AllowanceToPermit2: async () => ({ ok: true, amount: 10_000_000n }),
    readPermit2Allowance: async () => ({ ok: true, amount: 10_000_000n, expiration: exp, nonce: 0n }),
  };
  const hi = await readPermission({ terms, neededUnits: 1n, spentUnits: 0n, nowMs: NOW, readers });
  assert.equal(hi.usableUnits, 1_000_000n);
  assert.equal(hi.shortfall, "permit2_above_terms");
  const unlimited = await readPermission({
    terms,
    neededUnits: 1n,
    spentUnits: 0n,
    nowMs: NOW,
    readers: {
      ...readers,
      readPermit2Allowance: async () => ({ ok: true, amount: PERMIT2_UNLIMITED, expiration: exp, nonce: 0n }),
    },
  });
  assert.equal(unlimited.usableUnits, 0n);
  assert.equal(unlimited.shortfall, "permit2_unlimited");
  const expired = await readPermission({ terms, neededUnits: 1n, spentUnits: 0n, nowMs: terms.expiresAtMs, readers });
  assert.equal(expired.usableUnits, 0n);
  assert.equal(expired.shortfall, "terms_expired");
  const broken = await readPermission({
    terms,
    neededUnits: 1n,
    spentUnits: 0n,
    nowMs: NOW,
    readers: {
      ...readers,
      readPermit2Allowance: async () => ({ ok: true, amount: 1, expiration: exp, nonce: 0n }),
    },
  });
  assert.equal(broken.status, "unknown");
});

test("medium2: clock zero and negative are invalid_now / unknown", () => {
  assert.equal(validateTerms(goodTerms(), -1).code, "invalid_now");
  assert.equal(validateTerms(goodTerms(), 0).code, "invalid_now");
  const terms = validated();
  const snap = {
    priceUnits: 10_000n,
    spentUnits: 0n,
    permit2Amount: 500_000n,
    permit2ExpirationSec: BigInt(Math.floor(terms.expiresAtMs / 1000)),
    erc20AllowanceToPermit2: 500_000n,
    ownerBalance: 500_000n,
    inFlightPayment: false,
  };
  assert.equal(planPull({ terms, nowMs: 0, snapshot: snap }).reason, "invalid_now");
  const sameSec = terms.expiresAtMs - 500;
  assert.equal(validateTerms(goodTerms({ expires_at_ms: sameSec }), sameSec - 1).code, "expires_in_past");
});

test("medium3: nextAfter guards bad table coords and refund units", () => {
  assert.deepEqual(nextAfter({ pull: "failed", pay: "none" }), { step: "ask_human" });
  assert.deepEqual(nextAfter({ pull: "confirmed", pay: "settled" }), { step: "done" });
});

test("high2-1: nextRevokeStep lockdown when amount positive and no unsent sig", () => {
  const terms = validated();
  const step = nextRevokeStep({ terms, currentNonce: 1, highestSignedNonce: 0, onchainAmount: 1_000_000n });
  assert.equal(step.kind, "call");
  assert.equal(step.call.from.toLowerCase(), OWNER.toLowerCase());
  const lock = decodeFunctionData({ abi: parseAbi(["function lockdown((address token, address spender)[] approvals)"]), data: step.call.data });
  assert.equal(lock.args[0][0].token.toLowerCase(), BASE_SEPOLIA_USDC.toLowerCase());
});

test("high2-2: nextRevokeStep invalidate when amount zero and unsent", () => {
  const terms = validated();
  const step = nextRevokeStep({ terms, currentNonce: 1, highestSignedNonce: 1, onchainAmount: 0n });
  assert.equal(step.kind, "call");
  const inval = decodeFunctionData({ abi: parseAbi(["function invalidateNonces(address,address,uint48)"]), data: step.call.data });
  assert.equal(inval.args[2], 2);
});

test("high2-3: unknown signed nonce yields unreadable when amount is zero", () => {
  const terms = validated();
  const step = nextRevokeStep({ terms, currentNonce: 0, highestSignedNonce: "unknown", onchainAmount: 0n });
  assert.equal(step.kind, "unreadable");
});

test("high2-4: delta over 65535 jumps in chunks", () => {
  const terms = validated();
  const step = nextRevokeStep({ terms, currentNonce: 0, highestSignedNonce: 70000, onchainAmount: 0n });
  assert.equal(step.kind, "call");
  const inval = decodeFunctionData({ abi: parseAbi(["function invalidateNonces(address,address,uint48)"]), data: step.call.data });
  assert.equal(inval.args[2], 65535);
});

test("high2-5: revoke works after the terms end, and an unreadable chain is never done", () => {
  const terms = validated();
  const over = { ...terms, expires_at_ms: 1_000_000, expiresAtMs: 1_000_000 };
  assert.equal(nextRevokeStep({ terms: over, currentNonce: 1, highestSignedNonce: 0, onchainAmount: 5n }).kind, "call");
  const fn = (r) => decodeFunctionData({ abi: REVOKE_ABI, data: r.call.data }).functionName;
  for (const bad of ["unknown", NaN, -1, 2 ** 48]) {
    assert.equal(fn(nextRevokeStep({ terms, currentNonce: bad, highestSignedNonce: 0, onchainAmount: 5n })), "lockdown");
    assert.equal(nextRevokeStep({ terms, currentNonce: bad, highestSignedNonce: 0, onchainAmount: 0n }).kind, "unreadable");
  }
  for (const bad of ["unknown", -1n, 0, undefined]) {
    assert.equal(nextRevokeStep({ terms, currentNonce: 1, highestSignedNonce: 0, onchainAmount: bad }).kind, "unreadable");
  }
  assert.equal(fn(nextRevokeStep({ terms, currentNonce: 1, highestSignedNonce: 1, onchainAmount: "unknown" })), "invalidateNonces");
});

// The spender holds a signed permit and sends it at the worst moment.
for (const [landing, steps] of [
  ["before the first step is read", ["lockdown:success"]],
  ["after the first step is read and before it is sent", ["invalidateNonces:reverted", "lockdown:success"]],
  ["after the first step", ["invalidateNonces:success", "lockdown:success"]],
  ["after the last step", ["invalidateNonces:success", "lockdown:success"]],
]) {
  test(`high2-6: a permit that lands ${landing} does not survive the revoke`, { skip: ANVIL_SKIP, timeout: 120_000 }, async () => {
    await withAnvilPermit2(async ({ client, owner, spender, wallet, send, allowance, terms, nowMs }) => {
      const land = async (signed) => {
        const hash = await wallet(spender).writeContract({
          address: PERMIT2_ADDRESS, abi: PERMIT2_ABI, functionName: "permit",
          args: [owner.address, signed.message, signed.signature], gas: 500_000n,
        });
        return (await client.waitForTransactionReceipt({ hash })).status;
      };
      const pullOne = async () => {
        const hash = await wallet(spender).writeContract({
          address: PERMIT2_ADDRESS, abi: PERMIT2_ABI, functionName: "transferFrom",
          args: [owner.address, spender.address, 1n, BASE_SEPOLIA_USDC], gas: 500_000n,
        });
        return (await client.waitForTransactionReceipt({ hash })).status;
      };
      assert.equal(await land(await signUnsentPermit(owner, terms, { nonce: 0, amount: 1_000_000n, nowMs })), "success");
      assert.equal(await pullOne(), "success");
      const waiting = await signUnsentPermit(owner, terms, { nonce: 1, amount: 1_000_000n, nowMs });
      const read = async () => {
        const [amount, , nonce] = await allowance();
        return nextRevokeStep({ terms, currentNonce: Number(nonce), highestSignedNonce: 1, onchainAmount: amount });
      };

      const seen = [];
      if (landing.startsWith("before")) assert.equal(await land(waiting), "success");
      for (let i = 0; ; i++) {
        const step = await read();
        if (step.kind === "done") break;
        assert.equal(step.kind, "call");
        assert.ok(i < 5, "the revoke ends");
        if (i === 0 && landing.includes("before it is sent")) assert.equal(await land(waiting), "success");
        const status = await send(owner, step.call);
        seen.push(`${decodeFunctionData({ abi: REVOKE_ABI, data: step.call.data }).functionName}:${status}`);
        if (i === 0 && landing === "after the first step") assert.equal(await land(waiting), "reverted");
      }
      assert.deepEqual(seen, steps);
      assert.equal(await land(waiting), "reverted");
      assert.equal(await pullOne(), "reverted");
      assert.equal((await allowance())[0], 0n);
    });
  });
}

test("high2-7: with an unreadable nonce, closing the amount never gives the spender more", { skip: ANVIL_SKIP, timeout: 120_000 }, async () => {
  const landed = {};
  for (const close of [true, false]) {
    await withAnvilPermit2(async ({ client, owner, spender, wallet, send, allowance, terms, nowMs }) => {
      const land = async (signed) => {
        const hash = await wallet(spender).writeContract({
          address: PERMIT2_ADDRESS, abi: PERMIT2_ABI, functionName: "permit",
          args: [owner.address, signed.message, signed.signature], gas: 500_000n,
        });
        return (await client.waitForTransactionReceipt({ hash })).status;
      };
      assert.equal(await land(await signUnsentPermit(owner, terms, { nonce: 0, amount: 100n, nowMs })), "success");
      const waiting = await signUnsentPermit(owner, terms, { nonce: 1, amount: 1_000_000n, nowMs });
      const blind = async () => nextRevokeStep({ terms, currentNonce: "unknown", highestSignedNonce: 1, onchainAmount: (await allowance())[0] });
      if (close) {
        const step = await blind();
        assert.equal(decodeFunctionData({ abi: REVOKE_ABI, data: step.call.data }).functionName, "lockdown");
        assert.match(step.why, /could not be read/);
        assert.equal(await send(owner, step.call), "success");
        assert.equal((await allowance())[0], 0n);
        assert.equal((await blind()).kind, "unreadable");
      }
      assert.equal(await land(waiting), "success");
      landed[close] = (await allowance())[0];
    });
  }
  assert.equal(landed.true, landed.false);
  assert.equal(landed.false, 1_000_000n);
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
