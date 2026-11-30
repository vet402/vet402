import { createHash } from "node:crypto";
import type { L2AnswerRecipe } from "./types";

function asNumber(v: string | number | boolean | undefined): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "boolean") return null;
  if (typeof v === "string") {
    const t = v.trim();
    if (t === "" || !Number.isFinite(Number(t))) return null;
    return Number(t);
  }
  return null;
}

export type ExpectedValue = string | number | boolean | Record<string, string | number | boolean>;

/** Compute the expected answer from a recipe and known sent scalars. */
export function expectedAnswerOf(
  recipe: L2AnswerRecipe,
  sent: Record<string, string | number | boolean>,
): ExpectedValue | null {
  switch (recipe.kind) {
    case "echo": {
      const keys = recipe.fields ?? Object.keys(sent);
      if (keys.length === 0) return null;
      const out: Record<string, string | number | boolean> = {};
      for (const k of keys) {
        if (sent[k] === undefined) return null;
        out[k] = sent[k]!;
      }
      return out;
    }
    case "sha256_hex": {
      const raw = sent[recipe.in];
      if (raw === undefined) return null;
      const hex = createHash("sha256").update(String(raw), "utf8").digest("hex");
      return hex;
    }
    case "mul": {
      const a = asNumber(sent[recipe.left]);
      const b = asNumber(sent[recipe.right]);
      if (a === null || b === null) return null;
      return { [recipe.out]: a * b };
    }
    case "scale": {
      const n = asNumber(sent[recipe.in]);
      if (n === null) return null;
      return { [recipe.out]: n * recipe.factor };
    }
    default:
      return null;
  }
}