// 承認の口（handleApprovalSign）が、署名を受けずに止める2つの場合（2026-12-23・#576 の残り）。DB は代役で、書き込みを数える。
//   1. 委任のある財布で、USDC に聞けなかった（読めない・投げた・答えが来ない・聞く口が無い）→ 503。承認は開いたまま。
//   2. v だけが違う署名（r と s は本物）→ 別の人の署名になるので 400。USDC にも聞かない。
// Run: env -u DATABASE_URL npx tsx --test tests/approve-sign-refusals-1223.test.ts
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { handleApprovalSign, type ApprovalSignDeps } from "../src/lib/approve/handle-sign";
import { KNOWN_DELEGATES } from "../src/lib/approve/known-delegates";
import { newActionToken, newEip3009Nonce } from "../src/lib/approve/secrets";
import { buildApprovalTypedData } from "../src/lib/approve/typed-data";
import { BASE_USDC } from "../src/lib/observatory/x402-payer";

const PAY_TO = "0x1111111111111111111111111111111111111111";
const DELEGATED = `0xef0100${KNOWN_DELEGATES[0]!.address.slice(2)}`;

async function pendingApproval() {
  const owner = privateKeyToAccount(generatePrivateKey());
  const { token, sha256Hex } = newActionToken();
  const nonce = newEip3009Nonce();
  const row = {
    id: "a1", status: "pending", network: "eip155:8453", asset: BASE_USDC, amount: "10000", payTo: PAY_TO, method: "GET",
    listingUrl: "https://api.example.org/x", actionTokenSha256: sha256Hex, eip3009Nonce: nonce, x402Version: 2, resource: null,
    accepted: { scheme: "exact", network: "eip155:8453", amount: "10000", asset: BASE_USDC, payTo: PAY_TO, maxTimeoutSeconds: 60 },
    expiresAt: new Date(Date.now() + 600_000), approvedAt: null, headerClearAt: null, paymentHeaderValue: null,
  };
  const writes: Record<string, unknown>[] = [];
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [row] }) }) }),
    update: () => ({ set: (v: Record<string, unknown>) => ({ where: () => ({ returning: async () => (writes.push(v), [{ id: "a1" }]) }) }) }),
  } as never;
  const data = buildApprovalTypedData({ from: owner.address, payTo: PAY_TO, amount: "10000", nonce, serverTimeSec: Math.floor(Date.now() / 1000) });
  const { types, ...rest } = data;
  const signature = await owner.signTypedData({ ...rest, types: { TransferWithAuthorization: types.TransferWithAuthorization } } as never);
  const sign = (sig: string, deps: ApprovalSignDeps) => handleApprovalSign(db, "a1", { signature: sig, authorization: data.message, action_token: token }, deps);
  return { sign, signature, writes };
}

const delegated = async () => DELEGATED as `0x${string}`;
const plain = async () => undefined;

for (const [name, readUsdcAnswer] of [
  ["answers unreadable", async () => "unreadable" as const],
  ["throws", async () => { throw new Error("rpc down"); }],
  ["is not wired", undefined],
] as [string, ApprovalSignDeps["readUsdcAnswer"]][]) {
  test(`delegated wallet, the question to USDC ${name}: 503, nothing is written, and the same approval still works`, async () => {
    const a = await pendingApproval();
    assert.deepEqual(await a.sign(a.signature, { readWalletCode: delegated, readUsdcAnswer }), { status: 503, code: "signature_check_unavailable" });
    assert.deepEqual(a.writes, []);
    assert.deepEqual(await a.sign(a.signature, { readWalletCode: delegated, readUsdcAnswer: async () => "accepted" }), { status: 200, code: "approved" });
    assert.equal(a.writes.length, 1);
  });
}

test("delegated wallet, USDC never answers: 503 after the 6 second budget, nothing is written", async () => {
  const a = await pendingApproval();
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let asked!: () => void;
    const wasAsked = new Promise<void>((resolve) => (asked = resolve));
    const out = a.sign(a.signature, { readWalletCode: delegated, readUsdcAnswer: () => (asked(), new Promise(() => {})) });
    await wasAsked;
    await Promise.resolve();
    mock.timers.tick(6_000);
    assert.deepEqual(await out, { status: 503, code: "signature_check_unavailable" });
    assert.deepEqual(a.writes, []);
  } finally {
    mock.timers.reset();
  }
});

for (const [name, readWalletCode] of [["a plain account", plain], ["a delegated account", delegated]] as [string, ApprovalSignDeps["readWalletCode"]][]) {
  test(`${name}: a signature that differs only in v is refused before USDC is asked`, async () => {
    const a = await pendingApproval();
    let asked = 0;
    const deps: ApprovalSignDeps = { readWalletCode, readUsdcAnswer: async () => (asked++, "accepted") };
    const v = Number.parseInt(a.signature.slice(-2), 16);
    assert.ok(v === 27 || v === 28);
    for (const other of [55 - v, 28 - v]) {
      const flipped = `${a.signature.slice(0, -2)}${other.toString(16).padStart(2, "0")}`;
      assert.deepEqual(await a.sign(flipped, deps), { status: 400, code: "signature_mismatch" }, `v=${other}`);
    }
    assert.equal(asked, 0);
    assert.deepEqual(a.writes, []);
    // 同じ v の別の書き方（0/1）は本人の署名なので通る。
    assert.equal((await a.sign(`${a.signature.slice(0, -2)}${(v - 27).toString(16).padStart(2, "0")}`, deps)).code, "approved");
  });
}
