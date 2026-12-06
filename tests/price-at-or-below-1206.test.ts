// ============================================================
// 宣言額「以下」の 402 は一致（2026-12-06・src/lib/observatory/price-at-or-below.ts）。
//
// 実測: 売り手 fmf-x402.workers.dev の掲載 208 件のうち 124 件が price_mismatch、うち 35 件は壁の額が
// CDP Bazaar の掲載額より安かった。買い手は見た額より多く払わないので一致と読む。L0 の測定と L1 の購入
// （x402 / Solana / MPP / Stellar / XRPL / Arc Gateway）が同じ規則で動くことをここで固定する:
//   宣言より安い → 一致・同額 → 一致・高い → price_mismatch・資産違い → price_mismatch・0 → price_mismatch。
// L1 が払うのは壁が求めた額（選ばれた accept の額そのもの）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair as StellarKeypair } from "@stellar/stellar-sdk";
import { offeredAtOrBelowListing, positiveUnits } from "@/lib/observatory/price-at-or-below";
import { probeEndpoint, type ProbeTarget } from "@/lib/observatory/l0-probe";
import { ARC_USDC, BASE_CAIP2, BASE_USDC, MAX_PER_PURCHASE_UNITS, selectAccept } from "@/lib/observatory/x402-payer";
import { SOLANA_MAINNET_CAIP2, SOLANA_USDC_MINT, selectSolanaAccept } from "@/lib/observatory/sol402-payer";
import { TEMPO_USDC_E, selectMppChallenge, type MppChallenge } from "@/lib/observatory/mpp-payer";
import { STELLAR_PUBNET_CAIP2, STELLAR_USDC_SAC, selectStellarAccept } from "@/lib/observatory/stellar402-payer";
import { selectXrplAccept } from "@/lib/observatory/xrpl402-payer";
import { ARC_GATEWAY_WALLET, selectArcGatewayAccept } from "@/lib/observatory/arc-gateway";
import { l0ReasonCode } from "@/lib/observatory/l0-reasons";
import { legacyRuleFailKind, ruleChangeCorrection } from "@/lib/observatory/l0-rule-change";

const OTHER_ASSET = "0x1111111111111111111111111111111111111111";
const EVM_PAY_TO = "0x52e29e0d2aa49bfbfc548c0a9f2196f4aa51f3ea";

type Case = { name: string; amount: string; asset: "same" | "other"; expect: "match" | "mismatch" };
const CASES: Case[] = [
  { name: "宣言より安い", amount: "2000", asset: "same", expect: "match" },
  { name: "同額", amount: "3000", asset: "same", expect: "match" },
  { name: "宣言より高い", amount: "3001", asset: "same", expect: "mismatch" },
  { name: "資産違い（安い額）", amount: "2000", asset: "other", expect: "mismatch" },
  { name: "0", amount: "0", asset: "same", expect: "mismatch" },
];

// ---------- 述語 ----------
test("述語: 同じ資産・同じ網で 0 < 壁 ≤ 宣言だけが true", () => {
  const base = { declaredAmount: "3000", declaredAsset: BASE_USDC, declaredNetwork: "base", offeredAsset: BASE_USDC.toLowerCase(), offeredNetwork: BASE_CAIP2 };
  assert.equal(offeredAtOrBelowListing({ ...base, offeredAmount: "2000" }), true, "v1 スラグと CAIP-2・大文字小文字の違いは同じと読む");
  assert.equal(offeredAtOrBelowListing({ ...base, offeredAmount: "3000" }), true);
  assert.equal(offeredAtOrBelowListing({ ...base, offeredAmount: "3001" }), false);
  assert.equal(offeredAtOrBelowListing({ ...base, offeredAmount: "0" }), false);
  assert.equal(offeredAtOrBelowListing({ ...base, offeredAmount: "0.001" }), false, "小数は読まない");
  assert.equal(offeredAtOrBelowListing({ ...base, offeredAmount: "2000", offeredAsset: OTHER_ASSET }), false);
  assert.equal(offeredAtOrBelowListing({ ...base, offeredAmount: "2000", offeredNetwork: "eip155:5042" }), false, "網違い");
  assert.equal(offeredAtOrBelowListing({ ...base, offeredAmount: "2000", declaredAsset: null }), false, "宣言の資産が無ければ開かない");
  assert.equal(offeredAtOrBelowListing({ ...base, offeredAmount: "2000", declaredNetwork: null }), false, "宣言の網が無ければ開かない");
  assert.equal(offeredAtOrBelowListing({ ...base, offeredAmount: "2000", declaredAmount: "0" }), false, "宣言 0 は読めない");
  assert.equal(positiveUnits("1e4"), null);
  assert.equal(positiveUnits("-1"), null);
});

