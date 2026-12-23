// 承認払いの署名の窓・書き方・402 の写し（2026-12-23）。財布の確認に時間がかかっても、時計がずれても、書き方が違っても払えるか。
import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { parseSignature, recoverTypedDataAddress, type Hex } from "viem";
import { buildApprovalTypedData } from "../src/lib/approve/typed-data";
import { approvalAuthorizationRanOut, canonicalUsdcSignature, verifyApprovalSignature } from "../src/lib/approve/verify-signature";
import { APPROVAL_LATEST_VALID_BEFORE_SEC } from "../src/lib/approve/authorization-use";
import { newEip3009Nonce } from "../src/lib/approve/secrets";
import { pickBasePayable } from "../src/lib/approve/terms";
import { challengeAcceptsForPay } from "../src/lib/diagnose/judge";
import { BASE_USDC } from "../src/lib/observatory/x402-payer";

const PAY_TO = "0x1111111111111111111111111111111111111111";
const account = privateKeyToAccount(generatePrivateKey());
const TERMS = { network: "eip155:8453", asset: BASE_USDC, amount: "10000", payTo: PAY_TO };
const NOW = 1_800_000_000;

async function signedAt(serverTimeSec: number) {
  const data = buildApprovalTypedData({ from: account.address, payTo: PAY_TO, amount: "10000", nonce: newEip3009Nonce(), serverTimeSec });
  const { types, ...rest } = data;
  return { data, authorization: data.message, signature: await account.signTypedData({ ...rest, types: { TransferWithAuthorization: types.TransferWithAuthorization } } as never) };
}

test("the page signature stays good while the wallet window is open for up to 9 minutes, then is reported as run out", async () => {
  const s = await signedAt(NOW);
  for (const openSec of [0, 60, 130, 300, 570]) assert.equal(await verifyApprovalSignature(TERMS, s, NOW + openSec), true, `${openSec}s`);
  assert.equal(await verifyApprovalSignature(TERMS, s, NOW + 571), false);
  assert.equal(approvalAuthorizationRanOut(s.authorization, NOW + 570), false);
  assert.equal(approvalAuthorizationRanOut(s.authorization, NOW + 571), true);
});

test("the wider validAfter does not widen the end of the window, the amount, the payee or the chain", async () => {
  const s = await signedAt(NOW);
  assert.equal(Number(s.authorization.validBefore) - NOW, 600);
  assert.ok(Number(s.authorization.validBefore) <= NOW + APPROVAL_LATEST_VALID_BEFORE_SEC);
  const later = await signedAt(NOW + 61);
  assert.equal(await verifyApprovalSignature(TERMS, later, NOW), false, "validBefore above the limit");
  assert.equal(await verifyApprovalSignature({ ...TERMS, amount: "10001" }, s, NOW), false);
  assert.equal(await verifyApprovalSignature({ ...TERMS, payTo: account.address }, s, NOW), false);
  assert.equal(await verifyApprovalSignature({ ...TERMS, network: "eip155:1" }, s, NOW), false);
  const old = await signedAt(NOW - 601);
  assert.equal(await verifyApprovalSignature(TERMS, { ...old, authorization: { ...old.authorization, validBefore: String(NOW + 100) } }, NOW), false, "older than the limit");
});

test("canonicalUsdcSignature: v 0/1 and a high s become the one form USDC accepts, for the same signer", async () => {
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const { data, signature } = await signedAt(NOW);
  const { r, s, yParity } = parseSignature(signature);
  const tail = (v: number) => v.toString(16).padStart(2, "0");
  const lowV = `${signature.slice(0, -2)}${tail(yParity)}`;
  const highS = `${r}${(N - BigInt(s)).toString(16).padStart(64, "0")}${tail(28 - yParity)}`;
  for (const variant of [signature, lowV, highS]) assert.equal(canonicalUsdcSignature(variant), signature);
  const { types, ...rest } = data;
  assert.equal(
    await recoverTypedDataAddress({ ...rest, types: { TransferWithAuthorization: types.TransferWithAuthorization }, signature: canonicalUsdcSignature(highS) as Hex } as never),
    account.address,
  );
  for (const bad of ["0x", "0xab", `${signature}00`, `${signature.slice(0, -2)}05`]) assert.equal(canonicalUsdcSignature(bad), null, bad);
});

test("the Base accept keeps maxTimeoutSeconds and the x402 version, and skips accepts this signature cannot pay", () => {
  const good = { scheme: "exact", network: "eip155:8453", amount: "10000", asset: BASE_USDC, payTo: PAY_TO, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } };
  const permit2 = { ...good, extra: { ...good.extra, assetTransferMethod: "permit2" } };
  const pick = (x402Version: number, accepts: unknown[]) =>
    pickBasePayable(
      challengeAcceptsForPay({ httpStatus: 402, headers: new Headers(), bodyText: JSON.stringify({ x402Version, accepts }), requestedUrl: "https://api.example.org/x", readiness: undefined }),
    );
  assert.deepEqual(pick(2, [permit2, good]), { accept: good, x402Version: 2 });
  assert.equal(pick(2, [permit2]), null);
  const { amount, ...rest } = good;
  assert.deepEqual(pick(1, [{ ...rest, network: "base", maxAmountRequired: amount }]), { accept: good, x402Version: 1 });
});
