// decideVerdict の守る条件を、検査の全組み合わせで確かめる。
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideVerdict } from "@/lib/erc8004-check/verdict";
import type { Erc8004CheckChecks, Erc8004CheckTriState } from "@/lib/erc8004-check/types";

const TRI: Erc8004CheckTriState[] = ["pass", "fail", "unknown"];
const ALL_PASS: Erc8004CheckChecks = {
  tx_exists: "pass",
  to_matches_agent_payTo_or_wallet: "pass",
  from_matches_client: "pass",
  amount: "pass",
  token: "pass",
  block_time: "pass",
  feedback_hash: "pass",
};

test("every combination: mismatch only from a failed check, verified words only when the transaction was read", () => {
  let n = 0;
  for (const feedback_hash of TRI)
    for (const tx_exists of TRI)
      for (const to of TRI)
        for (const from_matches_client of TRI)
          for (const amount of TRI)
            for (const token of TRI)
              for (const recipientUnconfirmed of [false, true])
                for (const amountStated of [false, true]) {
                  const checks: Erc8004CheckChecks = {
                    ...ALL_PASS, feedback_hash, tx_exists, to_matches_agent_payTo_or_wallet: to, from_matches_client, amount, token,
                  };
                  for (const txFailed of [false, true])
                    for (const feedbackOnChainData of [false, true]) {
                  const got = decideVerdict(checks, tx_exists === "pass", { recipientUnconfirmed, amountStated, txFailed, feedbackOnChainData });
                  const label = JSON.stringify({ checks, recipientUnconfirmed, amountStated, txFailed, feedbackOnChainData, got });
                  const failed = [
                    ...(feedback_hash === "fail" ? ["feedback_hash"] : []),
                    ...(txFailed ? ["tx_failed"] : []),
                    ...(tx_exists === "fail" ? ["tx_not_found"] : []),
                    ...(to === "fail" ? ["recipient"] : []),
                    ...(amount === "fail" ? ["amount"] : []),
                    ...(token === "fail" ? ["token"] : []),
                  ];
                  assert.equal(got.verdict === "mismatch", failed.length > 0, label);
                  assert.deepEqual(got.reasons ?? [], failed, label);
                  assert.equal(got.verdict === "unreadable", got.unreadable_reason !== undefined, label);
                  if (got.verdict.startsWith("verified")) {
                    assert.ok(feedback_hash === "pass" || feedbackOnChainData, label);
                    assert.equal(tx_exists, "pass", label);
                    assert.equal(recipientUnconfirmed, false, label);
                    assert.equal(txFailed, false, label);
                  }
                  if (got.verdict === "verified") {
                    assert.ok(to === "pass" && from_matches_client === "pass" && token === "pass", label);
                    assert.ok(amount === "pass" || (amount === "unknown" && !amountStated), label);
                  }
                  n++;
                    }
                }
  assert.equal(n, 3 ** 6 * 4 * 4);
});

test("reverted payment is mismatch with tx_failed while tx_exists stays pass", () => {
  const checks: Erc8004CheckChecks = { ...ALL_PASS, feedback_hash: "pass", tx_exists: "pass" };
  assert.deepEqual(decideVerdict(checks, false, { txFailed: true }), { verdict: "mismatch", reasons: ["tx_failed"] });
});

test("zero-hash on-chain data URI allows verified when other checks pass", () => {
  assert.deepEqual(
    decideVerdict({ ...ALL_PASS, feedback_hash: "unknown" }, true, { feedbackOnChainData: true, amountStated: false }),
    { verdict: "verified" },
  );
});

test("a proof that states no amount is verified when everything else passes", () => {
  assert.deepEqual(decideVerdict({ ...ALL_PASS, amount: "unknown" }, true, { amountStated: false }), { verdict: "verified" });
});

test("a stated amount that could not be read is not verified, and a missing flag is treated as stated", () => {
  for (const opts of [{ amountStated: true }, {}])
    assert.deepEqual(decideVerdict({ ...ALL_PASS, amount: "unknown" }, true, opts), {
      verdict: "unreadable",
      unreadable_reason: "payment_tx_unreadable",
    });
});
