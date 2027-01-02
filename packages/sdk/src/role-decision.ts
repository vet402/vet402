import { createHash } from "node:crypto";
import { normalizeFindBuySource } from "./find-buy-job.js";
import { roleDecisionJcsSerialize } from "./role-decision-jcs.js";
import {
  parseRoleDecisionJson,
  pointerValueUnsafeInSource,
  roleDecisionJsonToJs,
  type RoleDecisionJsonValue,
} from "./role-decision-json.js";

export type RoleDecisionAction = "buy" | "skip";

export type ValueUnit = "usd_atomic" | "count" | "ratio_0_1" | "unix_ms" | "calendar_date";

export type ValueOp =
  | { kind: "diff"; minuend: string; subtrahend: string }
  | { kind: "ratio"; numerator: string; denominator: string }
  | { kind: "sum"; pointers: readonly string[] }
  | { kind: "count"; pointer: string };

export type ValueSpec = {
  source: string;
  pointer: string;
  unit: ValueUnit;
  op?: ValueOp;
};

export type RoleDecisionQuote = {
  amount_atomic: string;
  asset: string;
  network: string;
  pay_to: string;
  url: string;
};

export type RoleDecisionReason = {
  text: string;
  values: Record<string, ValueSpec>;
};

export type RoleDecision = {
  role: string;
  action: RoleDecisionAction;
  resource_url: string;
  reasons: RoleDecisionReason[];
  quote: RoleDecisionQuote;
};

export type SourceBlob = { sha256: string; bytes: Uint8Array };

export type Quote402 = {
  amount_atomic: string;
  asset: string;
  network: string;
  pay_to: string;
};

export type FilledRoleDecisionReason = RoleDecisionReason & { filled_text: string };

export type FilledRoleDecision = Omit<RoleDecision, "reasons"> & {
  reasons: FilledRoleDecisionReason[];
};

export type ProjectPublicInput = {
  role: string;
  action: RoleDecisionAction;
  host: string;
  pathname: string;
  amount_atomic: string;
  decision_sha256: string;
  recorded_at_ms: number;
  tx_ref: string;
};

export type ProjectPublicRow = ProjectPublicInput;

export type ParseDecisionResult =
  | { ok: true; decision: RoleDecision }
  | { ok: false; reasons: readonly string[] };

export type FillDecisionResult =
  | { ok: true; decision: FilledRoleDecision; decision_sha256: string }
  | { ok: false; reasons: readonly string[] };

export type CheckDecisionResult =
  | { ok: true; decision: FilledRoleDecision; decision_sha256: string }
  | { ok: false; reasons: readonly string[] };

const ROLE_NAME_RE = /^[a-z0-9-]{1,32}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const AMOUNT_ATOMIC_RE = /^[1-9][0-9]*$/;

const TOP_LEVEL_KEYS = new Set(["role", "action", "resource_url", "reasons", "quote"]);
const REASON_KEYS = new Set(["text", "values"]);
const VALUE_SPEC_KEYS = new Set(["source", "pointer", "unit", "op"]);
const QUOTE_KEYS = new Set(["amount_atomic", "asset", "network", "pay_to", "url"]);
const VALUE_UNITS = new Set<ValueUnit>(["usd_atomic", "count", "ratio_0_1", "unix_ms", "calendar_date"]);
const OP_KEYS = Object.create(null) as Record<string, Set<string>>;
OP_KEYS.diff = new Set(["kind", "minuend", "subtrahend"]);
OP_KEYS.ratio = new Set(["kind", "numerator", "denominator"]);
OP_KEYS.sum = new Set(["kind", "pointers"]);
OP_KEYS.count = new Set(["kind", "pointer"]);

const MAX_SAFE = 9007199254740991n;

const HAN_NUMBER_SUFFIX = new Set(["円", "万", "億", "兆", "割", "人", "個", "本", "枚", "回", "倍"]);

const EN_NUMBER_WORDS = [
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
  "hundred",
  "thousand",
  "million",
  "billion",
  "ten",
  "zero",
  "half",
  "double",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
] as const;

const JA_NUMBER_WORDS = ["ゼロ", "零", "半", "倍"] as const;

