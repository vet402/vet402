// 売り手の依頼による購入は盲検の抽選に入れない（2026-12-21）。
// 割合 1 でも依頼の購入は公開の財布と vet402 の UA。普通の巡回は従来どおり盲検になりうる。
// 売り手頁の「公開の結果がまだ無い」文は、伏せた行の有無で変えない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Integrity13Release } from "@/lib/decision/rules-version";
import {
  BLIND_PURCHASES_FLAG_ENV,
  BLIND_WALLET_KEY_ENV,
  HIDDEN_SAMPLE_SHARE_ENV,
  HIDDEN_WALLET_ROTATION_DAYS_ENV,
  BLIND_L1_USER_AGENT,
  VET402_L1_USER_AGENT,
  l1CandidateMayEnterBlindSample,
  loadBlindWalletAccount,
  resolveBlindPurchasePlan,
} from "@/lib/observatory/blind-purchase";
import { SELLER_PLAN_WEEKLY_REQUEST_PREFIX } from "@/lib/observatory/seller-plan-weekly-retest";
import { retestNoPurchaseSentence } from "@/app/sellers/[host]/RetestRequestsSection";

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

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("seller-request purchase cannot enter the blind sample even when share is 1", () => {
  assert.equal(
    l1CandidateMayEnterBlindSample({
      sellerRequest: { id: "lonestaroracle-2026-12-20-content-repurpose" },
      weeklyRequestPrefix: SELLER_PLAN_WEEKLY_REQUEST_PREFIX,
    }),
    false,
  );
  assert.equal(
    l1CandidateMayEnterBlindSample({
      sellerRequest: { id: "plan-weekly:lonestaroracle.xyz:0:0" },
      priorityRetestId: `${SELLER_PLAN_WEEKLY_REQUEST_PREFIX}lonestaroracle.xyz:0:0`,
      weeklyRequestPrefix: SELLER_PLAN_WEEKLY_REQUEST_PREFIX,
    }),
    false,
  );
});

test("ordinary catalog purchase may still enter the blind sample", () => {
  assert.equal(
    l1CandidateMayEnterBlindSample({
      weeklyRequestPrefix: SELLER_PLAN_WEEKLY_REQUEST_PREFIX,
    }),
    true,
  );
});

test("paid priority retest still cannot enter the blind sample", () => {
  assert.equal(
    l1CandidateMayEnterBlindSample({
      priorityRetestId: "11111111-1111-1111-1111-111111111111",
      weeklyRequestPrefix: SELLER_PLAN_WEEKLY_REQUEST_PREFIX,
    }),
    false,
  );
});

test("ordinary purchase with share 1 still yields a blind plan", async () => {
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
});

test("l1-runner keeps seller-request purchases off the blind lottery and uses the public wallet", () => {
  const src = read("src/lib/observatory/l1-runner.ts");
  const purchaseOneStart = src.indexOf("async function purchaseOne");
  const purchaseOne = src.slice(purchaseOneStart, src.indexOf("\nasync function ", purchaseOneStart + 1));
  assert.match(purchaseOne, /l1CandidateMayEnterBlindSample/);
  assert.match(purchaseOne, /sellerRequest:\s*candidate\.sellerRequest/);
  const allowedAt = purchaseOne.indexOf("l1CandidateMayEnterBlindSample");
  const unpaidUaAt = purchaseOne.indexOf("blindPurchasesBaseEligible()");
  const planAt = purchaseOne.indexOf("resolveBlindPurchasePlan");
  assert.ok(allowedAt >= 0 && unpaidUaAt > allowedAt, "blind UA lottery runs only after the seller-request gate");
  assert.ok(planAt > allowedAt, "wallet lottery runs only after the seller-request gate");
  assert.match(purchaseOne, /blindSampleAllowed[\s\S]{0,200}resolveBlindPurchasePlan/);
  assert.equal(VET402_L1_USER_AGENT.includes("vet402"), true);
});

test("retest no-purchase sentences stay true when a purchase is hidden", () => {
  assert.equal(
    retestNoPurchaseSentence({ expiresOn: "2027-01-06" }, "2026-12-06"),
    "No public result yet. The request is open until 2027-01-06.",
  );
  assert.equal(
    retestNoPurchaseSentence({ expiresOn: "2026-12-01" }, "2026-12-06"),
    "No public result was recorded before the request closed on 2026-12-01.",
  );
  for (const sentence of [
    retestNoPurchaseSentence({ expiresOn: "2027-01-06" }, "2026-12-06"),
    retestNoPurchaseSentence({ expiresOn: "2026-12-01" }, "2026-12-06"),
  ]) {
    assert.doesNotMatch(sentence, /\b(we|our|us)\b/i);
    assert.equal(sentence.includes("—"), false);
    assert.equal(sentence.includes(";"), false);
    assert.doesNotMatch(sentence, /blind|hidden|wallet|Not bought yet|No purchase was recorded/i);
  }
});
