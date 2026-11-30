import type { L2AnswerKind, L2AnswerRecipe } from "./types";

const ALLOWED: ReadonlySet<L2AnswerKind> = new Set(["echo", "sha256_hex", "mul", "scale"]);

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function parseAnswerNode(node: unknown): L2AnswerRecipe | null {
  const o = asRecord(node);
  if (!o) return null;
  const kind = str(o.kind) as L2AnswerKind | null;
  if (!kind || !ALLOWED.has(kind)) return null;
  if (kind === "echo") {
    const fieldsRaw = o.fields;
    if (fieldsRaw === undefined) return { kind: "echo" };
    if (!Array.isArray(fieldsRaw) || fieldsRaw.length === 0) return null;
    const fields: string[] = [];
    for (const f of fieldsRaw) {
      const s = str(f);
      if (!s) return null;
      fields.push(s);
    }
    return { kind: "echo", fields };
  }
  if (kind === "sha256_hex") {
    const inn = str(o.in);
    const out = str(o.out);
    if (!inn || !out) return null;
    return { kind: "sha256_hex", in: inn, out };
  }
  if (kind === "mul") {
    const left = str(o.left);
    const right = str(o.right);
    const out = str(o.out);
    if (!left || !right || !out) return null;
    return { kind: "mul", left, right, out };
  }
  const inn = str(o.in);
  const out = str(o.out);
  const factor = num(o.factor);
  if (!inn || !out || factor === null) return null;
  return { kind: "scale", in: inn, out, factor };
}

/** Read `extensions.vet402.answer` from a 402 or catalog document (first match wins: challenge, then catalog). */
export function l2AnswerRecipeOf(challengeDocument: unknown, catalogDeclaredSchema: unknown): L2AnswerRecipe | null {
  for (const doc of [challengeDocument, catalogDeclaredSchema]) {
    const root = asRecord(doc);
    const vet402 = asRecord(root?.extensions ? (root.extensions as Record<string, unknown>).vet402 : null);
    const parsed = parseAnswerNode(vet402?.answer);
    if (parsed) return parsed;
  }
  return null;
}