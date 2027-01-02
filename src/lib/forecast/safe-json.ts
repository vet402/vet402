import { createHash } from "node:crypto";

export const FORECAST_BODY_MAX_BYTES = 65_536;

export function sha256Utf8(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Parse UTF-8 JSON with byte cap; reject non-plain objects at top level. */
export function parseJsonBodyCapped(raw: string, maxBytes: number): { ok: true; value: unknown } | { ok: false; reason: string } {
  const bytes = Buffer.byteLength(raw, "utf8");
  if (bytes > maxBytes) return { ok: false, reason: "body_over_cap" };
  if (raw.includes("\u0000")) return { ok: false, reason: "nul_byte" };
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    return { ok: false, reason: "json_invalid" };
  }
  if (!isPlainObject(value) && value !== null && !Array.isArray(value)) {
    return { ok: false, reason: "json_invalid" };
  }
  if (
    isPlainObject(value) &&
    (Object.prototype.hasOwnProperty.call(value, "__proto__") ||
      Object.prototype.hasOwnProperty.call(value, "constructor"))
  ) {
    return { ok: false, reason: "unsafe_key" };
  }
  return { ok: true, value };
}