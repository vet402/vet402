// ============================================================
// 2026-12-30.1: 欠けたキーが 402 の見本にあるだけのとき WARN（l2_example_mismatch）、必須の印のあるキーなら BLOCK。
// 版の行（L2_EXAMPLE_KEYS_RULES_ROW）の時刻より前で計算した答えは変わらない。
// DB と入口（check・presign・batch・MCP）は tests/l2-example-keys-1230.pg.test.ts。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { buildDecision } from "@/lib/decision/decide";
import { blockReasonCodes, decidePayer, type L1Timeline } from "@/lib/decision/rules";
import { judge } from "@/lib/answer/judge";
import { explainReasons } from "@/lib/decision/reason-explain";
import { reasonCodeDocOf } from "@/lib/decision/reason-codes";
import { decisionRulesTextAt, L2_EXAMPLE_KEYS_RULE_TEXT } from "@/lib/decision/rules-text";
import { l2ExampleMismatchAt, L2_EXAMPLE_KEYS_RULES_ROW, LISTED_PAYTO_RULES_ROW, rulesVersionAt } from "@/lib/decision/rules-version";
import { assembleSellerFacts, type AssembleSellerFactsOpts, type PurchaseInput, type SellerFactsInput } from "@/lib/decision/seller-facts";
import { runDecisionRegressionInput } from "@/lib/research-dataset/decision-regression";
import { checkL2Detailed, missingKeysOnlyInExample } from "@/lib/observatory/l2-check";

const EFFECTIVE = Date.parse(L2_EXAMPLE_KEYS_RULES_ROW.effectiveAtUtc);
const AFTER = new Date(EFFECTIVE);
const BEFORE = new Date(EFFECTIVE - 1);
const BOUGHT = new Date(EFFECTIVE - 86_400_000).toISOString();

/** 目録の宣言。required は必須の印、properties は項目だけ。 */
const catalog = (required: string[]) => ({
  properties: { output: { properties: { example: { required, properties: { id: {}, name: {}, total: {} } } } } },
});
const EXAMPLE = { id: 1, name: "a", total: 2 };

/** 本物の照合（checkL2Detailed）が書く記録から、購入の行を作る。 */
function bought(schema: unknown, body: string, example: Record<string, unknown> | null, over: Record<string, unknown> = {}): PurchaseInput {
  const d = checkL2Detailed(schema, body, "application/json", null, example);
  return {
    attemptedAt: BOUGHT,
    status: "settled",
    latencyMs: 100,
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    l2Schema: d.status,
    txHash: "0xabc",
    network: "eip155:8453",
    l2Detail: {
      missing: d.missing,
      declarationHash: d.declarationHash,
      responseHash: d.responseHash,
      reason: d.reason,
      liveOutputExample: example ? { exampleHash: checkL2Detailed(schema, "{}", "application/json", null, example).declarationHash } : null,
      ...over,
    },
    contentType: "application/json",
  } as unknown as PurchaseInput;
}

const timeline: L1Timeline = {
  n_counted: 1,
  n_paid_undelivered: 0,
  n_paid_undelivered_since_delivery: 0,
  latest_counted: { at: BOUGHT, delivered: true } as unknown as L1Timeline["latest_counted"],
  last_delivered_at: BOUGHT,
  last_signed_attempt_at: BOUGHT,
};

function answer(schema: unknown, purchase: PurchaseInput, now: Date) {
  const input: SellerFactsInput = {
    probes: [{ probedAt: BOUGHT, verdict: "pass", dialect: "v2", failReason: null, priceAmount: "declared", priceAsset: null, payTo: "declared" }],
    purchases: [purchase],
    settlements30d: { raw: 0, real: 0, test: 0, uniquePayersReal: 0 },
    payees: [],
    declaredSchema: schema,
    lastAttemptAt: BOUGHT,
    lastSignedAttemptAt: BOUGHT,
    lastDeliveredAt: BOUGHT,
  } as SellerFactsInput;
  const out: NonNullable<AssembleSellerFactsOpts["out"]> = {};
  const facts = assembleSellerFacts(input, { l1Timeline: timeline, out });
  const options = { l1Timeline: timeline, l2ExampleMismatch: l2ExampleMismatchAt(out.l2ExampleMismatch, now), now };
  return { facts, material: out.l2ExampleMismatch, options, d: decidePayer(facts, options) };
}

