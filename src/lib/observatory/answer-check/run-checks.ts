// ============================================================
// 保存済み応答への答えの判定を、購入ごとに走らせる。
// 入口: runAnswerChecks。呼び手: observatory/answer-check/index.ts、run-one.ts。
// 注意: index.ts を import しない（run-one との循環を切るため）。
// ============================================================
import { checkBinaryKind } from "./binary-kind";
import { checkDeclaredType } from "./declared-type";
import { checkInputEcho } from "./input-echo";
import { checkJsonValid } from "./json-valid";
import type { EndpointShapeBaseline } from "./types";
import { checkShapeDrift, judgeShapeDriftWithExternalBaseline } from "./shape-drift";
import type { AnswerCheckName, AnswerVerdict, StoredAnswer } from "./types";

const JUDGES: { fn: (a: StoredAnswer) => AnswerVerdict; check: AnswerCheckName }[] = [
  { fn: checkJsonValid, check: "json_valid" },
  { fn: checkDeclaredType, check: "declared_type" },
  { fn: checkInputEcho, check: "input_echo" },
  { fn: checkBinaryKind, check: "binary_kind" },
];

export function runAnswerChecks(
  answers: StoredAnswer[],
  opts?: { endpointBaselines?: Map<string, EndpointShapeBaseline> },
): Map<string, AnswerVerdict[]> {
  let shapeMap: Map<string, AnswerVerdict>;
  try {
    if (opts?.endpointBaselines) {
      shapeMap = new Map();
      for (const a of answers) {
        shapeMap.set(a.purchaseId, judgeShapeDriftWithExternalBaseline(a, opts.endpointBaselines.get(a.endpointKey)));
      }
    } else {
      shapeMap = checkShapeDrift(answers);
    }
  } catch {
    shapeMap = new Map();
    for (const a of answers) {
      shapeMap.set(a.purchaseId, { check: "shape_drift", result: "not_checked", reason: "judge_error" });
    }
  }
  const out = new Map<string, AnswerVerdict[]>();
  for (const a of answers) {
    const verdicts: AnswerVerdict[] = [];
    for (const { fn, check } of JUDGES) {
      try {
        verdicts.push(fn(a));
      } catch {
        verdicts.push({ check, result: "not_checked", reason: "judge_error" });
      }
    }
    const drift = shapeMap.get(a.purchaseId);
    if (drift) verdicts.push(drift);
    out.set(a.purchaseId, verdicts);
  }
  return out;
}
