// ============================================================
// purchaseOne の支払いの組み立て。額・network・asset は壁と定数の規則のまま。
// 入口: buildLedgerPayment。DB も署名もここでは走らない。
// ============================================================
import assert from "node:assert/strict";
import { test } from "node:test";
import { HBAR_ASSET, tinybarsToLedgerUnits } from "@/lib/observatory/hedera402-payer";
import { buildLedgerPayment, type LedgerPaymentInput } from "@/lib/observatory/l1/build-payment";
import { ARC_CAIP2, ARC_CHAIN, BASE_USDC, BNB_CAIP2, BNB_CHAIN } from "@/lib/observatory/x402-payer";
import { RLUSD_CURRENCY_HEX } from "@/lib/observatory/xrpl-constants";

const WALL_PAYTO = "0x52E29e0d2Aa49bfBfC548C0A9F2196F4aa51f3ea";
const CLASSIC = "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const SAC = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";

function accept(overrides: Partial<LedgerPaymentInput["accept"]> = {}): LedgerPaymentInput["accept"] {
  return {
    scheme: "exact",
    network: "eip155:8453",
    amount: "3000",
    asset: BASE_USDC,
    payTo: WALL_PAYTO,
    extra: { name: "USD Coin", version: "2" },
    ...overrides,
  };
}

function input(overrides: Partial<LedgerPaymentInput> = {}): LedgerPaymentInput {
  const row = accept();
  return {
    isHedera: false,
    isXrpl: false,
    isStellar: false,
    isTempo: false,
    isSolana: false,
    hederaRate: null,
    hederaTinybars: null,
    selection: {},
    accept: row,
    stellarUsdcClassic: CLASSIC,
    stellarUsdcSac: SAC,
    ...overrides,
  };
}

test("Base は壁の額・asset・network のまま、payTo は変えない", () => {
  const row = accept();
  const payment = buildLedgerPayment(input({ accept: row, selection: {} }));
  assert.equal(payment.amount, 3000n);
  assert.equal(payment.amountUnitsText, "3000");
  assert.equal(payment.ledgerNetwork, "eip155:8453");
  assert.equal(payment.ledgerAsset, BASE_USDC);
  assert.equal(payment.payerChain, "base");
  assert.equal(payment.hederaMeta, null);
  assert.equal(row.payTo, WALL_PAYTO);
  assert.equal("amountUnits" in payment, false);
});

test("amountUnits があるときは壁の amount 文字列を台帳の額にしない", () => {
  const row = accept({
    network: BNB_CAIP2,
    amount: "3000000000000000000",
    asset: "usd1-from-wall",
  });
  const payment = buildLedgerPayment(
    input({
      accept: row,
      selection: { amountUnits: 3000n },
    }),
  );
  assert.equal(payment.amount, 3000n);
  assert.notEqual(payment.amount, 3000000000000000000n);
  assert.equal(payment.amountUnitsText, "3000");
  assert.equal(payment.ledgerNetwork, BNB_CAIP2);
  assert.equal(payment.ledgerAsset, BNB_CHAIN.usdc);
  assert.notEqual(payment.ledgerAsset, row.asset);
  assert.equal(payment.payerChain, "bnb");
  assert.equal(row.payTo, WALL_PAYTO);
});

test("Stellar の台帳 network は壁の表記ではなく stellar:pubnet、classic の asset はそのまま", () => {
  const payment = buildLedgerPayment(
    input({
      isStellar: true,
      accept: accept({ network: "stellar:pubnet ", asset: CLASSIC, payTo: "GBD" }),
    }),
  );
  assert.equal(payment.ledgerNetwork, "stellar:pubnet");
  assert.equal(payment.ledgerAsset, CLASSIC);
  assert.equal(payment.payerChain, "stellar");
  assert.equal(payment.amount, 3000n);
});

test("Stellar で classic 以外の asset は SAC にする", () => {
  const payment = buildLedgerPayment(
    input({
      isStellar: true,
      accept: accept({ network: "STELLAR:pubnet", asset: "not-classic", payTo: "GBD" }),
    }),
  );
  assert.equal(payment.ledgerNetwork, "stellar:pubnet");
  assert.equal(payment.ledgerAsset, SAC);
});

test("XRPL の台帳は xrpl:0 と RLUSD の hex で、壁の asset 表記は使わない", () => {
  const payment = buildLedgerPayment(
    input({
      isXrpl: true,
      accept: accept({ network: "xrpl:0-from-wall", asset: "RLUSD", amount: "10000", payTo: "rPAY" }),
    }),
  );
  assert.equal(payment.ledgerNetwork, "xrpl:0");
  assert.equal(payment.ledgerAsset, RLUSD_CURRENCY_HEX);
  assert.notEqual(payment.ledgerAsset, "RLUSD");
  assert.equal(payment.amount, 10000n);
  assert.equal(payment.payerChain, "xrpl");
});

test("Hedera の台帳額は tinybar ではなく為替の 6 桁、nativeAmount は tinybar のまま", () => {
  const rate = { centEquivalent: 12n, hbarEquivalent: 1n, expirationTime: 1_700_000_000 };
  const tinybars = 100_000_000n;
  const row = accept({
    network: "hedera:mainnet",
    amount: String(tinybars),
    asset: "HBAR",
    payTo: "0.0.1234",
    extra: { feePayer: "0.0.9" },
  });
  const payment = buildLedgerPayment(
    input({
      isHedera: true,
      hederaRate: rate,
      hederaTinybars: tinybars,
      accept: row,
    }),
  );
  const ledger = tinybarsToLedgerUnits(tinybars, rate);
  assert.equal(payment.amount, ledger);
  assert.notEqual(payment.amount, tinybars);
  assert.equal(payment.payerChain, "hedera");
  assert.equal(payment.ledgerAsset, HBAR_ASSET);
  assert.deepEqual(payment.hederaMeta, {
    asset: HBAR_ASSET,
    nativeAmount: String(tinybars),
    feePayer: "0.0.9",
    exchangeRate: {
      source: "hedera_mirror_node_network_exchangerate",
      centEquivalent: "12",
      hbarEquivalent: "1",
      expirationTime: 1_700_000_000,
    },
  });
});

test("Arc の残高 chain は arc であり arc_gateway ではない。asset は定数の USDC", () => {
  const payment = buildLedgerPayment(
    input({
      accept: accept({ network: ARC_CAIP2, asset: ARC_CHAIN.usdc.toLowerCase() }),
    }),
  );
  assert.equal(payment.payerChain, "arc");
  assert.equal(payment.ledgerAsset, ARC_CHAIN.usdc);
  assert.equal(payment.ledgerNetwork, ARC_CAIP2);
});
