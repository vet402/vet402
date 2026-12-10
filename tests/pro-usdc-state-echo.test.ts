/**
 * K5: a log read that throws, and a node that answers the latest authorization
 * state for every past block, are not proof the nonce was used before the window.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveProUsdcAuthorization } from "@/lib/billing/pro-usdc-confirm";
import { PRO_USDC_PAY_TO, PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import { FakeBaseChain, payer } from "./helpers/pro-usdc-fakes";

const T0 = Date.parse("2026-12-10T00:00:00.000Z");

function windowAt(nowSec: number) {
  return { validAfter: nowSec - 600, validBefore: nowSec + 600 };
}

test("logs throw and every past block state is true: stay pending, do not fail", async () => {
  let now = Math.floor(T0 / 1000);
  const chain = new FakeBaseChain(() => now);
  const nonce = `0x${"e1".repeat(32)}` as `0x${string}`;
  const terms = windowAt(now);
  const used = chain.use({
    from: payer.address,
    to: PRO_USDC_PAY_TO,
    value: PRO_USDC_PRICE_ATOMIC,
    nonce,
    ...terms,
  });
  assert.equal(used.ok, true);
  now += 7_200;
  chain.faults.add("authorizationLogs");
  chain.echoLatestState = true;
  const out = await resolveProUsdcAuthorization(
    {
      payer: payer.address.toLowerCase() as `0x${string}`,
      nonce,
      payTo: PRO_USDC_PAY_TO,
      amountAtomic: PRO_USDC_PRICE_ATOMIC,
      validAfterSec: terms.validAfter,
      validBeforeSec: terms.validBefore,
    },
    { chain, budgetMs: 15_000 },
  );
  assert.equal(out.kind, "pending");
  if (out.kind === "pending") assert.equal(out.reason, "authorization_logs_unreadable");
});

test("readable empty logs and latest state echoed for past blocks: stay pending", async () => {
  let now = Math.floor(T0 / 1000);
  const chain = new FakeBaseChain(() => now);
  const nonce = `0x${"e2".repeat(32)}` as `0x${string}`;
  const terms = windowAt(now);
  const used = chain.use({
    from: payer.address,
    to: PRO_USDC_PAY_TO,
    value: PRO_USDC_PRICE_ATOMIC,
    nonce,
    ...terms,
  });
  assert.equal(used.ok, true);
  now += 7_200;
  chain.logsMissing = true;
  chain.echoLatestState = true;
  const out = await resolveProUsdcAuthorization(
    {
      payer: payer.address.toLowerCase() as `0x${string}`,
      nonce,
      payTo: PRO_USDC_PAY_TO,
      amountAtomic: PRO_USDC_PRICE_ATOMIC,
      validAfterSec: terms.validAfter,
      validBeforeSec: terms.validBefore,
    },
    { chain, budgetMs: 15_000 },
  );
  assert.equal(out.kind, "pending");
  if (out.kind === "pending") assert.equal(out.reason, "authorization_state_not_historical");
});

test("cancel before the window with a historical false earlier block is failed", async () => {
  const signedAt = Math.floor(T0 / 1000);
  let now = signedAt;
  const chain = new FakeBaseChain(() => now);
  const nonce = `0x${"e3".repeat(32)}` as `0x${string}`;
  const terms = windowAt(signedAt);
  now = terms.validAfter - 60;
  const canceled = chain.cancel(payer.address, nonce);
  assert.equal(canceled.ok, true);
  now = signedAt + 7_200;
  const out = await resolveProUsdcAuthorization(
    {
      payer: payer.address.toLowerCase() as `0x${string}`,
      nonce,
      payTo: PRO_USDC_PAY_TO,
      amountAtomic: PRO_USDC_PRICE_ATOMIC,
      validAfterSec: terms.validAfter,
      validBeforeSec: terms.validBefore,
    },
    { chain, budgetMs: 15_000 },
  );
  assert.equal(out.kind, "failed");
  if (out.kind === "failed") assert.equal(out.reason, "consumed_before_window");
});