// ---------- L0 ----------
function l0Target(overrides: Partial<ProbeTarget> = {}): ProbeTarget {
  return {
    resourceUrl: "https://seller.example/api/x",
    method: "GET",
    payTo: EVM_PAY_TO,
    network: BASE_CAIP2,
    priceAmount: "3000",
    priceAsset: BASE_USDC,
    ...overrides,
  };
}
const wall = (amount: string, asset: string, network = BASE_CAIP2) => async () =>
  new Response(JSON.stringify({ x402Version: 2, accepts: [{ scheme: "exact", network, amount, asset, payTo: EVM_PAY_TO }] }), {
    status: 402,
    headers: { "content-type": "application/json" },
  });

for (const c of CASES) {
  test(`L0: ${c.name} → ${c.expect === "match" ? "pass" : "price_mismatch"}`, async () => {
    const r = await probeEndpoint(l0Target(), { fetchImpl: wall(c.amount, c.asset === "same" ? BASE_USDC : OTHER_ASSET) });
    if (c.expect === "match") {
      assert.equal(r.verdict, "pass");
      assert.equal(r.priceConsistent, true);
      assert.equal(r.failReason, null);
    } else {
      assert.equal(r.verdict, "fail");
      assert.equal(r.priceConsistent, false);
      assert.equal(r.failReason, "price_mismatch");
    }
  });
}

test("L0: 安い額で一致した行は declared と offered を meta に残す（完全一致の行は残さない）", async () => {
  const lower = await probeEndpoint(l0Target(), { fetchImpl: wall("2000", BASE_USDC) });
  assert.equal(lower.verdict, "pass");
  const meta = lower.rawResponseMeta as Record<string, unknown>;
  assert.equal(meta.priceMatch, "at_or_below_listing");
  assert.deepEqual(meta.declared, { amount: "3000", asset: BASE_USDC, network: BASE_CAIP2, payTo: EVM_PAY_TO });
  assert.deepEqual(meta.offered, [{ amount: "2000", asset: BASE_USDC, network: BASE_CAIP2, payTo: EVM_PAY_TO }]);
  const exact = await probeEndpoint(l0Target(), { fetchImpl: wall("3000", BASE_USDC) });
  const exactMeta = exact.rawResponseMeta as Record<string, unknown>;
  assert.equal("declared" in exactMeta, false);
  assert.equal("offered" in exactMeta, false);
  assert.equal("priceMatch" in exactMeta, false);
});

test("L0: 安い額でも網が宣言と違えば price_mismatch（網の同一性を要る）", async () => {
  const r = await probeEndpoint(l0Target({ payTo: null }), { fetchImpl: wall("2000", BASE_USDC, "eip155:5042") });
  assert.equal(r.failReason, "price_mismatch");
});

test("L0: Hedera の HBAR（旧 hbarRepriced）は一般則に畳んでも同じ答え", async () => {
  const target = l0Target({ payTo: "0.0.10963430", network: "hedera:mainnet", priceAmount: "5802334", priceAsset: "0.0.0" });
  const hedera = (amount: string) => async () =>
    new Response(JSON.stringify({ x402Version: 2, accepts: [{ scheme: "exact", network: "hedera:mainnet", amount, asset: "0.0.0", payTo: "0.0.10963430" }] }), {
      status: 402,
      headers: { "content-type": "application/json" },
    });
  assert.equal((await probeEndpoint(target, { fetchImpl: hedera("5473255") })).verdict, "pass");
  assert.equal((await probeEndpoint(target, { fetchImpl: hedera("5802335") })).failReason, "price_mismatch");
});

