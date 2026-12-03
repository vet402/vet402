import assert from "node:assert/strict";
import { test } from "node:test";
import type { Integrity13Release } from "@/lib/decision/rules-version";
import {
  BLIND_PURCHASES_FLAG_ENV,
  BLIND_WALLET_KEY_ENV,
  HIDDEN_SAMPLE_SHARE_ENV,
  HIDDEN_WALLET_ROTATION_DAYS_ENV,
  BLIND_L1_USER_AGENT,
  VET402_L1_USER_AGENT,
  blindPurchasesBaseEligible,
  blindPurchasesDateGateOpen,
  blindSampleHit,
  blindUntilFrom,
  hiddenSampleShare,
  hiddenWalletRotationDays,
  isBaseEvmPurchaseNetwork,
  loadBlindWalletAccount,
  resolveBlindPurchasePlan,
} from "@/lib/observatory/blind-purchase";

const TEST_PK = "0x1111111111111111111111111111111111111111111111111111111111111111";
const BLIND_PK = "0x2222222222222222222222222222222222222222222222222222222222222222";

const envOn = {
  ...process.env,
  [BLIND_PURCHASES_FLAG_ENV]: "true",
  [HIDDEN_SAMPLE_SHARE_ENV]: "1",
  [HIDDEN_WALLET_ROTATION_DAYS_ENV]: "30",
  [BLIND_WALLET_KEY_ENV]: BLIND_PK,
};

const dbStub = {} as Parameters<typeof resolveBlindPurchasePlan>[0]["db"];

const SAMPLE: Integrity13Release = {
  effectiveAtUtc: "2026-12-15T00:00:00.000Z",
  version: "2026-12-15.1",
};
const GATE_OPEN = new Date(SAMPLE.effectiveAtUtc);

test("date gate: before production effective UTC stays closed; at and after opens", () => {
  assert.equal(blindPurchasesDateGateOpen(new Date("2026-12-04T23:59:59.000Z")), false);
  assert.equal(blindPurchasesDateGateOpen(new Date("2026-12-05T00:00:00.000Z")), true);
  assert.equal(blindPurchasesBaseEligible(envOn, new Date("2026-12-04T12:00:00.000Z")), false);
  assert.equal(blindPurchasesBaseEligible(envOn, new Date("2026-12-05T00:00:00.000Z")), true);
  assert.equal(blindPurchasesDateGateOpen(new Date("2026-12-14T23:59:59.000Z"), SAMPLE), false);
  assert.equal(blindPurchasesDateGateOpen(new Date("2026-12-15T00:00:00.000Z"), SAMPLE), true);
});

test("flag off or share 0: unchanged eligibility", () => {
  assert.equal(
    blindPurchasesBaseEligible({
      ...process.env,
      [BLIND_PURCHASES_FLAG_ENV]: "false",
      [HIDDEN_SAMPLE_SHARE_ENV]: "1",
      [BLIND_WALLET_KEY_ENV]: BLIND_PK,
    }),
    false,
  );
  assert.equal(blindPurchasesBaseEligible({ ...envOn, [HIDDEN_SAMPLE_SHARE_ENV]: "0" }), false);
  assert.equal(hiddenSampleShare({ ...process.env, [HIDDEN_SAMPLE_SHARE_ENV]: undefined }), 0);
  assert.equal(hiddenWalletRotationDays(process.env), 30);
});

test("missing blind wallet key: fail-closed", () => {
  const env = { ...envOn, [BLIND_WALLET_KEY_ENV]: undefined };
  assert.equal(loadBlindWalletAccount(env), null);
  assert.equal(blindPurchasesBaseEligible(env), false);
});

test("UA strings differ and blind UA does not name vet402", () => {
  assert.notEqual(BLIND_L1_USER_AGENT, VET402_L1_USER_AGENT);
  assert.equal(/vet402/i.test(BLIND_L1_USER_AGENT), false);
});

test("automated_access_prohibited endpoint is excluded from blind plan", async () => {
  const plan = await resolveBlindPurchasePlan({
    db: dbStub,
    endpointId: "00000000-0000-0000-0000-000000000001",
    defaultAccount: loadBlindWalletAccount(envOn)!,
    acceptNetwork: "eip155:8453",
    env: envOn,
    now: GATE_OPEN,
    integrity13Release: SAMPLE,
    sampleEntropy: Buffer.from([0, 0, 0, 0]),
    automatedAccessProhibited: true,
  });
  assert.equal(plan.blind, false);
  assert.equal(plan.userAgent, VET402_L1_USER_AGENT);
});

test("base network + full eligibility yields blind row fields", async () => {
  assert.equal(isBaseEvmPurchaseNetwork("eip155:8453"), true);
  assert.equal(isBaseEvmPurchaseNetwork("eip155:5042"), false);
  const now = GATE_OPEN;
  const plan = await resolveBlindPurchasePlan({
    db: dbStub,
    endpointId: "00000000-0000-0000-0000-000000000001",
    defaultAccount: loadBlindWalletAccount({ ...process.env, [BLIND_WALLET_KEY_ENV]: TEST_PK })!,
    acceptNetwork: "eip155:8453",
    env: envOn,
    now,
    integrity13Release: SAMPLE,
    sampleEntropy: Buffer.from([0, 0, 0, 0]),
    automatedAccessProhibited: false,
  });
  assert.equal(plan.blind, true);
  assert.equal(plan.userAgent, BLIND_L1_USER_AGENT);
  assert.equal(plan.blindSalt?.length, 64);
  assert.equal(plan.blindUntil?.getTime(), blindUntilFrom(now, 30).getTime());
  assert.equal(plan.payerLabel, loadBlindWalletAccount(envOn)!.address.toLowerCase());
});

test("blindSampleHit respects share with fixed entropy", () => {
  const zero = Buffer.from([0, 0, 0, 0]);
  const max = Buffer.from([0xff, 0xff, 0xff, 0xff]);
  assert.equal(blindSampleHit(0, zero), false);
  assert.equal(blindSampleHit(1, max), true);
  assert.equal(blindSampleHit(0.5, zero), true);
  assert.equal(blindSampleHit(0.0001, max), false);
});
