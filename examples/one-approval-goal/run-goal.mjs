// One signature for a purpose, a total and a deadline. Then shop after shop until one delivers, inside that total.
// It runs on a local anvil with public test keys and test tokens, and prints one line of JSON for each step.
//
//   npm ci --prefix packages/sdk
//   npm run build --prefix packages/sdk
//   node examples/one-approval-goal/run-goal.mjs
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { CHAIN_PROFILES } from "../../packages/sdk/dist/chain-profile.js";
import { chainOf } from "../../packages/sdk/dist/one-approval/chain-viem.js";
import { PERMIT2_ADDRESS } from "../../packages/sdk/dist/one-approval/constants.js";
import { goalFileStore, networkForTerms, runGoalStep } from "../../packages/sdk/dist/one-approval/goal-run.js";
import { permitTypedData } from "../../packages/sdk/dist/one-approval/permit-typed-data.js";
import { nextRevokeStep } from "../../packages/sdk/dist/one-approval/revoke-calls.js";
import { runOneStep } from "../../packages/sdk/dist/one-approval/run.js";
import { sellerOf } from "../../packages/sdk/dist/one-approval/seller-x402.js";
import { fileStore } from "../../packages/sdk/dist/one-approval/store-file.js";
import { termsId, validateTerms } from "../../packages/sdk/dist/one-approval/terms.js";
import { purchaseSheet } from "../../packages/sdk/dist/purchase-sheet/sheet.js";

// viem comes with the SDK in this repository, so nothing else has to be installed.
const fromSdk = createRequire(new URL("../../packages/sdk/package.json", import.meta.url));
const { createPublicClient, createWalletClient, http, parseAbi, toHex } = fromSdk("viem");
const { privateKeyToAccount } = fromSdk("viem/accounts");
const { baseSepolia } = fromSdk("viem/chains");

const say = (step, more = {}) => console.log(JSON.stringify({ step, ...more }, (_k, v) => (typeof v === "bigint" ? String(v) : v)));
const { ONE_APPROVAL_GOAL_DIR: givenDir, ONE_APPROVAL_GOAL_RPC: givenRpc, ONE_APPROVAL_GOAL_KILL: killAt } = process.env;
/** For the test: the process ends here, as in a power cut. */
const powerCut = (at) => { if (killAt === at) process.kill(process.pid, "SIGKILL"); };