const ZH_NUMBER_WORDS = [
  "十一",
  "十二",
  "十",
  "百万",
  "万",
  "億",
  "兆",
  "一",
  "二",
  "三",
  "四",
  "五",
  "六",
  "七",
  "八",
  "九",
] as const;

const ZH_DIGIT_CHARS = new Set("一二三四五六七八九十百千".split(""));

function fail(reasons: string[]): { ok: false; reasons: readonly string[] } {
  return { ok: false, reasons };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function unknownKeys(obj: Record<string, unknown>, allowed: Set<string>): string[] {
  return Object.keys(obj).filter((k) => !allowed.has(k));
}

function pushUnique(out: string[], code: string): void {
  if (!out.includes(code)) out.push(code);
}

export function parseDecision(raw: unknown): ParseDecisionResult {
  const reasons: string[] = [];
  if (!isPlainObject(raw)) {
    return fail(["decision_not_object"]);
  }
  for (const k of unknownKeys(raw, TOP_LEVEL_KEYS)) {
    pushUnique(reasons, `unknown_field:${k}`);
  }

  if (typeof raw.role !== "string") pushUnique(reasons, "role_invalid");
  if (raw.action !== "buy" && raw.action !== "skip") pushUnique(reasons, "action_invalid");
  if (typeof raw.resource_url !== "string" || raw.resource_url.trim() === "") {
    pushUnique(reasons, "resource_url_invalid");
  }
  if (!Array.isArray(raw.reasons) || raw.reasons.length === 0) {
    pushUnique(reasons, "reasons_invalid");
  }
  if (!isPlainObject(raw.quote)) {
    pushUnique(reasons, "quote_invalid");
  }

  const quoteRaw = isPlainObject(raw.quote) ? (raw.quote as Record<string, unknown>) : {};
  const quoteUk = unknownKeys(quoteRaw, QUOTE_KEYS);
  if (quoteUk.length > 0) {
    for (const k of quoteUk) pushUnique(reasons, `unknown_field:quote.${k}`);
  }
  for (const k of QUOTE_KEYS) {
    if (typeof quoteRaw[k] !== "string") pushUnique(reasons, `quote.${k}_invalid`);
  }

  const reasonsRaw = raw.reasons as unknown[];
  const parsedReasons: RoleDecisionReason[] = [];
  for (let i = 0; i < reasonsRaw.length; i++) {
    const entry = reasonsRaw[i];
    if (!isPlainObject(entry)) {
      pushUnique(reasons, `reasons[${i}]_invalid`);
      continue;
    }
    for (const k of unknownKeys(entry, REASON_KEYS)) {
      pushUnique(reasons, `unknown_field:reasons[${i}].${k}`);
    }
    if (typeof entry.text !== "string") pushUnique(reasons, `reasons[${i}].text_invalid`);
    if (!isPlainObject(entry.values)) {
      pushUnique(reasons, `reasons[${i}].values_invalid`);
      continue;
    }
    const values = Object.create(null) as Record<string, ValueSpec>;
    for (const [name, specRaw] of Object.entries(entry.values)) {
      if (name === "__proto__" || name === "constructor" || name === "prototype") {
        pushUnique(reasons, `reasons[${i}].values.${name}_invalid`);
        continue;
      }
      if (!isPlainObject(specRaw)) {
        pushUnique(reasons, `reasons[${i}].values.${name}_invalid`);
        continue;
      }
      for (const k of unknownKeys(specRaw, VALUE_SPEC_KEYS)) {
        pushUnique(reasons, `unknown_field:reasons[${i}].values.${name}.${k}`);
      }
      if (typeof specRaw.source !== "string" || !SHA256_RE.test(specRaw.source)) {
        pushUnique(reasons, `reasons[${i}].values.${name}.source_invalid`);
      }
      if (typeof specRaw.pointer !== "string" || !specRaw.pointer.startsWith("/")) {
        pushUnique(reasons, `reasons[${i}].values.${name}.pointer_invalid`);
      }
      if (typeof specRaw.unit !== "string" || !VALUE_UNITS.has(specRaw.unit as ValueUnit)) {
        pushUnique(reasons, `reasons[${i}].values.${name}.unit_invalid`);
      }
      let op: ValueOp | undefined;
      if (specRaw.op !== undefined) {
        if (!isPlainObject(specRaw.op) || typeof specRaw.op.kind !== "string") {
          pushUnique(reasons, `reasons[${i}].values.${name}.op_invalid`);
        } else {
          const kind = specRaw.op.kind;
          const allowed = OP_KEYS[kind];
          if (allowed === undefined) {
            pushUnique(reasons, `reasons[${i}].values.${name}.op_invalid`);
          } else {
          const opUk = unknownKeys(specRaw.op as Record<string, unknown>, allowed);
          if (opUk.length > 0) {
            pushUnique(reasons, `reasons[${i}].values.${name}.op_invalid`);
          } else if (kind === "diff") {
            if (typeof specRaw.op.minuend !== "string" || typeof specRaw.op.subtrahend !== "string") {
              pushUnique(reasons, `reasons[${i}].values.${name}.op_invalid`);
            } else {
              op = { kind: "diff", minuend: specRaw.op.minuend, subtrahend: specRaw.op.subtrahend };
            }
          } else if (kind === "ratio") {
            if (typeof specRaw.op.numerator !== "string" || typeof specRaw.op.denominator !== "string") {
              pushUnique(reasons, `reasons[${i}].values.${name}.op_invalid`);
            } else {
              op = {
                kind: "ratio",
                numerator: specRaw.op.numerator,
                denominator: specRaw.op.denominator,
              };
            }
          } else if (kind === "sum") {
            if (!Array.isArray(specRaw.op.pointers) || specRaw.op.pointers.some((p) => typeof p !== "string")) {
              pushUnique(reasons, `reasons[${i}].values.${name}.op_invalid`);
            } else {
              op = { kind: "sum", pointers: specRaw.op.pointers as string[] };
            }
          } else if (kind === "count") {
            if (typeof specRaw.op.pointer !== "string") {
              pushUnique(reasons, `reasons[${i}].values.${name}.op_invalid`);
            } else {
              op = { kind: "count", pointer: specRaw.op.pointer };
            }
          }
          }
        }
      }
      if (!reasons.some((r) => r.startsWith(`reasons[${i}].values.${name}`))) {
        Object.defineProperty(values, name, {
          value: {
            source: specRaw.source as string,
            pointer: specRaw.pointer as string,
            unit: specRaw.unit as ValueUnit,
            ...(op === undefined ? {} : { op }),
          },
          enumerable: true,
          writable: true,
        });
      }
    }
    if (!reasons.some((r) => r.startsWith(`reasons[${i}]`))) {
      parsedReasons.push({ text: entry.text as string, values });
    }
  }
  if (reasons.length > 0) return fail(reasons);

  return {
    ok: true,
    decision: {
      role: raw.role as string,
      action: raw.action as RoleDecisionAction,
      resource_url: raw.resource_url as string,
      reasons: parsedReasons,
      quote: {
        amount_atomic: quoteRaw.amount_atomic as string,
        asset: quoteRaw.asset as string,
        network: quoteRaw.network as string,
        pay_to: quoteRaw.pay_to as string,
        url: quoteRaw.url as string,
      },
    },
  };
}

function decodePointerToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

function arrayIndex(part: string, length: number): number | null {
  if (!/^(0|[1-9][0-9]*)$/.test(part)) return null;
  const bi = BigInt(part);
  if (bi >= BigInt(length) || bi > MAX_SAFE) return null;
  return Number(bi);
}

function resolvePointer(doc: unknown, pointer: string): { ok: true; value: unknown } | { ok: false } {
  if (!pointer.startsWith("/")) return { ok: false };
  if (pointer === "/") return { ok: true, value: doc };
  const parts = pointer
    .slice(1)
    .split("/")
    .map((t) => decodePointerToken(t));
  let cur: unknown = doc;
  for (const part of parts) {
    if (Array.isArray(cur)) {
      if (part === "-") return { ok: false };
      const idx = arrayIndex(part, cur.length);
      if (idx === null) return { ok: false };
      cur = cur[idx];
    } else if (isPlainObject(cur)) {
      if (!Object.prototype.hasOwnProperty.call(cur, part)) return { ok: false };
      cur = cur[part];
    } else {
      return { ok: false };
    }
  }
  return { ok: true, value: cur };
}

function roundHalfAwayFromZero(value: number, decimalPlaces: number): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** decimalPlaces;
  const scaled = value * factor;
  if (scaled >= 0) {
    return Math.floor(scaled + 0.5) / factor;
  }
  return Math.ceil(scaled - 0.5) / factor;
}

