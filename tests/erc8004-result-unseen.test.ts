// R3-2（2026-12-08）: ERC-8004 の outcome に result_unseen（settled の 202 Accepted・HTTP なし）を足し、率の分母から外す。
// 境目は 2026-W50（2026-12-07 の週・12/08 執行部の判断。W50 はまだ鎖に送っていない）。それより前の週（鎖に送った
// 2026-W46 と、直前の 2026-W49）は出力が 1 バイトも変わらないことを、切り替え前のコード（origin/main）が同じ行から
// 出した sha256 で固定する（W49 は 12/08 に origin/main 2271170e で同じ gen を回して出した）。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildErc8004FeedbackDocument,
  buildWeeklySummary,
  deliveryOutcome,
  ERC8004_RESULT_UNSEEN_FROM_WEEK,
  isoWeekUtcBounds,
  sha256HexUtf8,
} from "@/lib/observatory/erc8004-feedback";
import { computeAttestPopulation, planAttestAgent } from "@/lib/observatory/erc8004-attest";
import { weekRows, WEEKS } from "./fixtures/erc8004-result-unseen-rows";

// origin/main 441a3ac8 の buildWeeklySummary / buildErc8004FeedbackDocument で出した値（scratchpad の gen.ts・12/08）。
const BEFORE: Record<"2026-W46" | "2026-W49" | "2026-W50", { weekly: string; docs: string }> = {
  "2026-W46": {
    weekly: "cf2759b7734601172bc24d61dddca6cd58843145ee9a1be2a62d770c9583463d",
    docs: "314b37ffad3b9c95cd4c8f0db3a688213d0336781ebfaa762784c61ade584f6c",
  },
  "2026-W49": {
    weekly: "49c9630d6438caaad6aad39e69ef8bdc68884741e52bdacbfad4d7d11c91e95e",
    docs: "3779c5d0a33c4fd638eb02478ddb73dd6db5e636bd4fd335d5f1478c0d06d31b",
  },
  // W50 は切り替えの週になったので、切り替え前の値と食い違うこと（変わること）を確かめるのに使う。
  "2026-W50": {
    weekly: "74c1d1e1ca9fe3f09e4d68a33cd86d4701e14ae1d9a6a8cd5cf7965a1a79e194",
    docs: "6f2480eb65a5c90590308c7d3cd0d558e6e6afbcba140d145f10b8f821445b8d",
  },
};

function canonicalWeekly(week: keyof typeof WEEKS): { canonical: string; body: Record<string, unknown> } {
  const w = WEEKS[week];
  const s = buildWeeklySummary({
    agentCaip: "eip155:8453:94639",
    week,
    period: { from: w.monday, to: w.sunday },
    rows: weekRows(w.monday, w.prefix),
    issuedAt: "2026-12-08T00:00:00.000Z",
  });
  // 公開の経路（weekly route.ts）と同じく contentSha256 を除いた本文。
  const body: Record<string, unknown> = { ...s };
  delete body.contentSha256;
  return { canonical: JSON.stringify(body), body };
}

function docsHash(week: keyof typeof WEEKS): string {
  const w = WEEKS[week];
  return sha256HexUtf8(
    weekRows(w.monday, w.prefix)
      .map((r) => buildErc8004FeedbackDocument(r, "2026-12-08T00:00:00.000Z")!.contentSha256)
      .join(","),
  );
}

test("the switch week is 2026-W50 and starts 2026-12-07T00:00Z (the week of 2026-12-08, not sent on-chain)", () => {
  assert.equal(ERC8004_RESULT_UNSEEN_FROM_WEEK, "2026-W50");
  assert.equal(isoWeekUtcBounds(ERC8004_RESULT_UNSEEN_FROM_WEEK)!.start.toISOString(), "2026-12-07T00:00:00.000Z");
});

for (const week of ["2026-W46", "2026-W49"] as const) {
  test(`${week}: weekly JSON and per-purchase feedback documents are byte-identical to before the switch`, () => {
    const { canonical, body } = canonicalWeekly(week);
    assert.equal(sha256HexUtf8(canonical), BEFORE[week].weekly);
    assert.equal(docsHash(week), BEFORE[week].docs);
    assert.ok(!canonical.includes("result_unseen") && !canonical.includes("resultUnseen"));
    assert.deepEqual(body.population, { purchases: 7, delivered: 2, deliveredRate: 28.57 });
    const w = WEEKS[week];
    for (const r of weekRows(w.monday, w.prefix)) assert.notEqual(deliveryOutcome(r).outcome, "result_unseen");
  });

  test(`${week}: attest population is unchanged (40%, value 4000)`, () => {
    const w = WEEKS[week];
    const pop = computeAttestPopulation(weekRows(w.monday, w.prefix), week);
    assert.equal(pop.judged, 5);
    assert.equal(pop.resultUnseen, 0);
    assert.equal(pop.ratePercent, 40);
    assert.equal(pop.value, 4000n);
  });
}