const PROFILE = CHAIN_PROFILES["base-sepolia"];
const USDC = PROFILE.asset;
const PRICE = 10_000n;
const TOTAL = 40_000n;
const MINTED = 500_000n;
// Two of the public test keys of anvil.
const OWNER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const AGENT = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const ERC20 = parseAbi(["function mint(address,uint256)", "function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)"]);
const PERMIT2 = parseAbi([
  "struct PermitDetails { address token; uint160 amount; uint48 expiration; uint48 nonce; }",
  "struct PermitSingle { PermitDetails details; address spender; uint256 sigDeadline; }",
  "function permit(address owner, PermitSingle permitSingle, bytes signature)",
  "function allowance(address,address,address) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);

const dir = givenDir ?? mkdtempSync(join(tmpdir(), "one-approval-goal-"));
let anvil = null;
process.on("exit", () => {
  anvil?.kill("SIGKILL");
  if (!givenDir) rmSync(dir, { recursive: true, force: true });
});

// ---- A local chain ----

let rpc = givenRpc;
if (!rpc) {
  const free = net.createServer().listen(0, "127.0.0.1");
  await once(free, "listening");
  const { port } = free.address();
  free.close();
  anvil = spawn(process.env.ANVIL_BIN ?? "anvil", ["--port", String(port), "--chain-id", String(PROFILE.chainId), "--silent"], { stdio: "ignore" });
  rpc = `http://127.0.0.1:${port}`;
}
const transport = http(rpc);
const client = createPublicClient({ chain: baseSepolia, transport, pollingInterval: 50, cacheTime: 0 });
for (let i = 0; ; i++) {
  try { if ((await client.getChainId()) === PROFILE.chainId) break; } catch (e) { if (i > 200) throw e; }
  await wait(50);
}
const ownerWallet = createWalletClient({ account: OWNER, chain: baseSepolia, transport });
const agentWallet = createWalletClient({ account: AGENT, chain: baseSepolia, transport });
const sent = async (hash) => {
  if ((await client.waitForTransactionReceipt({ hash })).status !== "success") throw new Error("a transaction reverted");
  return hash;
};
const write = async (wallet, address, abi, functionName, args) => sent(await wallet.writeContract({ address, abi, functionName, args, gas: 500_000n }));
const balanceOf = (who) => client.readContract({ address: USDC, abi: ERC20, functionName: "balanceOf", args: [who] });
const allowance = async () => {
  const [amount, , nonce] = await client.readContract({ address: PERMIT2_ADDRESS, abi: PERMIT2, functionName: "allowance", args: [OWNER.address, USDC, AGENT.address] });
  return { amount, nonce };
};

// ---- One signature ----

mkdirSync(join(dir, "answers"), { recursive: true });
const endFile = join(dir, "end.json");
const readyFile = join(dir, "ready.json");
const start = Date.now();
// The deadline is written first: after a crash the same approval goes on, never a second one.
if (!existsSync(endFile)) writeFileSync(endFile, JSON.stringify(Math.floor(start / 1000) * 1000 + 86_400_000));
const expires_at_ms = JSON.parse(readFileSync(endFile, "utf8"));
const checked = validateTerms({ owner: OWNER.address, spender: AGENT.address, chain_id: PROFILE.chainId, token: USDC, total_units: String(TOTAL), expires_at_ms, purpose: "Get tomorrow's forecast" }, start);
if (!checked.ok) throw new Error(checked.code);
const { terms } = checked;
if (!existsSync(readyFile)) {
  const code = (f) => `0x${readFileSync(new URL(`../../packages/sdk/test/${f}`, import.meta.url), "utf8").trim().replace(/^0x/, "")}`;
  await client.request({ method: "anvil_setCode", params: [PERMIT2_ADDRESS, code("one-approval-permit2-bytecode.hex")] });
  await client.request({ method: "anvil_setCode", params: [USDC, code("mock-erc20-bytecode.hex")] });
  for (const a of [OWNER, AGENT]) await client.request({ method: "anvil_setBalance", params: [a.address, toHex(10n ** 19n)] });
  if ((await balanceOf(OWNER.address)) === 0n) await write(ownerWallet, USDC, ERC20, "mint", [OWNER.address, MINTED]);
  await write(ownerWallet, USDC, ERC20, "approve", [PERMIT2_ADDRESS, MINTED]);
  if ((await allowance()).nonce === 0) {
    const typed = permitTypedData({ terms, nonce: 0, currentNonce: 0, highestSignedNonce: -1, onchainAmount: 0n, onchainExpirationSec: 0, spentUnits: 0n, nowMs: start, sigDeadlineMs: start + 600_000 });
    const signature = await OWNER.signTypedData({ ...typed, primaryType: "PermitSingle" });
    await write(agentWallet, PERMIT2_ADDRESS, PERMIT2, "permit", [OWNER.address, typed.message, signature]);
  }
  powerCut("the owner has signed");
  writeFileSync(readyFile, "{}");
  say("signed", { purpose: terms.purpose, total_units: terms.total_units, expires_at_ms, signatures: 1 });
} else say("resumed");

// ---- Three shops. They answer in this process, and the money moves on the local chain. ----

const SHOPS = {
  "shop1.example.com": { payTo: `0x${"c1".repeat(20)}`, refuses: true },
  "shop2.example.com": { payTo: `0x${"c2".repeat(20)}`, body: "" },
  "shop3.example.com": { payTo: `0x${"c3".repeat(20)}`, body: JSON.stringify({ day: "tomorrow", high_f: 41 }) },
};
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64");
const offeredAt = new Map();
const shopFetch = async (url, init) => {
  const shop = SHOPS[new URL(url).hostname];
  const signed = new Headers(init?.headers).get("payment-signature");
  if (signed === null) {
    offeredAt.set(url, Date.now());
    const accepts = [{ scheme: "exact", network: PROFILE.network, asset: USDC, amount: String(PRICE), payTo: shop.payTo, maxTimeoutSeconds: 120, extra: { name: "USDC", version: "2" } }];
    return shop.refuses ? new Response("", { status: 403 }) : new Response("{}", { status: 402, headers: { "payment-required": b64({ x402Version: 2, accepts }) } });
  }
  const { to, value } = JSON.parse(Buffer.from(signed, "base64").toString("utf8")).payload.authorization;
  if (shop.refuses || to !== shop.payTo || BigInt(value) !== PRICE) return new Response("", { status: 403 });
  // The test token has no transfer by signature, so the amount that was signed moves with a plain transfer.
  const transaction = await write(agentWallet, USDC, ERC20, "transfer", [to, BigInt(value)]);
  powerCut(`${new URL(url).hostname} took the money`);
  return new Response(shop.body, { status: 200, headers: { "payment-response": b64({ success: true, transaction, network: PROFILE.network, payer: AGENT.address }) } });
};

/** Each paid answer, judged once and kept: this example takes a JSON body with `high_f` as the forecast. */
const answerFile = (jobId) => join(dir, "answers", `${createHash("sha256").update(jobId).digest("hex")}.json`);
const readAnswer = (jobId) => (existsSync(answerFile(jobId)) ? JSON.parse(readFileSync(answerFile(jobId), "utf8")) : null);
const onAnswer = async (job, response) => {
  const body = Buffer.from(await response.arrayBuffer());
  let state = "not_delivered";
  try { if (Number.isFinite(JSON.parse(body.toString("utf8")).high_f)) state = "delivered"; } catch { /* Not a forecast. */ }
  const answer = { status: response.status, sha256: createHash("sha256").update(body).digest("hex"), bytes: body.length, at_ms: Date.now() };
  writeFileSync(answerFile(job.id), JSON.stringify({ state, offered_at_ms: offeredAt.get(job.url), answer }));
};

// ---- Step by step until it is done, or a person is asked ----

const id = termsId(terms);
const network = networkForTerms(terms);
const goal = { id: "forecast", network, token: USDC, total_units: String(TOTAL), max_per_call_units: String(PRICE), max_attempts: 3, deadline_ms: expires_at_ms };
const jobStore = fileStore({ folder: join(dir, "jobs"), termsId: id });
const chain = chainOf({ publicClient: client, walletClient: agentWallet, terms, confirmations: 1n });
const seller = sellerOf({ account: AGENT, terms, request: { method: "GET" }, fetch: shopFetch, onAnswer });
const input = {
  terms, goal, jobStore, chain, seller,
  goalStore: goalFileStore({ folder: join(dir, "goals"), termsId: id }),
  delivery: { read: async (jobId) => readAnswer(jobId) },
  candidates: async () => Object.entries(SHOPS).map(([host, { payTo }]) => ({ id: host, url: `https://${host}/forecast`, pay_to: payTo, network, token: USDC, price_units: String(PRICE), refundable: false, verdict: "ALLOW" })),
};
let end;
for (;;) {
  end = await runGoalStep(input, { nowMs: Date.now() });
  const at = end.ok ? end.record?.attempts.at(-1) : undefined;
  const job = at ? await jobStore.read(at.job_id) : null;
  say("goal", { shop: at?.candidate_id, pull: job?.pull.phase, pay: job?.pay.phase, returned: job?.returned.phase, ...(end.ok ? { did: end.did, next: end.next } : { stopped: end.reason }) });
  if (job?.pay.phase === "settled") powerCut(`${at.candidate_id} is paid`);
  if (job?.pull.phase === "confirmed" && job.pay.phase === "none") powerCut(`${at.candidate_id} money is pulled`);
  if (!end.ok || !["continue", "wait"].includes(end.next.next)) break;
  if (end.next.next === "wait") await wait(50);
}

// ---- What the chain says ----

const [owner, agent, ...shops] = await Promise.all([OWNER.address, AGENT.address, ...Object.values(SHOPS).map((s) => s.payTo)].map(balanceOf));
const payments = Object.fromEntries(Object.keys(SHOPS).map((host, i) => [host, Number(shops[i] / PRICE)]));
const atShops = shops.reduce((a, b) => a + b, 0n);
say("balances", { owner, agent, shops: atShops, payments });
if (!end.ok) process.exit(1);
if (end.next.next !== "done") process.exit(end.next.next === "ask_human" ? 3 : 1);
const match = atShops === BigInt(end.next.spent_units) && agent === 0n && owner === MINTED - atShops;
say("balances_match_the_goal", { match });

// ---- The owner takes the permission back ----

for (;;) {
  const now = await allowance();
  const next = nextRevokeStep({ terms, currentNonce: now.nonce, onchainAmount: now.amount, highestSignedNonce: 0 });
  say("revoke", { kind: next.kind, why: next.why });
  if (next.kind !== "call") break;
  await sent(await ownerWallet.sendTransaction({ to: next.call.to, data: next.call.data, gas: 500_000n }));
}
const last = Object.values(SHOPS).at(-1);
const after = await runOneStep({ store: jobStore, chain, seller, terms, job: { id: "after", units: PRICE, pay_to: last.payTo, url: "https://shop3.example.com/forecast" } }, { nowMs: Date.now() });
// The same pull, sent to the contract without the checks of the runner.
const PULL = parseAbi(["function transferFrom(address from, address to, uint160 amount, address token)"]);
const forced = await client.simulateContract({ account: AGENT, address: PERMIT2_ADDRESS, abi: PULL, functionName: "transferFrom", args: [OWNER.address, AGENT.address, PRICE, USDC] }).then(() => "allowed", (e) => {
  if (e.walk?.((cause) => cause.name === "ContractFunctionRevertedError") instanceof Error) return "refused";
  throw e;
});
const refused = forced === "refused" && !after.ok && after.reason === "permit2_not_live" && (await balanceOf(OWNER.address)) === owner;
say("pull_after_revoke", { refused, runner: after.ok ? after.next : after.reason, contract: forced });

// ---- The purchase on one sheet ----

const won = end.record.attempts.find((a) => a.candidate_id === end.next.candidate_id);
const { pay } = await jobStore.read(won.job_id);
const { offered_at_ms, answer } = readAnswer(won.job_id);
const receipt = await client.getTransactionReceipt({ hash: pay.ref });
const { timestamp } = await client.getBlock({ blockNumber: receipt.blockNumber });
const sheet = purchaseSheet({
  offer: { url: won.url, method: "GET", network: PROFILE.network, asset: USDC, pay_to: won.pay_to, amount: won.price_units, at_ms: offered_at_ms },
  decision: null,
  approval: null,
  payment: { network: PROFILE.network, tx: pay.ref, asset: USDC, from: AGENT.address, to: won.pay_to, amount: won.price_units, at_ms: Number(timestamp) * 1000, final: true },
  answer,
  delivery_proof: null,
  refund: "none",
});
say("purchase_sheet", sheet.ok ? { outcome: sheet.sheet.outcome, paid_units: sheet.sheet.paid_units, sheet_sha256: sheet.sheet.sheet_sha256 } : { problems: sheet.problems });
process.exit(match && refused && sheet.ok && sheet.sheet.outcome === "delivered" ? 0 : 1);