function ratioPercent(ai: bigint, bi: bigint): string | null {
  if (bi === 0n) return null;
  let n = ai;
  let d = bi;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const q = abs * 100n;
  const div = q / d;
  const rem = q % d;
  const rounded = rem * 2n >= d ? div + 1n : div;
  return `${neg ? "-" : ""}${rounded.toString()}%`;
}

function parseIntegerLike(v: unknown): bigint | null {
  if (typeof v === "bigint") return v;
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) return null;
    return BigInt(v);
  }
  if (typeof v === "string" && /^-?[0-9]+$/.test(v.trim())) {
    try {
      return BigInt(v.trim());
    } catch {
      return null;
    }
  }
  return null;
}

function formatUsdAtomicDisplay(atomic: bigint): string {
  const neg = atomic < 0n;
  const abs = neg ? -atomic : atomic;
  const whole = abs / 1_000_000n;
  const frac = abs % 1_000_000n;
  const fracStr = frac.toString().padStart(6, "0");
  return `${neg ? "-" : ""}${whole.toString()}.${fracStr}`;
}

function readSingleNumeric(
  value: unknown,
  unit: ValueUnit,
): { ok: true; display: string } | { ok: false } {
  if (unit === "count") {
    const n = parseIntegerLike(value);
    if (n === null) return { ok: false };
    return { ok: true, display: n.toString() };
  }
  if (unit === "usd_atomic") {
    const n = parseIntegerLike(value);
    if (n === null) return { ok: false };
    return { ok: true, display: formatUsdAtomicDisplay(n) };
  }
  if (unit === "unix_ms") {
    const n = parseIntegerLike(value);
    if (n === null || n < 0n) return { ok: false };
    return { ok: true, display: n.toString() };
  }
  if (unit === "ratio_0_1") {
    if (typeof value !== "number" || !Number.isFinite(value)) return { ok: false };
    const pct = roundHalfAwayFromZero(value * 100, 0);
    return { ok: true, display: `${pct.toFixed(0)}%` };
  }
  if (unit === "calendar_date") {
    if (typeof value !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return { ok: false };
    const [y, m, d] = value.split("-").map((x) => Number(x));
    const dt = Date.UTC(y, m - 1, d);
    const back = new Date(dt);
    if (
      back.getUTCFullYear() !== y
      || back.getUTCMonth() !== m - 1
      || back.getUTCDate() !== d
    ) {
      return { ok: false };
    }
    return { ok: true, display: value };
  }
  return { ok: false };
}

function computeOpValue(
  doc: unknown,
  spec: ValueSpec,
): { ok: true; display: string } | { ok: false } {
  const op = spec.op;
  if (op === undefined) {
    const at = resolvePointer(doc, spec.pointer);
    if (!at.ok) return { ok: false };
    return readSingleNumeric(at.value, spec.unit);
  }
  if (op.kind === "diff") {
    const a = resolvePointer(doc, op.minuend);
    const b = resolvePointer(doc, op.subtrahend);
    if (!a.ok || !b.ok) return { ok: false };
    const ai = parseIntegerLike(a.value);
    const bi = parseIntegerLike(b.value);
    if (ai === null || bi === null) return { ok: false };
    return readSingleNumeric(ai - bi, spec.unit);
  }
  if (op.kind === "ratio") {
    const a = resolvePointer(doc, op.numerator);
    const b = resolvePointer(doc, op.denominator);
    if (!a.ok || !b.ok) return { ok: false };
    const ai = parseIntegerLike(a.value);
    const bi = parseIntegerLike(b.value);
    if (ai === null || bi === null) return { ok: false };
    if (bi === 0n) return { ok: false };
    const pct = ratioPercent(ai, bi);
    if (pct === null) return { ok: false };
    return { ok: true, display: pct };
  }
  if (op.kind === "sum") {
    let sum = 0n;
    for (const p of op.pointers) {
      const at = resolvePointer(doc, p);
      if (!at.ok) return { ok: false };
      const n = parseIntegerLike(at.value);
      if (n === null) return { ok: false };
      sum += n;
    }
    return readSingleNumeric(sum, spec.unit);
  }
  if (op.kind === "count") {
    const at = resolvePointer(doc, op.pointer);
    if (!at.ok || !Array.isArray(at.value)) return { ok: false };
    return readSingleNumeric(BigInt(at.value.length), spec.unit);
  }
  return { ok: false };
}

type ParsedSource =
  | { kind: "doc"; doc: unknown; root: RoleDecisionJsonValue }
  | { kind: "duplicate_key" }
  | { kind: "scan_failed" };

function sourceDocMap(sources: readonly SourceBlob[]): Map<string, ParsedSource> {
  const map = new Map<string, ParsedSource>();
  for (const s of sources) {
    if (!SHA256_RE.test(s.sha256)) continue;
    if (sha256Bytes(s.bytes) !== s.sha256) continue;
    if (map.has(s.sha256)) continue;
    if (s.bytes.length >= 3 && s.bytes[0] === 0xef && s.bytes[1] === 0xbb && s.bytes[2] === 0xbf) {
      continue;
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(s.bytes);
    } catch {
      continue;
    }
    let parsed: ReturnType<typeof parseRoleDecisionJson>;
    try {
      parsed = parseRoleDecisionJson(text);
    } catch {
      map.set(s.sha256, { kind: "scan_failed" });
      continue;
    }
    if (!parsed.ok) {
      if (parsed.error === "duplicate_key") map.set(s.sha256, { kind: "duplicate_key" });
      else if (parsed.error === "depth_exceeded") map.set(s.sha256, { kind: "scan_failed" });
      continue;
    }
    map.set(s.sha256, {
      kind: "doc",
      doc: roleDecisionJsonToJs(parsed.value),
      root: parsed.value,
    });
  }
  return map;
}

function pointersRead(spec: ValueSpec): string[] {
  const op = spec.op;
  if (op === undefined) return [spec.pointer];
  if (op.kind === "diff") return [op.minuend, op.subtrahend];
  if (op.kind === "ratio") return [op.numerator, op.denominator];
  if (op.kind === "sum") return [...op.pointers];
  return [op.pointer];
}

function pointerAppearsExact(text: string, pointer: string): boolean {
  let from = 0;
  while (from < text.length) {
    const at = text.indexOf(pointer, from);
    if (at < 0) return false;
    const after = text[at + pointer.length];
    if (after === undefined || (after !== "/" && !/[0-9A-Za-z~._-]/.test(after))) {
      return true;
    }
    from = at + pointer.length;
  }
  return false;
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** JCS (role-decision) then SHA-256 hex; shared by filled decisions and scored-buyer forecasts. */
export function jcsSha256Hex(value: unknown): string {
  const jcs = roleDecisionJcsSerialize(value);
  return createHash("sha256").update(jcs, "utf8").digest("hex");
}

function holePattern(names: readonly string[]): RegExp {
  const escaped = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`\\{(${escaped.join("|")})\\}`, "g");
}

function validateHoleGaps(text: string, values: Record<string, ValueSpec>): string | null {
  const names = Object.keys(values);
  if (names.length === 0) return null;
  const re = holePattern(names);
  const parts: string[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  const holes: string[] = [];
  while ((m = re.exec(text)) !== null) {
    parts.push(text.slice(last, m.index));
    holes.push(m[1]);
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last));
  for (const name of names) {
    if (!holes.includes(name)) return `hole_missing:{${name}}`;
  }
  for (let i = 0; i < holes.length - 1; i++) {
    const gap = parts[i + 1] ?? "";
    if (gap.length === 0) return "hole_gap_empty";
    const trimmed = gap.replace(/\s+/g, "");
    const DATE_GAP = /^(?:[-/－ー−~～〜.．・／年月日])+$/;
    if (trimmed.length > 0 && DATE_GAP.test(trimmed)) return "hole_gap_dash_slash";
  }
  return null;
}

function fillReasonText(
  text: string,
  values: Record<string, ValueSpec>,
  displays: Map<string, { display: string; pointer: string }>,
): string | null {
  const gapErr = validateHoleGaps(text, values);
  if (gapErr !== null) return null;
  const names = Object.keys(values).sort((a, b) => b.length - a.length);
  let out = text;
  for (const name of names) {
    const d = displays.get(name);
    if (d === undefined) return null;
    const token = `{${name}}`;
    if (!out.includes(token)) return null;
    out = out.replaceAll(token, d.display);
  }
  return out;
}

export function projectPublic(input: ProjectPublicInput): ProjectPublicRow {
  return {
    role: input.role,
    action: input.action,
    host: input.host.split("?")[0].split("#")[0],
    pathname: input.pathname.split("?")[0].split("#")[0],
    amount_atomic: input.amount_atomic,
    decision_sha256: input.decision_sha256,
    recorded_at_ms: input.recorded_at_ms,
    tx_ref: input.tx_ref,
  };
}

function hostFromResourceUrl(resourceUrl: string): { ok: true; host: string } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(resourceUrl);
  } catch {
    return { ok: false, reason: "resource_url_invalid" };
  }
  if (parsed.protocol !== "https:") return { ok: false, reason: "resource_url_not_https" };
  if (parsed.username !== "" || parsed.password !== "") return { ok: false, reason: "resource_url_userinfo" };
  return { ok: true, host: parsed.hostname.toLowerCase() };
}

