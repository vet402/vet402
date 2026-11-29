import { completeBodyOf } from "@/lib/observatory/answer-check/body";
import { checkInputEcho } from "@/lib/observatory/answer-check/input-echo";
import type { StoredAnswer } from "@/lib/observatory/answer-check/types";
import { responseMatchesExpected } from "./compare";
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

  const body = completeBodyOf(a);
  if (body === null) return notChecked("incomplete_body", recipe.kind);

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { scope: "in_scope", outcome: "mismatch", kind: recipe.kind, detail: "unparseable_body" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { scope: "in_scope", outcome: "mismatch", kind: recipe.kind, detail: "not_object" };
  }
  const resp = parsed as Record<string, unknown>;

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

  const sent = sentScalarsOf(a);
  if (!sent.ok) return notChecked(sent.reason, recipe.kind);

  const expected = expectedAnswerOf(recipe, sent.scalars);
  if (expected === null) return notChecked("cannot_compute_expected", recipe.kind);

  const outField = recipe.kind === "echo" ? undefined : recipe.out;
  const ok = responseMatchesExpected(resp, expected, outField);
  if (ok) return { scope: "in_scope", outcome: "verified", kind: recipe.kind, detail: "computed_match" };
  return { scope: "in_scope", outcome: "mismatch", kind: recipe.kind, detail: "computed_mismatch" };
}