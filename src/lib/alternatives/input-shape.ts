// ============================================================
// inputShapeHash (2026-12-06, SAFE_PAY A2): a hash of what a listing asks the
// buyer to send, and nothing else.
//
// declaredSchema is the bazaar schema stored in x402_endpoints.declared_schema.
// The request side lives at properties.input. From it we keep only:
//   - method (the listing's method, upper case, GET when empty)
//   - queryParams: field names, their JSON Schema type, and required
//   - body: field names, their JSON Schema type, and required
// Nested objects and array items keep the same three things (names, type,
// required). Descriptions, defaults, examples, bounds, patterns and the output
// side are dropped, so a seller editing prose or its answer schema does not
// change the hash.
//
// Keys are sorted before hashing, so two schemas that differ only in key order
// hash the same. No input section (or a schema we cannot read) gives null.
//
// 2026-12-07: a listing whose query and body declare no field at all (the
// boilerplate `queryParams: {type: object, properties: {}}`) also gives null.
// Every such listing hashed the same, so "takes no input" passed for "same use"
// and safePay would have paid e.g. a UUID seller for a chain-networks listing.
//
// safePay (packages/sdk) pays an alternative automatically only when its
// inputShapeHash equals the checked listing's. A different or null hash means
// the request might not fit, so the SDK hands the candidates back instead.
// ============================================================
import { createHash } from "node:crypto";

/** Deeper than any declared input we have seen (rows -> items -> fields is 3). */
const MAX_DEPTH = 8;

type FieldShape = {
  type: string[] | null;
  properties?: Record<string, FieldShape>;
  required?: string[];
  items?: FieldShape | null;
};

type InputShape = {
  method: string;
  query: FieldShape | null;
  body: FieldShape | null;
};

function asRecord(v: unknown): Record<string, unknown> | null {
  if (typeof v === "string") {
    try {
      const p = JSON.parse(v) as unknown;
      return typeof p === "object" && p !== null && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function typeOf(node: Record<string, unknown>): string[] | null {
  const t = node.type;
  if (typeof t === "string" && t !== "") return [t];
  if (Array.isArray(t)) {
    const list = [...new Set(t.filter((x): x is string => typeof x === "string" && x !== ""))].sort();
    return list.length > 0 ? list : null;
  }
  return null;
}

function requiredOf(node: Record<string, unknown>): string[] | undefined {
  if (!Array.isArray(node.required)) return undefined;
  const list = [...new Set(node.required.filter((x): x is string => typeof x === "string"))].sort();
  return list.length > 0 ? list : undefined;
}

function fieldShape(raw: unknown, depth: number): FieldShape | null {
  const node = asRecord(raw);
  if (!node) return null;
  const out: FieldShape = { type: typeOf(node) };
  if (depth >= MAX_DEPTH) return out;
  const props = asRecord(node.properties);
  if (props) {
    const sorted: Record<string, FieldShape> = {};
    for (const name of Object.keys(props).sort()) {
      sorted[name] = fieldShape(props[name], depth + 1) ?? { type: null };
    }
    out.properties = sorted;
  }
  const required = requiredOf(node);
  if (required) out.required = required;
  if ("items" in node) out.items = fieldShape(node.items, depth + 1);
  return out;
}

function methodOf(method: string | null | undefined): string {
  const m = typeof method === "string" ? method.trim().toUpperCase() : "";
  return m === "" ? "GET" : m;
}

/** The request side of a declared schema, or null when it has none. */
export function inputShapeOf(declaredSchema: unknown, method: string | null | undefined): InputShape | null {
  const schema = asRecord(declaredSchema);
  if (!schema) return null;
  const input = asRecord(asRecord(schema.properties)?.input);
  if (!input) return null;
  const fields = asRecord(input.properties);
  return {
    method: methodOf(method),
    query: fields && "queryParams" in fields ? fieldShape(fields.queryParams, 0) : null,
    body: fields && "body" in fields ? fieldShape(fields.body, 0) : null,
  };
}

/** JSON with keys sorted at every level (arrays keep their order, already sorted above). */
function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const rec = v as Record<string, unknown>;
    const keys = Object.keys(rec)
      .filter((k) => rec[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

/** No field to send: no properties, no required, no items, and an object type (or none). */
function declaresNoField(f: FieldShape | null): boolean {
  if (f === null) return true;
  if (f.properties && Object.keys(f.properties).length > 0) return false;
  if (f.required && f.required.length > 0) return false;
  if (f.items !== undefined) return false;
  return f.type === null || (f.type.length === 1 && f.type[0] === "object");
}

/**
 * sha256 hex of the canonical input shape. null when the listing declares no readable input,
 * or when its query and body declare no field (no input is not a shared use; see the header).
 */
export function inputShapeHash(declaredSchema: unknown, method: string | null | undefined): string | null {
  try {
    const shape = inputShapeOf(declaredSchema, method);
    if (!shape) return null;
    if (declaresNoField(shape.query) && declaresNoField(shape.body)) return null;
    return createHash("sha256").update(canonicalJson(shape), "utf8").digest("hex");
  } catch {
    return null;
  }
}
