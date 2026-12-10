// D2 S4（2026-12-10）: 層の状態は表から（src/lib/answer/layers.ts）。D13〜D15 の型を固定する。
import { test } from "node:test";
import assert from "node:assert/strict";
import { LAYER_ROWS, layersOf } from "@/lib/answer/layers";
import { REASON_CODES } from "@/lib/decision/reason-codes";
import { layerVerdictsFromCheck } from "@/lib/verdict/layers";

const l1 = (codes: string[]) => layersOf(codes.map((code) => ({ code }))).l1.state;

test("表は REASON_CODES の全ての行を持ち、余分な行が無い", () => {
  assert.deepEqual(Object.keys(LAYER_ROWS).sort(), REASON_CODES.map((r) => r.code).sort());
});

test("telnyx 型: [l1_stale] だけは L1 stale（FAIL ではない）・D13", () => {
  assert.equal(l1(["l0_pass", "l1_stale", "l2_undeclared"]), "stale");
});

test("[l1_delivered, l1_paid_not_delivered] は fail（並び順に頼らない）・D14", () => {
  assert.equal(l1(["l1_delivered", "l1_paid_not_delivered"]), "fail");
  assert.equal(l1(["l1_paid_not_delivered", "l1_delivered"]), "fail");
});

test("[l1_stale, l1_latest_failed] は fail（stale に隠れない）・D15", () => {
  assert.equal(l1(["l1_stale", "l1_latest_failed"]), "fail");
  assert.equal(l1(["l1_latest_failed", "l1_stale"]), "fail");
});

test("[l1_delivered, l1_stale] は stale、l1_delivered だけは pass", () => {
  assert.equal(l1(["l1_delivered", "l1_stale"]), "stale");
  assert.equal(l1(["l1_delivered"]), "pass");
  assert.equal(l1(["l1_not_attempted", "l1_waived_by_operator"]), "unverified");
});

test("L0 は facts.l0.status をそのまま使う・条件の層は効き目で fail / unverified", () => {
  const L = layersOf([{ code: "l0_pass" }, { code: "operator_blacklist", effect: "sets_block" }, { code: "offer_drifting" }], { l0Status: "fail" });
  assert.equal(L.l0.state, "fail");
  assert.equal(L.terms.state, "fail");
  assert.deepEqual(L.terms.decided_by, ["operator_blacklist"]);
  assert.equal(layersOf([{ code: "offer_drifting" }]).terms.state, "unverified");
  assert.equal(layersOf([{ code: "payto_changed_declared" }]).terms.state, "not_applicable");
});

test("カードの帯（layerVerdictsFromCheck）も同じ表: stale を出し、D14・D15 は fail", () => {
  assert.equal(layerVerdictsFromCheck({ reason_codes: ["l0_pass", "l1_stale", "l2_undeclared"], l0_status: "pass" }).l1, "stale");
  assert.equal(layerVerdictsFromCheck({ reason_codes: ["l1_delivered", "l1_paid_not_delivered"], l0_status: "pass" }).l1, "fail");
  assert.equal(layerVerdictsFromCheck({ reason_codes: ["l1_stale", "l1_latest_failed"], l0_status: "pass" }).l1, "fail");
  // 宣言の無い L2 は以前と同じく「測っていない」印
  assert.equal(layerVerdictsFromCheck({ reason_codes: ["l2_undeclared"], l0_status: "pass" }).l2, "unverified");
});