test("公開の定義: price_mismatch の meaning は「宣言以下は一致」を言う", () => {
  const meaning = l0ReasonCode("price_mismatch")?.meaning ?? "";
  assert.match(meaning, /at or below/);
  assert.doesNotMatch(meaning, /\bwe\b|—|;/i);
});

// ---------- L1: x402（EVM・Base） ----------
const evmAccept = (amount: string, asset: string = BASE_USDC) => ({
  scheme: "exact",
  network: BASE_CAIP2,
  amount,
  asset,
  payTo: EVM_PAY_TO,
  maxTimeoutSeconds: 300,
  extra: { name: "USD Coin", version: "2" },
});
const evmOpts = { declaredAmount: "3000", declaredPayTo: EVM_PAY_TO, declaredNetwork: BASE_CAIP2, declaredAsset: BASE_USDC };

for (const c of CASES.filter((x) => x.asset === "same")) {
  test(`L1 x402: ${c.name} → ${c.expect === "match" ? "壁の額で選ぶ" : "price_mismatch"}`, () => {
    const sel = selectAccept([evmAccept(c.amount)], evmOpts);
    if (c.expect === "match") {
      assert.equal(sel.reason, null);
      assert.equal(sel.accept?.amount, c.amount, "払うのは壁が求めた額");
    } else {
      assert.equal(sel.accept, null);
      assert.equal(sel.reason, "price_mismatch");
    }
  });
}

test("L1 x402: 宣言資産を渡さない呼び手は従来どおり完全一致（安い額も price_mismatch）", () => {
  const sel = selectAccept([evmAccept("2000")], { declaredAmount: "3000", declaredPayTo: EVM_PAY_TO, declaredNetwork: BASE_CAIP2 });
  assert.equal(sel.reason, "price_mismatch");
});

test("L1 x402: 宣言資産が USDC でない出品（資産違い）は安い USDC の壁でも price_mismatch", () => {
  const sel = selectAccept([evmAccept("2000")], { ...evmOpts, declaredAsset: OTHER_ASSET });
  assert.equal(sel.reason, "price_mismatch");
});

test("L1 x402: 宣言以下でも 1 回の上限を超えれば over_cap（上限の判定は変えない）", () => {
  const over = (MAX_PER_PURCHASE_UNITS + 1n).toString();
  const declared = (MAX_PER_PURCHASE_UNITS + 2n).toString();
  const sel = selectAccept([evmAccept(over)], { ...evmOpts, declaredAmount: declared });
  assert.equal(sel.accept, null);
  assert.equal(sel.reason, "over_cap");
});

// ---------- L1: Solana ----------
const SOL_FEE_PAYER = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
const SOL_PAY_TO = "GqSs5L9aPWGJwyRQe35YKQaWMDPh3R1dMqfSEPhSgkM";
const solAccept = (amount: string) => ({
  scheme: "exact",
  network: SOLANA_MAINNET_CAIP2,
  amount,
  asset: SOLANA_USDC_MINT,
  payTo: SOL_PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { feePayer: SOL_FEE_PAYER },
});
test("L1 Solana: 安い→選ぶ・同額→選ぶ・高い→price_mismatch・資産違い→price_mismatch", () => {
  const opts = { declaredAmount: "3000", declaredPayTo: SOL_PAY_TO, declaredNetwork: "solana", declaredAsset: SOLANA_USDC_MINT };
  assert.equal(selectSolanaAccept([solAccept("2000")], opts).accept?.amount, "2000");
  assert.equal(selectSolanaAccept([solAccept("3000")], opts).accept?.amount, "3000");
  assert.equal(selectSolanaAccept([solAccept("3001")], opts).reason, "price_mismatch");
  assert.equal(selectSolanaAccept([solAccept("2000")], { ...opts, declaredAsset: "So11111111111111111111111111111111111111112" }).reason, "price_mismatch");
  assert.equal(selectSolanaAccept([solAccept("2000")], { declaredAmount: "3000", declaredPayTo: SOL_PAY_TO }).reason, "price_mismatch", "宣言資産なしは完全一致");
});

