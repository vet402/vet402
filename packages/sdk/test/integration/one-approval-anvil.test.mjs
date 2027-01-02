import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";
import { createPublicClient, createWalletClient, http, parseAbi, parseEventLogs, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { validateTerms } from "../../dist/one-approval/terms.js";
import { permitTypedData } from "../../dist/one-approval/permit-typed-data.js";
import { nextRevokeStep } from "../../dist/one-approval/revoke-calls.js";
import { runOneStep } from "../../dist/one-approval/run.js";
import { PERMIT2_ADDRESS, BASE_SEPOLIA_CHAIN_ID, BASE_SEPOLIA_USDC } from "../../dist/one-approval/constants.js";

const ANVIL = process.env.ANVIL_BIN ?? "anvil";
const probe = spawnSync(ANVIL, ["--version"], { encoding: "utf8" });
const SKIP = probe.error || probe.status !== 0
  ? `anvil が見つからない（${ANVIL}）。foundry を入れるか ANVIL_BIN を指す`
  : false;
if (SKIP) console.log(`SKIP: ${SKIP}`);

const here = dirname(fileURLToPath(import.meta.url));
const testDir = join(here, "..");

const OWNER_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const SPENDER_PK = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";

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

test("one-approval run on local anvil (pull, pay, return)", { skip: SKIP, timeout: 180_000 }, async (t) => {
  const port = await freePort();
  const anvil = spawn(ANVIL, ["--port", String(port), "--chain-id", String(BASE_SEPOLIA_CHAIN_ID), "--silent"], {
    stdio: "ignore",
  });
  t.after(() => {
    try {
      process.kill(anvil.pid, "SIGTERM");
    } catch {}
  });

  const transport = http(`http://127.0.0.1:${port}`);
  const client = createPublicClient({ chain: baseSepolia, transport, pollingInterval: 50 });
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
  await client.request({ method: "anvil_setCode", params: [BASE_SEPOLIA_USDC, `0x${erc20Bytecode.replace(/^0x/, "")}`] });

  const owner = privateKeyToAccount(OWNER_PK);
  const spender = privateKeyToAccount(SPENDER_PK);
  const ownerWallet = createWalletClient({ account: owner, chain: baseSepolia, transport });
  const spenderWallet = createWalletClient({ account: spender, chain: baseSepolia, transport });

  const nowMs = Number((await client.getBlock()).timestamp) * 1000;
  const termsRes = validateTerms(
    {
      owner: owner.address,
      spender: spender.address,
      chain_id: BASE_SEPOLIA_CHAIN_ID,
      token: BASE_SEPOLIA_USDC,
      total_units: "100000",
      expires_at_ms: nowMs + 86_400_000,
      purpose: "anvil one step",
    },
    nowMs,
  );
  assert.equal(termsRes.ok, true);
  const terms = termsRes.terms;
  const price = 25_000n;

  for (const acct of [owner, spender]) {
    await client.request({ method: "anvil_setBalance", params: [acct.address, toHex(10n * 10n ** 18n)] });
  }
  const mintTx = await ownerWallet.writeContract({
    address: BASE_SEPOLIA_USDC,
    abi: ERC20_ABI,
    functionName: "mint",
    args: [owner.address, 500_000n],
    gas: 200_000n,
  });
  assert.equal((await client.waitForTransactionReceipt({ hash: mintTx })).status, "success");
  const apprTx = await ownerWallet.writeContract({
    address: BASE_SEPOLIA_USDC,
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
    args: [owner.address, BASE_SEPOLIA_USDC, spender.address],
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
    client.readContract({ address: BASE_SEPOLIA_USDC, abi: ERC20_ABI, functionName: "balanceOf", args: [who] });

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
      const hash = await spenderWallet.writeContract({ address: BASE_SEPOLIA_USDC, abi: ERC20_ABI, functionName: "transfer", args: [job.pay_to, job.units], gas: 200_000n });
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

  // Pulled, paid, done.
  const bought = await run("a", price);
  assert.equal(bought.next?.step, "done", JSON.stringify(bought.reason));
  assert.deepEqual([await balance(owner.address), await balance(spender.address), await balance(SHOP)], [475_000n, 0n, price]);
  assert.equal(sent.length, 1);

  // Over what is left of the 100,000.
  assert.deepEqual(await run("b", 75_001n), { ok: false, reason: "over_terms_budget" });
  assert.equal(sent.length, 1);

  // Refused before it was sent: the money is back with the owner.
  refuse = true;
  const refused = await run("c", price);
  assert.equal(refused.next?.step, "done", JSON.stringify(refused.reason));
  assert.deepEqual([await balance(owner.address), await balance(spender.address), await balance(SHOP)], [475_000n, 0n, price]);
  assert.equal(sent.length, 3);

  // After the owner revoked it, nothing is pulled.
  for (let i = 0; ; i++) {
    const [amount, , nonce] = await read(PERMIT2_ADDRESS, PERMIT2_ABI, "allowance", [owner.address, BASE_SEPOLIA_USDC, spender.address]);
    const step = nextRevokeStep({ terms, currentNonce: nonce, highestSignedNonce: Number(onNonce), onchainAmount: amount });
    if (step.kind === "done") break;
    assert.ok(i < 3 && step.call, JSON.stringify(step.kind));
    const hash = await ownerWallet.sendTransaction({ to: step.call.to, data: step.call.data, gas: 500_000n });
    assert.equal((await client.waitForTransactionReceipt({ hash })).status, "success");
  }
  assert.deepEqual(await run("d", price), { ok: false, reason: "permit2_not_live" });
  assert.equal(sent.length, 3);
});
