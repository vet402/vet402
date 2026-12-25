// plain_get 候補の判定（find-fit 設計 a〜i）。変更時は設計の語順と同じにする。
export type PlainGetVerdict = "yes" | "not_get" | "input_required" | "unknown";

const KNOWN = new Set([
  "$schema",
  "$id",
  "$comment",
  "type",
  "title",
  "description",
  "properties",
  "required",
  "additionalProperties",
  "example",
  "examples",
  "default",
]);

const TYPE_METHOD_KNOWN = new Set([...KNOWN, "const", "enum"]);

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasForeignKeys(obj: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(obj).some((k) => !allowed.has(k));
}

function stringArray(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  if (v.some((x) => typeof x !== "string")) return null;
  return v as string[];
}

const PARTIAL_SKIP = new Set(["type", "method"]);

function partialsOf(p: Record<string, unknown>): Record<string, unknown>[] | null {
  const out: Record<string, unknown>[] = [];
  for (const [name, value] of Object.entries(p)) {
    if (PARTIAL_SKIP.has(name)) continue;
    if (isObj(value)) out.push(value);
    else return null;
  }
  return out;
}

/** 設計 a〜i（語順固定）。 */
export function plainGetOf(input: { method: string | null | undefined; declaredSchema: unknown }): PlainGetVerdict {
  // a
  if (input.method == null || input.method === "") return "unknown";
  const method = input.method.trim().toUpperCase();
  if (method !== "GET") return "not_get";

  const s = input.declaredSchema;
  if (!isObj(s)) return "unknown";
  const props = s.properties;
  if (!isObj(props)) return "unknown";
  const i = props.input;
  if (!isObj(i)) return "unknown";
  if (!isObj(i.properties)) return "unknown";
  const p = i.properties;
  const iRec = i as Record<string, unknown>;
  const sRec = s as Record<string, unknown>;

  // b covered above

  // c
  if (hasForeignKeys(sRec, KNOWN)) return "unknown";
  if (hasForeignKeys(iRec, KNOWN)) return "unknown";

  // d
  if ("required" in iRec && stringArray(iRec.required) === null) return "unknown";
  const partials = partialsOf(p);
  if (partials === null) return "unknown";
  for (const name of Object.keys(p)) {
    if (PARTIAL_SKIP.has(name)) continue;
    if (!isObj(p[name])) return "unknown";
  }
  for (const part of partials) {
    if ("required" in part && stringArray(part.required) === null) return "unknown";
  }

  // e
  for (const part of partials) {
    const req = stringArray(part.required);
    if (req && req.length > 0) return "input_required";
  }
  const iReq = stringArray(iRec.required);
  if (iReq) {
    for (const name of iReq) {
      if (name !== "type" && name !== "method" && name !== "queryParams") return "input_required";
    }
  }

  // f
  for (const part of partials) {
    if (hasForeignKeys(part, KNOWN)) return "unknown";
  }

  // g
  if (iReq?.includes("queryParams")) return "unknown";

  // h
  for (const slot of ["type", "method"] as const) {
    const slotVal = p[slot];
    if (isObj(slotVal) && hasForeignKeys(slotVal, TYPE_METHOD_KNOWN)) return "unknown";
  }

  // i
  return "yes";
}