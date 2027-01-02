// env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/mandate-v2-0102.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { getAddress, recoverAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { mandateV2Digest, mandateV2Schema, matchIssuer } from "@/lib/mandate/mandate-v2";
import {
  allowedOriginsHashForTargetOrigin,
  mandateEip712Digest,
  mandateEip712Domain,
  mandateTypedDataMessage,
  MANDATE_EIP712_TYPES,
  minimalBudgetCommitment,
} from "@/lib/mandate/eip712";
import {
  buildMinimalExactMandate,
  mandateTestAccount,
  mandateTestDelegateAccount,
  signMandateV1,
} from "@/lib/mandate/test-build";
import type { MandateV1 } from "@/lib/mandate/types";

const MANDATE_V2_TYPES = {
  Mandate: [...MANDATE_EIP712_TYPES.Mandate, { name: "issuer", type: "address" }],
} as const;

const V1_DIGEST =
  "0xf7b5ab1b1fe754e92f25ee14036693d4351c353c7ff0f4c76dc023608adb0aea" as const;

const nonce = `0x${"11".repeat(32)}` as Hex;
const targetOrigin = "https://seller.example";

function v2Base(over: Record<string, unknown> = {}) {
  const issuer = mandateTestAccount();
  const delegate = mandateTestDelegateAccount();
  return {
    type: "mandate.v2",
    adapter_kind: "ap2_intent_v0",
    chain_id: "eip155:8453",
    nonce,
    principal_commitment: `0x${"22".repeat(32)}`,
    delegate_agent: `0x${delegate.address.slice(2).toLowerCase()}`,
    issuer: `0x${issuer.address.slice(2).toLowerCase()}`,
    disclosure_mode: "minimal",
    proof_system: "none",
    budget_commitment: minimalBudgetCommitment(nonce, `0x${"ab".repeat(32)}`, 500_000n),
    zk_proof_hex: null,
    allowed_origins_hash: allowedOriginsHashForTargetOrigin(targetOrigin),
    requires_refundability: true,
    revocation_source: {
      kind: "https_signed_list" as const,
      locator: "https://issuer.example/mandate-revocations.json",
    },
    issued_at: "2026-01-01T00:00:00.000Z",
    expires_at: "2099-01-01T00:00:00.000Z",
    ...over,
  };
}

async function signV2(body: Omit<ReturnType<typeof v2Base>, "signature"> & { signature?: string }) {
  const { signature: _s, ...mandate } = body as { signature?: string } & ReturnType<typeof v2Base>;
  const issuerKey = mandateTestAccount();
  const message = {
    ...mandateTypedDataMessage(mandate as unknown as MandateV1),
    type: "mandate.v2",
    issuer: getAddress(mandate.issuer as Hex),
  };
  const domain = { ...mandateEip712Domain(mandate.chain_id), version: "2" };
  const sig = await issuerKey.signTypedData({
    domain,
    types: MANDATE_V2_TYPES,
    primaryType: "Mandate",
    message,
  });
  return { ...mandate, signature: sig };
}

test("M1 valid mandate.v2 matchIssuer is true", async () => {
  const m = await signV2(v2Base());
  assert.equal(await matchIssuer(m), true);
});

test("M2 another valid value in any signed field, or one changed signature byte, is false", async () => {
  const good = await signV2(v2Base());
  const other = {
    adapter_kind: "erc7710",
    chain_id: "eip155:1",
    nonce: `0x${"33".repeat(32)}`,
    principal_commitment: `0x${"33".repeat(32)}`,
    delegate_agent: `0x${"33".repeat(20)}`,
    issuer: `0x${"33".repeat(20)}`,
    disclosure_mode: "zk_range_proof",
    proof_system: "plonk_bn254",
    budget_commitment: `0x${"33".repeat(32)}`,
    zk_proof_hex: "0xff",
    allowed_origins_hash: null,
    requires_refundability: false,
    revocation_source: { ...good.revocation_source, locator: "https://other.example/list.json" },
    issued_at: "2026-01-02T00:00:00.000Z",
    expires_at: "2099-01-02T00:00:00.000Z",
  };
  // type は 1 つの値しか取れない。ほかの全部の欄を、形の正しい別の値に替える。
  assert.deepEqual([...Object.keys(other), "signature", "type"].sort(), Object.keys(good).sort());
  const bad = Object.entries(other).map(([key, value]) => [key, { ...good, [key]: value }] as const);
  bad.push(["revocation kind", { ...good, revocation_source: { ...good.revocation_source, kind: "onchain_erc7710" } } as never]);
  bad.push(["signature", { ...good, signature: `${good.signature.slice(0, 20)}${good.signature[20] === "0" ? "1" : "0"}${good.signature.slice(21)}` } as never]);
  for (const [key, m] of bad) {
    assert.equal(mandateV2Schema.safeParse(m).success, true, key);
    assert.equal(await matchIssuer(m), false, key);
  }
  assert.equal(await matchIssuer({ ...good, type: "mandate.v1" }), false);
  assert.equal(await matchIssuer({ ...good, extra: 1 }), false);
});