for (const week of ["2026-W50", "2026-W51"] as const) {
  test(`${week}: 202 Accepted and no-HTTP rows are result_unseen and out of both denominators`, () => {
    const w = WEEKS[week];
    const rows = weekRows(w.monday, w.prefix);
    assert.deepEqual(
      rows.map((r) => deliveryOutcome(r).outcome),
      ["delivered", "not_delivered", "result_unseen", "result_unseen", "inconclusive", "delivered", "not_delivered"],
    );
    const { body } = canonicalWeekly(week);
    // 7 行 − 結果未確認 2 = 5 が分母（届いた 2）。
    assert.deepEqual(body.population, { purchases: 7, delivered: 2, resultUnseen: 2, deliveredRate: 40 });
    const pop = computeAttestPopulation(rows, week);
    // settled 6 − 保留の 4xx 1 − 結果未確認 2 = 3（届いた 2）。
    assert.equal(pop.resultUnseen, 2);
    assert.equal(pop.judged, 3);
    assert.equal(pop.ratePercent, 66.67);
    assert.equal(pop.value, 6667n);
  });
}

test("2026-W50 is the switch week: its weekly JSON no longer matches the pre-switch bytes (not sent on-chain yet)", () => {
  assert.notEqual(sha256HexUtf8(canonicalWeekly("2026-W50").canonical), BEFORE["2026-W50"].weekly);
});

test("planAttestAgent passes the week, so the on-chain value switches only from 2026-W50", () => {
  const match = { agentId: "94639", chainId: "eip155:8453", matchKind: "agent_wallet" } as Parameters<typeof planAttestAgent>[0]["match"];
  for (const [week, value] of [["2026-W49", 4000n], ["2026-W50", 6667n], ["2026-W51", 6667n]] as const) {
    const w = WEEKS[week];
    const plan = planAttestAgent({
      match,
      week,
      siteOrigin: "https://vet402.com",
      rows: weekRows(w.monday, w.prefix),
      canonicalWeeklyBody: canonicalWeekly(week).canonical,
    });
    assert.ok(!("skipReason" in plan));
    assert.equal(plan.value, value);
  }
});

test("computeAttestPopulation without a week keeps the old denominator", () => {
  const w = WEEKS["2026-W51"];
  assert.equal(computeAttestPopulation(weekRows(w.monday, w.prefix)).ratePercent, 40);
});

test("2026-W50: 202 の後に取りに行って届いた行は delivered（材料の行に async_result_delivered）。W49 の行は変えない", () => {
  const w50 = weekRows(WEEKS["2026-W50"].monday, WEEKS["2026-W50"].prefix);
  w50[2] = { ...w50[2]!, async_result_delivered: true };
  assert.equal(deliveryOutcome(w50[2]!).outcome, "delivered");
  const pop = computeAttestPopulation(w50, "2026-W50");
  // settled 6 − 保留 1 − 結果未確認 1 = 4（届いた 3）。
  assert.equal(pop.delivered, 3);
  assert.equal(pop.resultUnseen, 1);
  assert.equal(pop.judged, 4);
  const w49 = weekRows(WEEKS["2026-W49"].monday, WEEKS["2026-W49"].prefix);
  const before = deliveryOutcome(w49[2]!).outcome;
  w49[2] = { ...w49[2]!, async_result_delivered: true };
  assert.equal(deliveryOutcome(w49[2]!).outcome, before, "W50 より前の行は前のまま");
  assert.equal(docsHash("2026-W49"), BEFORE["2026-W49"].docs);
  const w46 = weekRows(WEEKS["2026-W46"].monday, WEEKS["2026-W46"].prefix);
  w46[2] = { ...w46[2]!, async_result_delivered: true };
  assert.equal(deliveryOutcome(w46[2]!).outcome, "not_delivered", "W46 の 202 の行は、印があっても前のまま not_delivered");
  assert.equal(docsHash("2026-W46"), BEFORE["2026-W46"].docs, "鎖に送った W46 は 1 バイトも変えない");
});
