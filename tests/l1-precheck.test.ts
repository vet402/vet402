// ============================================================
// purchaseOne の前検査。値段・payTo・network は壁の accept のまま選ぶ。
// 入口: precheckPurchaseAccept。DB も署名もここでは走らない。
// ============================================================
import assert from "node:assert/strict";
import { test } from "node:test";
import { HEDERA_MAINNET_CAIP2 } from "@/lib/observatory/hedera402-payer";
import { precheckPurchaseAccept, type PurchaseAcceptPrecheckInput } from "@/lib/observatory/l1/precheck";
import { BASE_USDC } from "@/lib/observatory/x402-payer";

const WALL_PAYTO = "0x52E29e0d2Aa49bfBfC548C0A9F2196F4aa51f3ea";
const CATALOG_PAYTO = WALL_PAYTO.toLowerCase();
const OTHER_PAYTO = "0x1111111111111111111111111111111111111111";

function wall(amount: string, payTo = WALL_PAYTO) {
  return {
    scheme: "exact",
    network: "eip155:8453",
    amount,
    asset: BASE_USDC,
    payTo,
    maxTimeoutSeconds: 300,
    extra: { name: "USD Coin", version: "2" },
  };
}

function input(overrides: Partial<PurchaseAcceptPrecheckInput> = {}): PurchaseAcceptPrecheckInput {
  return {
    x402Version: 2,
    selectAccepts: [wall("3000")],
    recordedAccepts: [wall("3000")],
    priceAmount: "3000",
    priceAsset: BASE_USDC,
    payTo: CATALOG_PAYTO,
    network: "eip155:8453",
    xrplDeclaredPayTos: [],
    stellarDeclaredPayTos: [],
    gatewayDeclaredPayTos: [],
    arcDeclaredPayTos: [],
    celoDeclaredPayTos: [],
    bnbDeclaredPayTos: [],
    arbitrumDeclaredPayTos: [],
    avalancheDeclaredPayTos: [],
    preferNetworks: [],
    xrplLanePreferred: false,
    stellarLanePreferred: false,
    arcGatewayPreferred: false,
    isXrplPrimary: false,
    isStellarPrimary: false,
    isSolana: false,
    isTempo: false,
    isHedera: false,
    hederaNetwork: HEDERA_MAINNET_CAIP2,
    isXrpl: false,
    isStellar: false,
    payerLabel: "base",
    xrplReady: false,
    xrplClassicAddress: null,
    selectXrplSecondaryAccept: null,
    selectXrplAccept: null,
    stellarReady: false,
    stellarAddress: null,
    selectStellarAccept: null,
    solanaPayerAddress: null,
    mppChallenges: [],
    ...overrides,
  };
}

test("Base の壁は宣言の payTo を小文字にしても、選んだ payTo・額・network を壁のまま返す", () => {
  const picked = precheckPurchaseAccept(input());
  assert.equal(picked.kind, "selected");
  if (picked.kind !== "selected") return;
  assert.equal(picked.accept.amount, "3000");
  assert.equal(picked.accept.payTo, WALL_PAYTO);
  assert.equal(picked.accept.network, "eip155:8453");
  assert.equal(picked.accept.asset, BASE_USDC);
  assert.equal("amountUnits" in picked.selection, false);
});

test("宣言より高い壁は払わず、3000 にも 9000 にも合わせない", () => {
  const picked = precheckPurchaseAccept(
    input({
      selectAccepts: [wall("9000")],
      recordedAccepts: [wall("9000")],
    }),
  );
  assert.equal(picked.kind, "no_accept");
  if (picked.kind !== "no_accept") return;
  assert.equal(picked.skipReason, "select_price_mismatch");
  assert.equal(picked.status, "price_mismatch");
  assert.equal("accept" in picked, false);
});

test("宣言より安い壁は壁の額のまま選ぶ", () => {
  const picked = precheckPurchaseAccept(
    input({
      selectAccepts: [wall("2000")],
      recordedAccepts: [wall("2000")],
    }),
  );
  assert.equal(picked.kind, "selected");
  if (picked.kind !== "selected") return;
  assert.equal(picked.accept.amount, "2000");
  assert.notEqual(picked.accept.amount, "3000");
});

test("同じ network の壁が tier 上限を超えると、署名する accept を返さない", () => {
  const picked = precheckPurchaseAccept(input({ tierAggMaxUnits: 1000n }));
  assert.equal(picked.kind, "tier_agg_lane_cap");
  assert.equal("accept" in picked, false);
});

test("選ばれた network が予約と違うときは、その accept で進めない", () => {
  const picked = precheckPurchaseAccept(input({ pinnedNetwork: "eip155:42220" }));
  assert.equal(picked.kind, "pinned_network_not_selected");
  assert.equal("accept" in picked, false);
});

test("payTo が宣言と違う壁は選ばず、宣言の payTo を壁のアドレスへ書き換えない", () => {
  const picked = precheckPurchaseAccept(
    input({
      payTo: OTHER_PAYTO,
      selectAccepts: [wall("3000")],
      recordedAccepts: [wall("3000")],
    }),
  );
  assert.equal(picked.kind, "no_accept");
  if (picked.kind !== "no_accept") return;
  assert.equal(picked.skipReason, "select_payto_mismatch");
  assert.equal(picked.status, "payto_mismatch");
  assert.equal(picked.meta.declaredPayTo, OTHER_PAYTO);
  assert.equal("accept" in picked, false);
});