// ---------- L1: MPP（Tempo） ----------
const RECIPIENT = "0xca4e835F803cB0b7C428222B3A3B98518d4779Fe";
const mpp = (amount: string): MppChallenge => ({
  id: "p-1",
  realm: "seller.example",
  method: "tempo",
  intent: "charge",
  description: null,
  expires: "2099-01-01T00:00:00.000Z",
  opaque: null,
  credentialHeader: "Authorization",
  raw: "",
  request: {
    amount,
    currency: TEMPO_USDC_E,
    recipient: RECIPIENT,
    methodDetails: { chainId: 4217, feePayer: true, memo: null, splits: null, supportedModes: null },
  },
} as unknown as MppChallenge);
test("L1 MPP: 安い→選ぶ・同額→選ぶ・高い→price_mismatch・資産違い→price_mismatch", () => {
  const opts = { declaredAmount: "3000", declaredPayTo: RECIPIENT, declaredNetwork: "eip155:4217", declaredAsset: TEMPO_USDC_E };
  assert.equal(selectMppChallenge([mpp("2000")], opts).accept?.amount, "2000");
  assert.equal(selectMppChallenge([mpp("3000")], opts).accept?.amount, "3000");
  assert.equal(selectMppChallenge([mpp("3001")], opts).reason, "price_mismatch");
  assert.equal(selectMppChallenge([mpp("2000")], { ...opts, declaredAsset: OTHER_ASSET }).reason, "price_mismatch");
});

// ---------- L1: Stellar（主ネットワーク） ----------
test("L1 Stellar: 安い→選ぶ・同額→選ぶ・高い→price_mismatch・資産違い→price_mismatch", () => {
  const saved = process.env.OBSERVATORY_STELLAR_L1_ENABLED;
  process.env.OBSERVATORY_STELLAR_L1_ENABLED = "true";
  try {
    const payTo = StellarKeypair.random().publicKey();
    const st = (amount: string) => ({
      scheme: "exact",
      network: STELLAR_PUBNET_CAIP2,
      asset: STELLAR_USDC_SAC,
      payTo,
      amount,
      maxTimeoutSeconds: 60,
      extra: { areFeesSponsored: true },
    });
    const opts = { declaredAmount: "1000000", declaredPayTo: payTo, declaredNetwork: STELLAR_PUBNET_CAIP2, declaredAsset: STELLAR_USDC_SAC };
    const lower = selectStellarAccept([st("500000")], opts);
    assert.equal(lower.accept?.amount, "500000");
    assert.equal(lower.stellarUnits, 500_000n, "壁の額で払う");
    assert.equal(selectStellarAccept([st("1000000")], opts).reason, null);
    assert.equal(selectStellarAccept([st("1000010")], opts).reason, "price_mismatch");
    assert.equal(selectStellarAccept([st("500000")], { ...opts, declaredAsset: "OTHER:GXXXX" }).reason, "price_mismatch");
  } finally {
    if (saved === undefined) delete process.env.OBSERVATORY_STELLAR_L1_ENABLED;
    else process.env.OBSERVATORY_STELLAR_L1_ENABLED = saved;
  }
});

// ---------- L1: XRPL（主ネットワーク・額は小数の文字列） ----------
const RLUSD_HEX = "524C555344000000000000000000000000000000";
const xrpl = (amount: string) => ({
  scheme: "exact",
  network: "xrpl:0",
  asset: RLUSD_HEX,
  extra: { issuer: "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De", invoiceId: "9ACC8E92BFAA468E8E02F67F82FFBEDB", sourceTag: 804681468 },
  payTo: "rMnHeutYALco8RYFVcmuU4BCgSzBpPEh32",
  amount,
  maxTimeoutSeconds: 300,
});
test("L1 XRPL: 安い→選ぶ・同額→選ぶ・高い→price_mismatch・資産違い→price_mismatch", () => {
  const opts = { declaredAmount: "0.01", declaredPayTo: "rMnHeutYALco8RYFVcmuU4BCgSzBpPEh32", declaredNetwork: "xrpl:0", declaredAsset: RLUSD_HEX };
  const lower = selectXrplAccept([xrpl("0.005")], opts);
  assert.equal(lower.accept?.amount, "0.005");
  assert.equal(lower.accept ? lower.amountUnits : null, 5_000n, "壁の額（0.005 RLUSD = 5000 units）で払う");
  assert.equal(selectXrplAccept([xrpl("0.010")], opts).reason, null);
  assert.equal(selectXrplAccept([xrpl("0.011")], opts).reason, "price_mismatch");
  assert.equal(selectXrplAccept([xrpl("0.005")], { ...opts, declaredAsset: "USD" }).reason, "price_mismatch");
});

