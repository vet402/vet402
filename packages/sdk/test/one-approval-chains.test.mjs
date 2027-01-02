import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";
import { createPublicClient, createWalletClient, domainSeparator, http, recoverTypedDataAddress, parseAbi, parseEventLogs, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { avalanche, base, celo } from "viem/chains";
import { revalidateTerms, validateTerms, termsId } from "../dist/one-approval/terms.js";
import { permitTypedData } from "../dist/one-approval/permit-typed-data.js";
import { nextRevokeStep } from "../dist/one-approval/revoke-calls.js";
import { runOneStep } from "../dist/one-approval/run.js";
import { sellerOf } from "../dist/one-approval/seller-x402.js";
import { PERMIT2_ADDRESS } from "../dist/one-approval/constants.js";
import { oneApprovalChainRows } from "../dist/one-approval/chain-row.js";

const ANVIL = process.env.ANVIL_BIN ?? "anvil";
const probe = spawnSync(ANVIL, ["--version"], { encoding: "utf8" });
const SKIP = probe.error || probe.status !== 0
  ? `anvil が見つからない（${ANVIL}）。foundry を入れるか ANVIL_BIN を指す`
  : false;
if (SKIP) console.log(`SKIP: ${SKIP}`);

const here = dirname(fileURLToPath(import.meta.url));
const testDir = here;

const OWNER_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const SPENDER_PK = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const WRONG_TOKEN = "0x0000000000000000000000000000000000000001";

const MAINNET_ROWS = oneApprovalChainRows().filter((r) => r.chainId !== 84532);
const NOW = Date.parse("2027-01-02T12:00:00.000Z");
const OWNER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SPENDER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function goodTerms(row, over = {}) {
  return {
    owner: OWNER,
    spender: SPENDER,
    chain_id: row.chainId,
    token: row.asset,
    total_units: "100000",
    expires_at_ms: NOW + 86_400_000,
    purpose: "chains test",
    ...over,
  };
}

test("termsId changes when chain_id changes", () => {
  const baseRow = MAINNET_ROWS.find((r) => r.chainId === 8453);
  const celoRow = MAINNET_ROWS.find((r) => r.chainId === 42220);
  assert.ok(baseRow && celoRow);
  const a = validateTerms(goodTerms(baseRow), NOW, { allowMainnet: true });
  const b = validateTerms(goodTerms(celoRow), NOW, { allowMainnet: true });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.notEqual(termsId(a.terms), termsId(b.terms));
});

for (const row of MAINNET_ROWS) {
  test(`validate: mainnet ${row.chainId} rejected without allowMainnet`, () => {
    const r = validateTerms(goodTerms(row), NOW);
    assert.equal(r.ok, false);
    assert.equal(r.code, "unsupported_chain");
  });

  test(`validate: mainnet ${row.chainId} passes with allowMainnet`, () => {
    const r = validateTerms(goodTerms(row), NOW, { allowMainnet: true });
    assert.equal(r.ok, true);
  });

  test(`validate: mainnet ${row.chainId} rejects wrong token`, () => {
    const r = validateTerms(goodTerms(row, { token: WRONG_TOKEN }), NOW, { allowMainnet: true });
    assert.equal(r.ok, false);
    assert.equal(r.code, "unsupported_token");
  });

  for (const other of MAINNET_ROWS) {
    if (other.chainId === row.chainId) continue;
    test(`validate: chain ${row.chainId} rejects token from ${other.chainId}`, () => {
      const r = validateTerms(goodTerms(row, { token: other.asset }), NOW, { allowMainnet: true });
      assert.equal(r.ok, false);
      assert.equal(r.code, "unsupported_token");
    });
  }

  test(`validate: allowMainnet must be boolean true (${row.chainId})`, () => {
    for (const flag of ["true", 1, undefined]) {
      const r = validateTerms(goodTerms(row), NOW, { allowMainnet: flag });
      assert.equal(r.ok, false);
      assert.equal(r.code, "unsupported_chain");
    }
  });
}

// DOMAIN_SEPARATOR() of each USDC contract, read over public RPCs on 2027-01-02.
const SEPARATORS = {
  84532: "0x71f17a3b2ff373b803d70a5a07c046c1a2bc8e89c09ef722fcb047abe94c9818",
  8453: "0x02fa7265e7c5d81118673727957699e4d68f74cd74b7db77da710fe8a2c7834f",
  42220: "0xb2ce31d2838445fa765a491f550e7c78ac7280ab0f3bc9d6063a86df9c3fb578",
  43114: "0xbbea200329a938bc3438984a49cb0732e66d66d7bd59c127abacc1710e77f7b3",
};

test("the payment to a shop is signed with the domain of the real USDC contract, on every chain", async () => {
  const rows = oneApprovalChainRows();
  assert.deepEqual(rows.map((r) => r.chainId).sort(), Object.keys(SEPARATORS).map(Number).sort());
  const spender = privateKeyToAccount(SPENDER_PK);
  const SHOP = "0x000000000000000000000000000000000000bEEF";
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64");
  for (const row of rows) {
    const domain = { ...row.usdcEip712, chainId: row.chainId, verifyingContract: row.asset };
    assert.equal(domainSeparator({ domain }), SEPARATORS[row.chainId]);
    const now = Date.now();
    const checked = validateTerms(goodTerms(row, { spender: spender.address, expires_at_ms: now + 86_400_000 }), now, { allowMainnet: true });
    assert.equal(checked.ok, true);
    assert.deepEqual(revalidateTerms(checked.terms, now + 1_000), checked);
    let extra = row.usdcEip712;
    const accept = { scheme: "exact", network: row.network, asset: row.asset, payTo: SHOP, amount: "25000", maxTimeoutSeconds: 60 };
    const paid = [];
    const fetch = async (_url, init) => {
      const header = new Headers(init.headers).get("payment-signature");
      if (header === null) return new Response("{}", { status: 402, headers: { "payment-required": b64({ x402Version: 2, accepts: [{ ...accept, extra }] }) } });
      paid.push(JSON.parse(Buffer.from(header, "base64").toString()).payload);
      return new Response("{}", { status: 200, headers: { "payment-response": b64({ success: true, network: row.network, transaction: `0x${"ab".repeat(32)}` }) } });
    };
    const seller = sellerOf({ account: spender, fetch, terms: checked.terms, request: {} });
    assert.equal((await seller.pay({ id: "a", units: 25_000n, pay_to: SHOP, url: "https://shop.example/a" })).state, "settled");
    assert.equal(paid.length, 1);
    const { signature, authorization: a } = paid[0];
    const fields = [["from", "address"], ["to", "address"], ["value", "uint256"], ["validAfter", "uint256"], ["validBefore", "uint256"], ["nonce", "bytes32"]].map(([name, type]) => ({ name, type }));
    const signer = await recoverTypedDataAddress({ domain, types: { TransferWithAuthorization: fields }, primaryType: "TransferWithAuthorization", message: { ...a, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore) }, signature });
    assert.equal(signer, spender.address);
    assert.deepEqual([a.from, a.to, a.value].map((v) => String(v).toLowerCase()), [spender.address, SHOP, "25000"].map((v) => v.toLowerCase()));

    // A shop that names another domain gets no signature.
    extra = { name: "Not USD Coin", version: "0" };
    const refused = await seller.pay({ id: "b", units: 25_000n, pay_to: SHOP, url: "https://shop.example/b" }).catch(() => ({ state: "threw" }));
    assert.notEqual(refused.state, "settled");
    assert.equal(paid.length, 1);
  }
});