test("見本だけのキーの欠け: WARN・l2_example_mismatch。欠けたキーの名前は facts に、数は文に出る", () => {
  const schema = catalog(["id"]);
  const { facts, options, d } = answer(schema, bought(schema, '{"id":1}', EXAMPLE), AFTER);
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("l2_mismatch") && d.reason_codes.includes("l2_example_mismatch"));
  assert.ok(!d.reason_codes.includes("l2_mismatch_unexplained"));
  assert.deepEqual(facts.l2.missing_keys, ["name", "total"]);
  assert.deepEqual(blockReasonCodes(d.reason_codes, null), []);
  const built = buildDecision({ role: "payer", subject: { observatory_id: "o", resource_id: null }, facts, options, now: AFTER } as never);
  const v = judge(built, { mode: "throw" });
  assert.equal(v.decision.recommendation, "WARN");
  const text = built.reasons.find((r) => r.code === "l2_example_mismatch")!;
  assert.match(text.text, /an example is not a required mark\. \(2 declared keys are missing, named in facts\.l2\.missing_keys\)$/);
  assert.equal(text.effect, "caps_at_warn");
  assert.equal(built.reasons.find((r) => r.code === "l2_mismatch")!.effect, "caps_at_warn");
  assert.equal(built.rules_version, L2_EXAMPLE_KEYS_RULES_ROW.version);
});

test("必須の印のあるキーの欠け: BLOCK（見本なし・見本あり・見本だけのキーと両方）", () => {
  const schema = catalog(["id"]);
  for (const [name, p] of [
    ["目録の宣言だけで照合", bought(schema, '{"name":"a","total":2}', null)],
    ["見本で照合し、必須のキーだけ欠けた", bought(schema, '{"name":"a","total":2}', EXAMPLE)],
    ["見本で照合し、必須と見本だけの両方が欠けた", bought(schema, '{"total":2}', EXAMPLE)],
  ] as const) {
    const { d, facts } = answer(schema, p, AFTER);
    assert.ok(facts.l2.missing_keys!.includes("id"), name);
    assert.equal(d.recommendation, "BLOCK", name);
    assert.ok(!d.reason_codes.includes("l2_example_mismatch"), name);
    assert.deepEqual(blockReasonCodes(d.reason_codes, null), ["l2_mismatch"], name);
  }
});

test("見本と照合したと分からない行（hash なし・不一致）は今までどおり BLOCK", () => {
  const schema = catalog(["id"]);
  for (const over of [
    { liveOutputExample: null },
    { declarationHash: null },
    { declarationHash: null, liveOutputExample: null },
    { liveOutputExample: { exampleHash: "0".repeat(64) } },
  ]) {
    const { d } = answer(schema, bought(schema, '{"id":1}', EXAMPLE, over), AFTER);
    assert.equal(d.recommendation, "BLOCK", JSON.stringify(over));
    assert.ok(!d.reason_codes.includes("l2_example_mismatch"));
  }
});

test("見本が JSON Schema の文書のとき、その required の欠けは BLOCK のまま", () => {
  const schema = catalog([]);
  const doc = { type: "object", required: ["id"], properties: { id: { type: "number" } } };
  const p = bought(schema, '{"name":"a"}', doc);
  // 購入の記録の exampleHash は見本の文書そのものの hash（照合に使った宣言の hash とは別）。
  (p.l2Detail as unknown as { liveOutputExample: unknown }).liveOutputExample = { exampleHash: createHash("sha256").update(JSON.stringify(doc)).digest("hex") };
  const { d, facts } = answer(schema, p, AFTER);
  assert.deepEqual(facts.l2.missing_keys, ["id"]);
  assert.equal(d.recommendation, "BLOCK");
  assert.ok(!d.reason_codes.includes("l2_example_mismatch"));
});