function normalizedQuoteUrl(resourceUrl: string): { ok: true; url: string } | { ok: false; reason: string } {
  try {
    const norm = normalizeFindBuySource({ url: resourceUrl });
    if (norm.kind !== "url") return { ok: false, reason: "resource_url_not_url" };
    return { ok: true, url: norm.value };
  } catch {
    return { ok: false, reason: "resource_url_normalize_failed" };
  }
}

function isHanNumeralContinuation(char: string): boolean {
  return ZH_DIGIT_CHARS.has(char);
}

/** @internal shared with quote-check, not in the package exports */
export function extractSurfaceNumbers(text: string): string[] {
  const found: string[] = [];
  const lower = text.toLowerCase();

  for (const w of EN_NUMBER_WORDS) {
    const re = new RegExp(`\\b${w}\\b`, "gi");
    let m: RegExpExecArray | null;
    while ((m = re.exec(lower)) !== null) {
      found.push(m[0]);
    }
  }
  for (const w of JA_NUMBER_WORDS) {
    let idx = 0;
    while ((idx = text.indexOf(w, idx)) !== -1) {
      found.push(w);
      idx += w.length;
    }
  }
  for (const w of ZH_NUMBER_WORDS) {
    let idx = 0;
    while ((idx = text.indexOf(w, idx)) !== -1) {
      const after = text[idx + w.length];
      if (
        after !== undefined
        && /[\u4e00-\u9fff]/.test(after)
        && !isHanNumeralContinuation(after)
        && !HAN_NUMBER_SUFFIX.has(after)
      ) {
        idx += 1;
        continue;
      }
      found.push(w);
      idx += w.length;
    }
  }

  const asciiRe = /[0-9]+(?:\.[0-9]+)?/g;
  let m: RegExpExecArray | null;
  while ((m = asciiRe.exec(text)) !== null) {
    found.push(m[0]);
  }

  const fullRe = /[０-９]+(?:．[０-９]+)?/g;
  while ((m = fullRe.exec(text)) !== null) {
    found.push(m[0]);
  }

  const fracRe = /[0-9０-９]+\/[0-9０-９]+/g;
  while ((m = fracRe.exec(text)) !== null) {
    found.push(m[0]);
  }

  for (let i = 0; i < text.length; i++) {
    if (!isHanNumeralContinuation(text[i])) continue;
    let j = i;
    while (j < text.length && isHanNumeralContinuation(text[j])) j++;
    const after = text[j];
    if (
      after !== undefined
      && !isHanNumeralContinuation(after)
      && /[\u4e00-\u9fff]/.test(after)
      && !HAN_NUMBER_SUFFIX.has(after)
    ) {
      i = j;
      continue;
    }
    found.push(text.slice(i, j));
    i = j;
  }

  return found;
}

