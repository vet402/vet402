// ============================================================
// DECISION_REGRESSION_SCHEMA、DecisionRegressionInput、DecisionRegressionExpected、DecisionRegressionCase、DecisionRegressionDataset、runDecisionRegressionInput、assertDecisionRegressionCase を export する。
// 入口: DECISION_REGRESSION_SCHEMA、DecisionRegressionInput、DecisionRegressionExpected、DecisionRegressionCase、DecisionRegressionDataset、runDecisionRegressionInput、assertDecisionRegressionCase。
// ============================================================
import { decidePayee, decidePayer, type PayerOptions } from "@/lib/decision/rules";
import { l2ExampleMismatchAt, RESEARCH_DATASET_RULES_AT, rulesVersionAt } from "@/lib/decision/rules-version";
import type { BuyerFacts, SellerFacts } from "@/lib/decision/types";

export const DECISION_REGRESSION_SCHEMA = "vet402.decision-regression/1" as const;

export type DecisionRegressionInput = {
  role: "payer" | "payee";
  facts: SellerFacts | BuyerFacts;
  now?: string;
  callerDialect?: PayerOptions["callerDialect"];
  allowWithoutL1?: boolean;
  operatorBlacklist?: boolean;
  dataDepth?: PayerOptions["dataDepth"];
  l1NotCounted?: PayerOptions["l1NotCounted"];
  l0UnverifiedCause?: string | null;
  l1Timeline?: PayerOptions["l1Timeline"];
  l2ConformNoRequiredKeys?: boolean;
  l2ExampleMismatch?: boolean;
};

export type DecisionRegressionExpected = {
  recommendation: string;
  reason_codes: string[];
  formula_version: string;
};

export type DecisionRegressionCase = {
  id: string;
  input: DecisionRegressionInput;
  expected: DecisionRegressionExpected;
};

export type DecisionRegressionDataset = {
  schema: typeof DECISION_REGRESSION_SCHEMA;
  formula_version: string;
  description: string;
  cases: DecisionRegressionCase[];
};

export function runDecisionRegressionInput(input: DecisionRegressionInput): DecisionRegressionExpected {
  if (input.role === "payer") {
    const options: PayerOptions = {};
    if (input.now !== undefined) options.now = new Date(input.now);
    if (input.callerDialect !== undefined) options.callerDialect = input.callerDialect;
    if (input.allowWithoutL1 !== undefined) options.allowWithoutL1 = input.allowWithoutL1;
    if (input.operatorBlacklist !== undefined) options.operatorBlacklist = input.operatorBlacklist;
    if (input.dataDepth !== undefined) options.dataDepth = input.dataDepth;
    if (input.l1NotCounted !== undefined) options.l1NotCounted = input.l1NotCounted;
    if (input.l0UnverifiedCause !== undefined) options.l0UnverifiedCause = input.l0UnverifiedCause;
    if (input.l1Timeline !== undefined) options.l1Timeline = input.l1Timeline;
    if (input.l2ConformNoRequiredKeys !== undefined) options.l2ConformNoRequiredKeys = input.l2ConformNoRequiredKeys;
    if (input.l2ExampleMismatch !== undefined) options.l2ExampleMismatch = l2ExampleMismatchAt(input.l2ExampleMismatch, options.now ?? RESEARCH_DATASET_RULES_AT);
    const out = decidePayer(input.facts as SellerFacts, options);
    return {
      recommendation: out.recommendation,
      reason_codes: [...out.reason_codes].sort(),
      formula_version: rulesVersionAt(input.now ? new Date(input.now) : RESEARCH_DATASET_RULES_AT),
    };
  }
  if (!input.now) throw new Error("payee case requires now");
  const out = decidePayee(input.facts as BuyerFacts, {
    now: new Date(input.now),
    ...(input.operatorBlacklist !== undefined ? { operatorBlacklist: input.operatorBlacklist } : {}),
  });
  return {
    recommendation: out.recommendation,
    reason_codes: [...out.reason_codes].sort(),
    formula_version: rulesVersionAt(new Date(input.now)),
  };
}

export function assertDecisionRegressionCase(testCase: DecisionRegressionCase): void {
  const got = runDecisionRegressionInput(testCase.input);
  const exp = {
    ...testCase.expected,
    reason_codes: [...testCase.expected.reason_codes].sort(),
  };
  if (got.recommendation !== exp.recommendation) {
    throw new Error(`${testCase.id}: recommendation ${got.recommendation} !== ${exp.recommendation}`);
  }
  if (got.formula_version !== exp.formula_version) {
    throw new Error(`${testCase.id}: formula_version ${got.formula_version} !== ${exp.formula_version}`);
  }
  if (JSON.stringify(got.reason_codes) !== JSON.stringify(exp.reason_codes)) {
    throw new Error(`${testCase.id}: reason_codes ${JSON.stringify(got.reason_codes)} !== ${JSON.stringify(exp.reason_codes)}`);
  }
}