// pay-window（2026-12-26）: 試し買いの署名 validBefore が設計表どおりになること。
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { payerFundsAtSigning } from "@/lib/observatory/payer-balance-history";
import { buildAuthorization } from "@/lib/observatory/x402-payer";
import { stellarAuthorizationWindow } from "@/lib/observatory/stellar402-payer";
import { lastLedgerOffset, XRPL_LEDGER_INTERVAL_SECONDS } from "@/lib/observatory/xrpl402-payer";
import { LATE_SETTLEMENT_WINDOW_MINUTES } from "@/lib/settlements/recover-late";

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

describe("pay-window recover-late と残高", () => {
  test("決まらなかった支払いが 280 秒後に決済しても 30 分窓に入る", () => {
    assert.ok(280 / 60 < LATE_SETTLEMENT_WINDOW_MINUTES);
  });

  test("残高が署名の約 90 秒後に戻るとき short と言わない", () => {
    const attemptedAt = "2026-09-15T23:10:00.000Z";
    const verdict = payerFundsAtSigning({
      network: "eip155:8453",
      payer: "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670",
      attemptedAt,
      amountUnits: "50000000",
    });
    assert.equal(verdict, "unknown");
  });
});