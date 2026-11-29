import { completeBodyOf } from "@/lib/observatory/answer-check/body";
import { checkInputEcho } from "@/lib/observatory/answer-check/input-echo";
import type { StoredAnswer } from "@/lib/observatory/answer-check/types";
import { responseMatchesExpected, scalarMatchesExpected } from "./compare";
import { expectedAnswerOf } from "./expect";
import { l2AnswerRecipeOf } from "./recipe";
import { sentScalarsOf } from "./sent-input";
import type { L2AnswerResult } from "./types";

const OUT_OF_SCOPE: L2AnswerResult = { scope: "out_of_scope", outcome: "not_checked", kind: null };

function notChecked(detail: string, kind: L2AnswerResult["kind"]): L2AnswerResult {
  return { scope: "in_scope", outcome: "not_checked", kind, detail };
}

/**
 * Verify a stored purchase answer against vet402-computed expectations.
 * Uses only data already on the purchase row (no network, no new purchases).
 */
export function verifyL2AnswerFromStoredPurchase(a: StoredAnswer): L2AnswerResult {
  const recipe = l2AnswerRecipeOf(a.challengeDocument, a.catalogDeclaredSchema);
  if (!recipe) return OUT_OF_SCOPE;

  if (recipe.kind === "echo" && !recipe.fields) {
    // No fields named: reuse the observatory echo check. A key that differs there is "not confirmed"
    // (the seller may normalize it), so it is never counted as a wrong answer here either.
    const echo = checkInputEcho(a);
    if (echo.result === "pass") {
      return { scope: "in_scope", outcome: "verified", kind: "echo", detail: "echo_match" };
    }
    if (echo.result === "fail") {
      return { scope: "in_scope", outcome: "mismatch", kind: "echo", detail: echo.reason ?? "echo_mismatch" };
    }
    if (echo.result === "not_applicable") return OUT_OF_SCOPE;
    return notChecked(echo.reason ?? "echo_not_checked", "echo");
  }

  // Prove the inputs first. Nothing is called wrong unless vet402 knows what it sent.
  const sent = sentScalarsOf(a);
  if (!sent.ok) return notChecked(sent.reason, recipe.kind);

  const expected = expectedAnswerOf(recipe, sent.scalars);
  if (expected === null) return notChecked("cannot_compute_expected", recipe.kind);

  const body = completeBodyOf(a);
  if (body === null) return notChecked("incomplete_body", recipe.kind);

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // A body that is not JSON is the L2 schema check's finding, not a wrong answer.
    return notChecked("not_json", recipe.kind);
  }

  const outField = recipe.kind === "echo" ? undefined : recipe.out;
  let ok: boolean;
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
    ok = responseMatchesExpected(parsed as Record<string, unknown>, expected, outField);
  } else if (typeof parsed === "string" || typeof parsed === "number" || typeof parsed === "boolean") {
    // A bare value (6, or a digest string) is compared when the recipe has exactly one answer.
    const single = singleExpectedOf(expected);
    if (single === null) return notChecked("bare_value_for_many_fields", recipe.kind);
    ok = scalarMatchesExpected(single, parsed);
  } else {
    return notChecked("not_object", recipe.kind);
  }
  if (ok) return { scope: "in_scope", outcome: "verified", kind: recipe.kind, detail: "computed_match" };
  return { scope: "in_scope", outcome: "mismatch", kind: recipe.kind, detail: "computed_mismatch" };
}

function singleExpectedOf(expected: NonNullable<ReturnType<typeof expectedAnswerOf>>): string | number | boolean | null {
  if (typeof expected !== "object") return expected;
  const values = Object.values(expected);
  return values.length === 1 ? values[0]! : null;
}