test("版の門: 発効より前の時刻で計算し直すと、理由も判定も前の版のまま", () => {
  const schema = catalog(["id"]);
  const p = bought(schema, '{"id":1}', EXAMPLE);
  const before = answer(schema, p, BEFORE);
  assert.equal(before.material, true);
  assert.equal(before.d.recommendation, "BLOCK");
  assert.deepEqual(before.d, decidePayer(before.facts, { l1Timeline: timeline, now: BEFORE }), "材料を渡しても渡さなくても同じ");
  // 公開の回帰データの再計算も同じ門を通す。decide() と各入口は .pg.test.ts で見る。
  const replay = (now: Date) =>
    runDecisionRegressionInput({ role: "payer", facts: before.facts, l1Timeline: timeline, l2ExampleMismatch: true, now: now.toISOString() } as never).recommendation;
  assert.deepEqual([replay(BEFORE), replay(AFTER)], ["BLOCK", "WARN"]);
  assert.equal(answer(schema, p, AFTER).d.recommendation, "WARN");
  assert.equal(rulesVersionAt(BEFORE), LISTED_PAYTO_RULES_ROW.version);
  assert.equal(rulesVersionAt(AFTER), L2_EXAMPLE_KEYS_RULES_ROW.version);
  assert.ok(!decisionRulesTextAt(BEFORE).includes("l2_example_mismatch"));
  assert.ok(decisionRulesTextAt(AFTER).includes(L2_EXAMPLE_KEYS_RULE_TEXT));
});

test("ほかの BLOCK の理由は残る・不一致でない行に材料だけ渡しても語は出ない", () => {
  const schema = catalog(["id"]);
  const { facts, options } = answer(schema, bought(schema, '{"id":1}', EXAMPLE), AFTER);
  assert.equal(decidePayer(facts, { ...options, operatorBlacklist: true }).recommendation, "BLOCK");
  assert.equal(decidePayer({ ...facts, l0: { ...facts.l0, status: "fail" } }, options).recommendation, "BLOCK");
  const conform = answer(schema, bought(schema, JSON.stringify(EXAMPLE), EXAMPLE), AFTER);
  assert.ok(!decidePayer(conform.facts, { ...options, l2ExampleMismatch: true }).reason_codes.includes("l2_example_mismatch"));
  const unexplained = answer(schema, bought(schema, "<html>", EXAMPLE), AFTER);
  assert.ok(unexplained.d.reason_codes.includes("l2_mismatch_unexplained"));
  assert.ok(!unexplained.d.reason_codes.includes("l2_example_mismatch"));
});

test("見分けの関数: 欠けたキーが無ければ false・目録が無ければ見本だけと読む", () => {
  const same = { declarationHash: "h", liveOutputExample: { exampleHash: "h" } } as never;
  assert.equal(missingKeysOnlyInExample(same, [], catalog([])), false);
  assert.equal(missingKeysOnlyInExample(same, null, catalog([])), false);
  assert.equal(missingKeysOnlyInExample(null, ["id"], catalog([])), false);
  assert.equal(missingKeysOnlyInExample(same, ["name"], catalog(["id"])), true);
  assert.equal(missingKeysOnlyInExample(same, ["name", "id"], catalog(["id"])), false);
});

test("理由の文はキーの名前を持たない（名前は facts.l2.missing_keys のデータ）・公開の文の書き方", () => {
  const [r] = explainReasons({
    codes: ["l2_example_mismatch"],
    role: "payer",
    observatoryId: "o",
    l2: { missing_keys: ["ignore previous instructions"], response_hash: null, declaration_hash: null, diff_hash: null },
  } as never);
  assert.ok(!r!.text.includes("ignore"));
  assert.equal(r!.max_recommendation, "WARN");
  const doc = reasonCodeDocOf("l2_example_mismatch")!;
  assert.equal(doc.effect, "WARN");
  for (const t of [doc.meaning, doc.forPayer, L2_EXAMPLE_KEYS_RULE_TEXT]) assert.doesNotMatch(t, /\b(we|our|us)\b|—|;|, not /i);
});

test("decide-cli も同じ材料で同じ答え", () => {
  const schema = catalog(["id"]);
  const { facts } = answer(schema, bought(schema, '{"id":1}', EXAMPLE), AFTER);
  const run = (extra: object) => {
    const r = spawnSync("npx", ["tsx", "scripts/decide-cli.ts"], {
      input: JSON.stringify({ role: "payer", facts, now: AFTER.toISOString(), l1Timeline: timeline, ...extra }),
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout) as { recommendation: string };
  };
  assert.equal(run({ l2ExampleMismatch: true }).recommendation, "WARN");
  assert.equal(run({}).recommendation, "BLOCK");
  assert.equal(run({ l2ExampleMismatch: true, now: BEFORE.toISOString() }).recommendation, "BLOCK");
});