function gapTexts(text: string, names: readonly string[]): string[] {
  if (names.length === 0) return [text];
  const re = holePattern(names);
  const gaps: string[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    gaps.push(text.slice(last, m.index));
    last = m.index + m[0].length;
  }
  gaps.push(text.slice(last));
  return gaps;
}

function stripExactPointers(gap: string, pointers: readonly string[]): string {
  const ps = [...new Set(pointers)].sort((a, b) => b.length - a.length);
  let out = gap;
  for (const p of ps) {
    let from = 0;
    let built = "";
    while (from < out.length) {
      const at = out.indexOf(p, from);
      if (at < 0) {
        built += out.slice(from);
        break;
      }
      const after = out[at + p.length];
      const boundary = after === undefined || (after !== "/" && !/[0-9A-Za-z~._-]/.test(after));
      built += out.slice(from, at);
      if (!boundary) built += p;
      from = at + p.length;
    }
    out = built;
  }
  return out;
}

function validateNoExtraNumbers(
  text: string,
  names: readonly string[],
  pointers: readonly string[],
): boolean {
  for (const gap of gapTexts(text, names)) {
    if (extractSurfaceNumbers(stripExactPointers(gap, pointers)).length > 0) return false;
  }
  return true;
}

function hashFilledDecision(decision: FilledRoleDecision): string {
  const payload = {
    role: decision.role,
    action: decision.action,
    resource_url: decision.resource_url,
    reasons: decision.reasons.map((r) => {
      const values = Object.create(null) as Record<string, unknown>;
      for (const [k, v] of Object.entries(r.values)) {
        Object.defineProperty(values, k, {
          value: {
            source: v.source,
            pointer: v.pointer,
            unit: v.unit,
            ...(v.op === undefined ? {} : { op: v.op }),
          },
          enumerable: true,
        });
      }
      return { text: r.filled_text, values };
    }),
    quote: decision.quote,
  };
  const jcs = roleDecisionJcsSerialize(payload);
  return createHash("sha256").update(jcs, "utf8").digest("hex");
}

