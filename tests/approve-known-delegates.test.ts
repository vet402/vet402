// 承認ページで通す EIP-7702 の委任先の表と、USDC に聞いた答えの読み分け（2026-12-23）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeErrorResult, getAddress, parseAbi, type Hex } from "viem";
import { KNOWN_DELEGATES, isKnownDelegate } from "../src/lib/approve/known-delegates";
import { checkApprovalWallet, delegateOf } from "../src/lib/approve/wallet-code";
import { readUsdcAnswer, revertReason } from "../src/lib/approve/usdc-accepts";
import { BASE_USDC } from "../src/lib/observatory/x402-payer";

const EOA = "0x1111111111111111111111111111111111111111";
const code = (address: string) => `0xef0100${address.slice(2)}`;

test("the list holds the one delegate MetaMask publishes for Base, with its sources and the date they were read", () => {
  assert.deepEqual(KNOWN_DELEGATES.map((d) => d.address), ["0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B"]);
  for (const d of KNOWN_DELEGATES) {
    assert.equal(getAddress(d.address), d.address);
    assert.ok(d.sources.some((s) => s.startsWith("https://github.com/MetaMask/")));
    assert.match(d.readOn, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(d.baseCodeKeccak256, /^0x[0-9a-f]{64}$/);
  }
});

test("only the exact address passes, in any letter case, and the answer says the account is delegated", async () => {
  const known = KNOWN_DELEGATES[0]!.address;
  for (const c of [code(known), code(known).toLowerCase(), `0xEF0100${known.slice(2).toUpperCase()}`]) {
    assert.deepEqual(await checkApprovalWallet(EOA, async () => c), { ok: true, delegated: true }, c);
    assert.equal(delegateOf(c), known);
  }
  assert.deepEqual(await checkApprovalWallet(EOA, async () => undefined), { ok: true, delegated: false });
  const near = `${known.slice(0, -1)}C`;
  assert.equal(isKnownDelegate(near), false);
  // 1文字違い、後ろに余り、短い、委任でなくコードの中にアドレスがあるだけ。
  for (const [c, want] of [
    [code(near), "eip7702_delegated_wallet"],
    [`${code(known)}00`, "contract_wallet"],
    [code(known).slice(0, -2), "contract_wallet"],
    [`0x363d3d373d3d3d363d73${known.slice(2)}5af43d82803e903d91602b57fd5bf3`, "contract_wallet"],
  ] as const) {
    const r = await checkApprovalWallet(EOA, async () => c);
    assert.equal(!r.ok && r.code, want, c);
  }
});

const AUTH = { from: EOA, to: EOA, value: "10000", validAfter: "1", validBefore: "2", nonce: `0x${"ab".repeat(32)}` };
const SIG = `0x${"11".repeat(64)}1b` as Hex;
const data = (reason: string) => encodeErrorResult({ abi: parseAbi(["error Error(string)"]), args: [reason] });

test("USDC's answer: accepted, short of balance, refused and unreadable are told apart", async () => {
  const ask = (answer: () => unknown) => readUsdcAnswer(AUTH as never, SIG, { request: async () => answer() });
  const fail = (e: object) => () => {
    throw Object.assign(new Error("x"), e);
  };
  assert.equal(await ask(() => "0x"), "accepted");
  assert.equal(await ask(fail({ cause: { code: 3, data: data("ERC20: transfer amount exceeds balance") } })), "short");
  assert.equal(await ask(fail({ cause: { code: 3, data: data("FiatTokenV2: invalid signature") } })), "refused");
  assert.equal(await ask(fail({ details: "execution reverted: Blacklistable: account is blacklisted" })), "refused");
  assert.equal(await ask(fail({ message: "execution reverted" })), "refused");
  for (const answer of [null, undefined, "", "0x01", {}]) assert.equal(await ask(() => answer), "unreadable", String(answer));
  for (const e of [{ message: "fetch failed" }, { code: -32603, message: "internal error" }, { status: 429, message: "rate limited" }]) assert.equal(await ask(fail(e)), "unreadable", e.message);
  assert.equal(revertReason("text"), null);
});

test("the question goes to USDC on Base as a read at the latest block, with no value and no key", async () => {
  const seen: { method: string; params: unknown[] }[] = [];
  await readUsdcAnswer(AUTH as never, SIG, { request: async (a) => (seen.push(a), "0x") });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.method, "eth_call");
  const [tx, block, extra] = seen[0]!.params as [{ to: string; data: string; value?: string }, string, unknown];
  assert.equal(tx.to, BASE_USDC);
  assert.ok(tx.data.startsWith("0xe3ee160e"));
  assert.equal(tx.value, undefined);
  assert.equal(block, "latest");
  assert.equal(extra, undefined, "a state override would make the answer meaningless");
});