test("a zero origins hash, which signs the same as null, is false", async () => {
  const open = await signV2(v2Base({ allowed_origins_hash: null }) as ReturnType<typeof v2Base>);
  assert.equal(await matchIssuer(open), true);
  assert.equal(await matchIssuer({ ...open, allowed_origins_hash: `0x${"00".repeat(32)}` }), false);
});

test("M3 v1 with external issuer is false", async () => {
  const v1 = await buildMinimalExactMandate({ amountBase: 500_000n });
  const patched = { ...v1, issuer: mandateTestAccount().address };
  assert.equal(await matchIssuer(patched), false);
});

test("M4 delegate as issuer is false", async () => {
  const delegate = mandateTestDelegateAccount();
  const body = v2Base({
    issuer: `0x${delegate.address.slice(2).toLowerCase()}`,
    delegate_agent: `0x${delegate.address.slice(2).toLowerCase()}`,
  });
  const delegateKey = privateKeyToAccount(
    "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex,
  );
  const message = {
    ...mandateTypedDataMessage(body as unknown as MandateV1),
    type: "mandate.v2",
    issuer: getAddress(body.issuer as Hex),
  };
  const sig = await delegateKey.signTypedData({
    domain: { ...mandateEip712Domain(body.chain_id), version: "2" },
    types: MANDATE_V2_TYPES,
    primaryType: "Mandate",
    message,
  });
  assert.equal(await matchIssuer({ ...body, signature: sig }), false);
});

test("M5 invalid signatures and throwers yield false without throwing", async () => {
  const good = await signV2(v2Base());
  const short = { ...good, signature: `0x${"ab".repeat(64)}` };
  assert.equal(await matchIssuer(short), false);
  const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const half = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
  const sLo = BigInt(`0x${good.signature.slice(66, 130)}`);
  const sHi = (n - sLo).toString(16).padStart(64, "0");
  assert.ok(BigInt(`0x${sHi}`) > half);
  // v も裏返すと、同じ発行者に戻る。止めるのは s の大きさだけ。
  const highSig = `0x${good.signature.slice(2, 66)}${sHi}${good.signature.slice(130) === "1b" ? "1c" : "1b"}` as Hex;
  assert.equal((await recoverAddress({ hash: mandateV2Digest(mandateV2Schema.parse(good)), signature: highSig })).toLowerCase(), good.issuer.toLowerCase());
  assert.equal(await matchIssuer({ ...good, signature: highSig }), false);
  for (const raw of [null, undefined, ""]) {
    assert.equal(await matchIssuer(raw), false);
  }
  const getter = { get bad() { throw new Error("nope"); } };
  assert.equal(await matchIssuer(getter), false);
});

test("M6 mandate.v1 EIP-712 digest unchanged on main fixture", async () => {
  const v1 = await signMandateV1({
    type: "mandate.v1",
    adapter_kind: "ap2_intent_v0",
    chain_id: "eip155:8453",
    nonce,
    principal_commitment: `0x${"22".repeat(32)}`,
    delegate_agent: `0x${mandateTestDelegateAccount().address.slice(2).toLowerCase()}`,
    disclosure_mode: "minimal",
    proof_system: "none",
    budget_commitment: minimalBudgetCommitment(nonce, `0x${"ab".repeat(32)}`, 500_000n),
    zk_proof_hex: null,
    allowed_origins_hash: allowedOriginsHashForTargetOrigin(targetOrigin),
    requires_refundability: true,
    revocation_source: {
      kind: "https_signed_list",
      locator: "https://issuer.example/mandate-revocations.json",
    },
    issued_at: "2026-01-01T00:00:00.000Z",
    expires_at: "2099-01-01T00:00:00.000Z",
  });
  assert.equal(await mandateEip712Digest(v1), V1_DIGEST);
});

test("M7 contract wallet signature length is false", async () => {
  const good = await signV2(v2Base());
  const walletSig = `${good.signature}${"00".repeat(10)}`;
  assert.equal(await matchIssuer({ ...good, signature: walletSig }), false);
});
