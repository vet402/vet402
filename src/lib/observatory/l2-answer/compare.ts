import type { ExpectedValue } from "./expect";

const REL_TOLERANCE = 1e-9;

/** Digits after the decimal point in the seller's own text form (plain decimal only, no exponent). */
function decimalsShown(text: string): number | null {
  const m = /^-?\d+(?:\.(\d+))?$/.exec(text.trim());
  if (!m) return null;
  return m[1] ? m[1].length : 0;
}

/**
 * Numbers match when equal within a relative tolerance (float noise such as 0.1 * 3),
 * or when the seller rounded the exact answer to the number of decimals it printed (16.09 for 16.09344),
 * whatever rounding rule it used for a half.
 * A rounded integer (16 for 16.09344) also counts. vet402 does not call a rounded display a wrong answer.
 */
function numbersMatch(expected: number, got: number, gotText: string): boolean {
  if (!Number.isFinite(expected) || !Number.isFinite(got)) return false;
  const scale = Math.max(1, Math.abs(expected), Math.abs(got));
  if (Math.abs(expected - got) <= REL_TOLERANCE * scale) return true;
  const d = decimalsShown(gotText);
  if (d === null || d > 15) return false;
  // Any rounding rule (half up, half even, toward zero at .5, toFixed) lands within half a unit
  // of the last printed digit. 2.5 printed as 2 or 3, 1.005 printed as 1.00 or 1.01, all match.
  const halfUnit = 0.5 * 10 ** -d;
  return Math.abs(expected - got) <= halfUnit + REL_TOLERANCE * scale;
}

/** Compare one expected scalar to one value from the body (exported for bare JSON bodies). */
export function scalarMatchesExpected(expected: string | number | boolean, got: unknown): boolean {
  return valuesEqual(expected, got);
}

function valuesEqual(expected: string | number | boolean, got: unknown): boolean {
  if (typeof expected === "number") {
    if (typeof got === "number" && Number.isFinite(got)) return numbersMatch(expected, got, String(got));
    if (typeof got === "string") {
      const t = got.trim();
      if (t === "" || !Number.isFinite(Number(t))) return false;
      return numbersMatch(expected, Number(t), t);
    }
    return false;
  }
  if (typeof expected === "boolean") {
    if (typeof got === "boolean") return expected === got;
    if (typeof got === "string") {
      const t = got.trim().toLowerCase();
      if (t === "true" || t === "false") return expected === (t === "true");
    }
    return false;
  }
  if (typeof got === "number") {
    // A sent string such as "7.0" may come back as the JSON number 7.
    const t = String(expected).trim();
    if (t !== "" && Number.isFinite(Number(t))) return Number(t) === got;
  }
  return String(expected).trim().toLowerCase() === String(got).trim().toLowerCase();
}

/** Compare parsed response object to expected scalar or field map. */
export function responseMatchesExpected(
  parsed: Record<string, unknown>,
  expected: ExpectedValue,
  recipeOutField?: string,
): boolean {
  if (typeof expected === "object" && expected !== null && !Array.isArray(expected)) {
    for (const [k, exp] of Object.entries(expected)) {
      if (!valuesEqual(exp, parsed[k])) return false;
    }
    return true;
  }
  const field = recipeOutField ?? "value";
  if (expected !== null && typeof expected === "object") return false;
  const got = parsed[field] ?? parsed.result ?? parsed.answer;
  if (got === undefined) return false;
  return valuesEqual(expected as string | number | boolean, got);
}