const VIEM_CHAIN = { 8453: base, 42220: celo, 43114: avalanche };

const PERMIT2_ABI = parseAbi([
  "struct PermitDetails { address token; uint160 amount; uint48 expiration; uint48 nonce; }",
  "struct PermitSingle { PermitDetails details; address spender; uint256 sigDeadline; }",
  "function permit(address owner, PermitSingle permitSingle, bytes signature)",
  "function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);
const ERC20_ABI = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);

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

function memoryStore() {
  const rows = new Map();
  return {
    read: async (id) => rows.get(id) ?? null,
    compareAndSwap: async (rev, next) => {
      if ((rows.get(next.job.id)?.rev ?? null) !== rev) return false;
      rows.set(next.job.id, next);
      return true;
    },
    others: async (id) => {
      const other = [...rows.values()].filter((r) => r.job.id !== id);
      return { spentUnits: other.reduce((n, r) => n + (r.pull.units ?? 0n), 0n), inFlight: other.some((r) => r.pull.phase === "sent" || r.pay.phase === "sent") };
    },
  };
}

async function runFlowOnAnvil(row, t) {
  const viemChain = VIEM_CHAIN[row.chainId];
  assert.ok(viemChain, `no viem chain for ${row.chainId}`);
  const port = await freePort();
  const anvil = spawn(ANVIL, ["--port", String(port), "--chain-id", String(row.chainId), "--silent"], { stdio: "ignore" });
  t.after(() => {
    try {
      process.kill(anvil.pid, "SIGTERM");
    } catch {}
  });

  const transport = http(`http://127.0.0.1:${port}`);
  const client = createPublicClient({ chain: viemChain, transport, pollingInterval: 50 });
  for (let i = 0; ; i += 1) {
    try {
      await client.getChainId();
      break;
    } catch (e) {
      if (i > 100) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  const bytecode = readFileSync(join(testDir, "one-approval-permit2-bytecode.hex"), "utf8").trim();
  const erc20Bytecode = readFileSync(join(testDir, "mock-erc20-bytecode.hex"), "utf8").trim();
  await client.request({ method: "anvil_setCode", params: [PERMIT2_ADDRESS, `0x${bytecode.replace(/^0x/, "")}`] });
  await client.request({ method: "anvil_setCode", params: [row.asset, `0x${erc20Bytecode.replace(/^0x/, "")}`] });

  const owner = privateKeyToAccount(OWNER_PK);
  const spender = privateKeyToAccount(SPENDER_PK);
  const ownerWallet = createWalletClient({ account: owner, chain: viemChain, transport });
  const spenderWallet = createWalletClient({ account: spender, chain: viemChain, transport });

  const nowMs = Number((await client.getBlock()).timestamp) * 1000;
  const termsRes = validateTerms(
    {
      owner: owner.address,
      spender: spender.address,
      chain_id: row.chainId,
      token: row.asset,
      total_units: "100000",
      expires_at_ms: nowMs + 86_400_000,
      purpose: `anvil chain ${row.chainId}`,
    },
    nowMs,
    { allowMainnet: true },
  );
  assert.equal(termsRes.ok, true);
  const terms = termsRes.terms;
  const price = 25_000n;

  for (const acct of [owner, spender]) {
    await client.request({ method: "anvil_setBalance", params: [acct.address, toHex(10n * 10n ** 18n)] });
  }
  const mintTx = await ownerWallet.writeContract({
    address: row.asset,
    abi: ERC20_ABI,
    functionName: "mint",
    args: [owner.address, 500_000n],
    gas: 200_000n,
  });
  assert.equal((await client.waitForTransactionReceipt({ hash: mintTx })).status, "success");
  const apprTx = await ownerWallet.writeContract({
    address: row.asset,
    abi: ERC20_ABI,
    functionName: "approve",
    args: [PERMIT2_ADDRESS, 500_000n],
    gas: 200_000n,
  });
  assert.equal((await client.waitForTransactionReceipt({ hash: apprTx })).status, "success");

  const [onAmt, onExp, onNonce] = await client.readContract({
    address: PERMIT2_ADDRESS,
    abi: PERMIT2_ABI,
    functionName: "allowance",
    args: [owner.address, row.asset, spender.address],
  });
  const typed = permitTypedData({
    terms,
    nonce: Number(onNonce),
    currentNonce: Number(onNonce),
    highestSignedNonce: -1,
    onchainAmount: onAmt,
    onchainExpirationSec: onExp,
    spentUnits: 0n,
    nowMs,
    sigDeadlineMs: nowMs + 600_000,
  });
  const signature = await owner.signTypedData({
    domain: typed.domain,
    types: typed.types,
    primaryType: "PermitSingle",
    message: typed.message,
  });
  const permitTx = await spenderWallet.writeContract({
    address: PERMIT2_ADDRESS,
    abi: PERMIT2_ABI,
    functionName: "permit",
    args: [owner.address, typed.message, signature],
    gas: 500_000n,
  });
  assert.equal((await client.waitForTransactionReceipt({ hash: permitTx })).status, "success");

  const balance = (who) =>
    client.readContract({ address: row.asset, abi: ERC20_ABI, functionName: "balanceOf", args: [who] });

  const sent = [];
  const store = memoryStore();
  const TRANSFER = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
  const same = (x, y) => x.toLowerCase() === y.toLowerCase();
  const read = (address, abi, functionName, args) => client.readContract({ address, abi, functionName, args });
  const chain = {
    async readAllowances() {
      const [amount, expiration] = await read(PERMIT2_ADDRESS, PERMIT2_ABI, "allowance", [terms.owner, terms.token, terms.spender]);
      return { permit2Amount: amount, permit2ExpirationSec: BigInt(expiration), erc20AllowanceToPermit2: await read(terms.token, ERC20_ABI, "allowance", [terms.owner, PERMIT2_ADDRESS]), ownerBalance: await balance(terms.owner) };
    },
    async send(call) {
      assert.ok(same(call.from, spender.address));
      const hash = await spenderWallet.sendTransaction({ to: call.to, data: call.data, gas: 500_000n });
      sent.push(call.to);
      await client.waitForTransactionReceipt({ hash });
      return hash;
    },
    receiptOf: async (tx) => (await client.getTransactionReceipt({ hash: tx })).status,
    async movedUnits(tx, move) {
      const { logs } = await client.getTransactionReceipt({ hash: tx });
      return parseEventLogs({ abi: TRANSFER, logs }).filter((l) => same(l.address, move.token) && same(l.args.from, move.from) && same(l.args.to, move.to)).reduce((n, l) => n + l.args.value, 0n);
    },
  };
  let refuse = false;
  const seller = {
    async pay(job) {
      if (refuse) return { state: "rejected_before_send" };
      const hash = await spenderWallet.writeContract({ address: row.asset, abi: ERC20_ABI, functionName: "transfer", args: [job.pay_to, job.units], gas: 200_000n });
      await client.waitForTransactionReceipt({ hash });
      return { state: "settled", ref: hash };
    },
  };
  const SHOP = "0x000000000000000000000000000000000000dEaD";
  const run = async (id, units) => {
    for (let i = 0; ; i++) {
      const r = await runOneStep({ store, chain, seller, terms, job: { id, units, pay_to: SHOP, url: "https://shop.example/a" } }, { nowMs });
      const waiting = r.ok && r.did.startsWith("sent_");
      if (!r.ok || (!waiting && !["pull", "pay", "return_to_owner"].includes(r.next.step))) return r;
      assert.ok(i < 10);
    }
  };

  const bought = await run("a", price);
  assert.equal(bought.next?.step, "done", JSON.stringify(bought.reason));
  assert.deepEqual([await balance(owner.address), await balance(spender.address), await balance(SHOP)], [475_000n, 0n, price]);
  assert.equal(sent.length, 1);

  assert.deepEqual(await run("b", 75_001n), { ok: false, reason: "over_terms_budget" });
  assert.equal(sent.length, 1);

  refuse = true;
  const refused = await run("c", price);
  assert.equal(refused.next?.step, "done", JSON.stringify(refused.reason));
  assert.deepEqual([await balance(owner.address), await balance(spender.address), await balance(SHOP)], [475_000n, 0n, price]);
  assert.equal(sent.length, 3);

  for (let i = 0; ; i++) {
    const [amount, , nonce] = await read(PERMIT2_ADDRESS, PERMIT2_ABI, "allowance", [owner.address, row.asset, spender.address]);
    const step = nextRevokeStep({ terms, currentNonce: nonce, highestSignedNonce: Number(onNonce), onchainAmount: amount });
    if (step.kind === "done") break;
    assert.ok(i < 3 && step.call, JSON.stringify(step.kind));
    const hash = await ownerWallet.sendTransaction({ to: step.call.to, data: step.call.data, gas: 500_000n });
    assert.equal((await client.waitForTransactionReceipt({ hash })).status, "success");
  }
  assert.deepEqual(await run("d", price), { ok: false, reason: "permit2_not_live" });
  assert.equal(sent.length, 3);
}

for (const row of MAINNET_ROWS) {
  test(`one-approval flow on anvil chain ${row.chainId}`, { skip: SKIP, timeout: 180_000 }, async (t) => {
    await runFlowOnAnvil(row, t);
  });
}

test("Base permit signed on Celo anvil is rejected by Permit2", { skip: SKIP, timeout: 120_000 }, async (t) => {
  const baseRow = MAINNET_ROWS.find((r) => r.chainId === 8453);
  const celoRow = MAINNET_ROWS.find((r) => r.chainId === 42220);
  assert.ok(baseRow && celoRow);

  const port = await freePort();
  const anvil = spawn(ANVIL, ["--port", String(port), "--chain-id", String(celoRow.chainId), "--silent"], { stdio: "ignore" });
  t.after(() => {
    try {
      process.kill(anvil.pid, "SIGTERM");
    } catch {}
  });

  const transport = http(`http://127.0.0.1:${port}`);
  const client = createPublicClient({ chain: celo, transport, pollingInterval: 50 });
  for (let i = 0; ; i += 1) {
    try {
      await client.getChainId();
      break;
    } catch (e) {
      if (i > 100) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  const bytecode = readFileSync(join(testDir, "one-approval-permit2-bytecode.hex"), "utf8").trim();
  const erc20Bytecode = readFileSync(join(testDir, "mock-erc20-bytecode.hex"), "utf8").trim();
  await client.request({ method: "anvil_setCode", params: [PERMIT2_ADDRESS, `0x${bytecode.replace(/^0x/, "")}`] });
  await client.request({ method: "anvil_setCode", params: [celoRow.asset, `0x${erc20Bytecode.replace(/^0x/, "")}`] });

  const owner = privateKeyToAccount(OWNER_PK);
  const spender = privateKeyToAccount(SPENDER_PK);
  const ownerWallet = createWalletClient({ account: owner, chain: celo, transport });
  const spenderWallet = createWalletClient({ account: spender, chain: celo, transport });

  const nowMs = Number((await client.getBlock()).timestamp) * 1000;
  const termsRes = validateTerms(
    {
      owner: owner.address,
      spender: spender.address,
      chain_id: baseRow.chainId,
      token: baseRow.asset,
      total_units: "100000",
      expires_at_ms: nowMs + 86_400_000,
      purpose: "cross-chain permit",
    },
    nowMs,
    { allowMainnet: true },
  );
  assert.equal(termsRes.ok, true);
  const terms = termsRes.terms;

  await ownerWallet.writeContract({
    address: celoRow.asset,
    abi: ERC20_ABI,
    functionName: "mint",
    args: [owner.address, 500_000n],
    gas: 200_000n,
  });
  await ownerWallet.writeContract({
    address: celoRow.asset,
    abi: ERC20_ABI,
    functionName: "approve",
    args: [PERMIT2_ADDRESS, 500_000n],
    gas: 200_000n,
  });

  const [, , onNonce] = await client.readContract({
    address: PERMIT2_ADDRESS,
    abi: PERMIT2_ABI,
    functionName: "allowance",
    args: [owner.address, celoRow.asset, spender.address],
  });
  const typed = permitTypedData({
    terms,
    nonce: Number(onNonce),
    currentNonce: Number(onNonce),
    highestSignedNonce: -1,
    onchainAmount: 0n,
    onchainExpirationSec: 0n,
    spentUnits: 0n,
    nowMs,
    sigDeadlineMs: nowMs + 600_000,
  });
  const signature = await owner.signTypedData({
    domain: typed.domain,
    types: typed.types,
    primaryType: "PermitSingle",
    message: typed.message,
  });
  const permitHash = await spenderWallet.writeContract({
    address: PERMIT2_ADDRESS,
    abi: PERMIT2_ABI,
    functionName: "permit",
    args: [owner.address, typed.message, signature],
    gas: 500_000n,
  });
  const permitReceipt = await client.waitForTransactionReceipt({ hash: permitHash });
  assert.equal(permitReceipt.status, "reverted");
  for (const token of [celoRow.asset, baseRow.asset]) {
    const [amount] = await client.readContract({ address: PERMIT2_ADDRESS, abi: PERMIT2_ABI, functionName: "allowance", args: [owner.address, token, spender.address] });
    assert.equal(amount, 0n);
  }
});