export function fillDecision(input: {
  decision: RoleDecision;
  sources: readonly SourceBlob[];
  quote402: Quote402;
}): FillDecisionResult {
  const reasons: string[] = [];
  const docs = sourceDocMap(input.sources);

  const normUrl = normalizedQuoteUrl(input.decision.resource_url);
  if (!normUrl.ok) return fail([normUrl.reason]);

  const quote: RoleDecisionQuote = {
    amount_atomic: input.quote402.amount_atomic,
    asset: input.quote402.asset,
    network: input.quote402.network,
    pay_to: input.quote402.pay_to,
    url: normUrl.url,
  };

  const displaysByReason: Map<string, { display: string; pointer: string }>[] = [];

  for (let i = 0; i < input.decision.reasons.length; i++) {
    const reason = input.decision.reasons[i];
    const valueNames = Object.keys(reason.values);
    const gapErr = validateHoleGaps(reason.text, reason.values);
    if (gapErr !== null) pushUnique(reasons, gapErr);

    const cited: string[] = [];
    for (const spec of Object.values(reason.values)) cited.push(...pointersRead(spec));
    if (!validateNoExtraNumbers(reason.text, valueNames, cited)) {
      pushUnique(reasons, "extra_number_in_text");
    }

    const displays = new Map<string, { display: string; pointer: string }>();
    for (const [name, spec] of Object.entries(reason.values)) {
      for (const p of pointersRead(spec)) {
        if (!pointerAppearsExact(reason.text, p)) {
          pushUnique(reasons, `pointer_not_in_text:reasons[${i}].${name}`);
        }
      }

      const parsed = docs.get(spec.source);
      if (parsed === undefined) {
        pushUnique(reasons, `source_missing:${spec.source}`);
        continue;
      }
      if (parsed.kind === "duplicate_key") {
        pushUnique(reasons, `source_duplicate_key:${spec.source}`);
        continue;
      }
      if (parsed.kind === "scan_failed") {
        pushUnique(reasons, `source_scan_failed:${spec.source}`);
        continue;
      }
      for (const p of pointersRead(spec)) {
        if (pointerValueUnsafeInSource(parsed.root, p)) {
          pushUnique(reasons, `source_number_unsafe:${spec.source}`);
          break;
        }
      }
      if (reasons.some((r) => r === `source_number_unsafe:${spec.source}`)) continue;

      const computed = computeOpValue(parsed.doc, spec);
      if (!computed.ok) {
        pushUnique(reasons, `value_compute_failed:reasons[${i}].${name}`);
        continue;
      }
      displays.set(name, { display: computed.display, pointer: spec.pointer });
    }
    displaysByReason.push(displays);
  }
  if (reasons.length > 0) return fail(reasons);

  const filledReasons: FilledRoleDecision["reasons"] = [];
  for (let i = 0; i < input.decision.reasons.length; i++) {
    const filled = fillReasonText(
      input.decision.reasons[i].text,
      input.decision.reasons[i].values,
      displaysByReason[i],
    );
    if (filled === null) {
      return fail([`reason_fill_failed:reasons[${i}]`]);
    }
    filledReasons.push({ ...input.decision.reasons[i], filled_text: filled });
  }

  const filled: FilledRoleDecision = {
    ...input.decision,
    quote,
    reasons: filledReasons,
  };
  let decision_sha256: string;
  try {
    decision_sha256 = hashFilledDecision(filled);
  } catch {
    return fail(["decision_hash_failed"]);
  }
  return { ok: true, decision: filled, decision_sha256 };
}