// ---------- L1: Arc Gateway（宣言網が Arc） ----------
const gw = (amount: string) => ({
  scheme: "exact",
  network: "eip155:5042",
  amount,
  asset: ARC_USDC,
  payTo: EVM_PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { name: "GatewayWalletBatched", version: "1", verifyingContract: ARC_GATEWAY_WALLET },
});
test("L1 Arc Gateway: 安い→選ぶ・同額→選ぶ・高い→price_mismatch・資産違い→price_mismatch", () => {
  const opts = {
    nativeArcSignable: false,
    declaredAmount: "3000",
    declaredPayTo: EVM_PAY_TO,
    declaredNetwork: "eip155:5042",
    gatewayDeclaredPayTos: [EVM_PAY_TO],
    declaredAsset: ARC_USDC,
  };
  assert.equal(selectArcGatewayAccept([gw("2000")], opts).accept?.amount, "2000");
  assert.equal(selectArcGatewayAccept([gw("3000")], opts).accept?.amount, "3000");
  assert.equal(selectArcGatewayAccept([gw("3001")], opts).reason, "price_mismatch");
  assert.equal(selectArcGatewayAccept([gw("2000")], { ...opts, declaredAsset: OTHER_ASSET }).reason, "price_mismatch");
});

// ---------- 旧規則の行の測り直し（l0-rule-change.ts） ----------
test("旧規則の行: 記録した accept が宣言より安い（同じ資産・網）price_mismatch だけを price_at_or_below_listing と見る", () => {
  const row = (offered: Record<string, unknown>[], declared: Record<string, unknown> = { amount: "3000", asset: BASE_USDC, network: BASE_CAIP2, payTo: EVM_PAY_TO }) => ({
    verdict: "fail",
    failReason: "price_mismatch",
    method: "GET",
    httpStatus: 402,
    rawResponseMeta: { status: 402, bodyBytes: 200, declared, offered },
  });
  const o = (amount: string, asset = BASE_USDC.toLowerCase(), network = BASE_CAIP2) => ({ amount, asset, network, payTo: EVM_PAY_TO });
  assert.equal(legacyRuleFailKind(row([o("2000")])), "price_at_or_below_listing");
  assert.equal(legacyRuleFailKind(row([o("3001"), o("1500")])), "price_at_or_below_listing", "どれか 1 件が宣言以下なら");
  assert.equal(legacyRuleFailKind(row([o("3001")])), null, "高い額は今の規則でも fail");
  assert.equal(legacyRuleFailKind(row([o("3000")])), null, "同額は旧規則でも一致（変わったのは安い額だけ）");
  assert.equal(legacyRuleFailKind(row([o("2000", OTHER_ASSET)])), null, "資産違い");
  assert.equal(legacyRuleFailKind(row([o("2000", BASE_USDC, "eip155:5042")])), null, "網違い");
  assert.equal(legacyRuleFailKind(row([o("0")])), null, "0");
  assert.equal(legacyRuleFailKind({ ...row([o("2000")]), failReason: "metadata_mismatch" }), null);
  const c = ruleChangeCorrection({ endpointId: "e1", before: "fail", after: "pass", kinds: ["price_at_or_below_listing"], newFailReason: null });
  assert.match(c?.after.note ?? "", /^2026-12-06 rule change/);
  assert.doesNotMatch(c?.after.note ?? "", /\bwe\b|—|;/i);
});
