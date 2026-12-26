// pay-window（2026-12-26）: 試し買いの署名 validBefore が設計表どおりになること。
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { payerFundsAtSigning } from "@/lib/observatory/payer-balance-history";
import { buildAuthorization } from "@/lib/observatory/x402-payer";
import { stellarAuthorizationWindow } from "@/lib/observatory/stellar402-payer";
import { lastLedgerOffset, XRPL_LEDGER_INTERVAL_SECONDS } from "@/lib/observatory/xrpl402-payer";

const NOW = 1_760_000_000;
const FROM = "0x1111111111111111111111111111111111111111";
const TO = "0x2222222222222222222222222222222222222222";

function evmValidBeforeDelta(maxTimeoutSeconds: number | undefined): number {
  const a = buildAuthorization({ from: FROM, to: TO, value: "1000", nowSec: NOW, maxTimeoutSeconds });
  return Number(a.validBefore) - NOW;
}

describe("pay-window EVM validBefore", () => {
  test("売り手が 300 のとき validBefore は今+300", () => {
    assert.equal(evmValidBeforeDelta(300), 300);
  });

  test("売り手が 1800・100000 のとき validBefore は今+300 で頭打ち", () => {
    assert.equal(evmValidBeforeDelta(1800), 300);
    assert.equal(evmValidBeforeDelta(100_000), 300);
  });

  test("売り手が 120・60 のときその値", () => {
    assert.equal(evmValidBeforeDelta(120), 120);
    assert.equal(evmValidBeforeDelta(60), 60);
  });

  test("売り手が 30 のとき 60（下限）", () => {
    assert.equal(evmValidBeforeDelta(30), 60);
  });

  test("値が無いとき 120", () => {
    assert.equal(evmValidBeforeDelta(undefined), 120);
  });
});

describe("pay-window Stellar 窓", () => {
  test("Stellar で値が無いとき 60", () => {
    assert.equal(stellarAuthorizationWindow(undefined), 60);
  });

  test("Stellar で 300 なら 300", () => {
    assert.equal(stellarAuthorizationWindow(300), 300);
  });
});

describe("pay-window XRPL ledger", () => {
  test("XRPL で 300 のとき ledger は 300 秒ぶん +2", () => {
    assert.equal(lastLedgerOffset(300), Math.ceil(300 / XRPL_LEDGER_INTERVAL_SECONDS) + 2);
  });

  test("XRPL で未指定のとき DEFAULT 120 秒ぶん +2", () => {
    assert.equal(lastLedgerOffset(undefined), Math.ceil(120 / XRPL_LEDGER_INTERVAL_SECONDS) + 2);
  });
});

describe("pay-window 残高の履歴", () => {
  // 実の履歴: このウォレットは 2026-09-13T00:00:53Z から 275、2026-09-15T23:11:29Z から 60000275（基本単位）。
  const TOPPED_UP_AT = Date.parse("2026-09-15T23:11:29Z");
  const fundsWhenSignedBefore = (seconds: number) =>
    payerFundsAtSigning({
      network: "eip155:8453",
      payer: "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670",
      attemptedAt: new Date(TOPPED_UP_AT - seconds * 1000).toISOString(),
      amountUnits: "10000",
    });

  test("署名の 200 秒後・300 秒後に残高が戻ったら short と言わない", () => {
    assert.equal(fundsWhenSignedBefore(200), "unknown");
    assert.equal(fundsWhenSignedBefore(300), "unknown");
  });

  test("署名から 11 分たっても残高が戻らなければ short", () => {
    assert.equal(fundsWhenSignedBefore(660), "short");
  });
});