export function checkDecision(input: {
  decision: unknown;
  roleNames: readonly string[];
  allowHosts: readonly string[];
  sources: readonly SourceBlob[];
  quote402: Quote402;
}): CheckDecisionResult {
  const reasons: string[] = [];
  const parsed = parseDecision(input.decision);
  if (!parsed.ok) return parsed;

  const { decision } = parsed;

  if (!ROLE_NAME_RE.test(decision.role)) {
    pushUnique(reasons, "role_name_invalid");
  } else if (!input.roleNames.includes(decision.role)) {
    pushUnique(reasons, "role_not_listed");
  }

  const hostRes = hostFromResourceUrl(decision.resource_url);
  if (!hostRes.ok) {
    pushUnique(reasons, hostRes.reason);
  } else {
    const allowed = input.allowHosts.map((h) => h.toLowerCase());
    if (!allowed.includes(hostRes.host)) {
      pushUnique(reasons, "host_not_allowed");
    }
  }

  if (!AMOUNT_ATOMIC_RE.test(input.quote402.amount_atomic)) {
    pushUnique(reasons, "quote402.amount_atomic_invalid");
  }

  const docsForCheck = sourceDocMap(input.sources);
  for (let i = 0; i < decision.reasons.length; i++) {
    const r = decision.reasons[i];
    for (const [name, spec] of Object.entries(r.values)) {
      if (spec.op?.kind === "ratio") {
        const parsed = docsForCheck.get(spec.source);
        if (parsed?.kind === "doc") {
          const den = resolvePointer(parsed.doc, spec.op.denominator);
          if (den.ok && parseIntegerLike(den.value) === 0n) {
            pushUnique(reasons, `ratio_zero_denominator:reasons[${i}].${name}`);
          }
        }
      }
    }
  }

  if (reasons.length > 0) return fail(reasons);

  const filled = fillDecision({
    decision,
    sources: input.sources,
    quote402: input.quote402,
  });
  if (!filled.ok) return filled;

  if (filled.decision.quote.amount_atomic !== input.quote402.amount_atomic) {
    return fail(["quote_amount_mismatch"]);
  }
  if (!AMOUNT_ATOMIC_RE.test(filled.decision.quote.amount_atomic)) {
    return fail(["quote.amount_atomic_invalid"]);
  }

  return filled;
}

/** @internal exported for tests */
export function __testOnlyRoundTripDisplay(
  doc: unknown,
  spec: ValueSpec,
): { display: string } | null {
  const v = computeOpValue(doc, spec);
  return v.ok ? { display: v.display } : null;
}

/** @internal parse filled display back to atomic for property tests */
export function __testOnlyParseUsdAtomicDisplay(display: string): bigint | null {
  const m = /^(-?)([0-9]+)\.([0-9]{6})$/.exec(display);
  if (m === null) return null;
  const sign = m[1] === "-" ? -1n : 1n;
  const whole = BigInt(m[2]);
  const frac = BigInt(m[3]);
  return sign * (whole * 1_000_000n + frac);
}