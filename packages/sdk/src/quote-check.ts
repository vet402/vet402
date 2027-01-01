/**
 * Fill an answer with values copied from bought response bodies, and let a third party check the copy.
 * A match says the quoted characters equal the characters at that place in that body. It does not say
 * that the body is right, or that the sentence around the value is right.
 */
import { createHash } from "node:crypto";

import { parseRoleDecisionJson, type RoleDecisionJsonValue } from "./role-decision-json.js";
import { extractSurfaceNumbers } from "./role-decision.js";

export const QUOTE_ANSWER_VERSION = 1 as const;

const SOURCE_NAME_RE = /^[a-z][a-z0-9_]{0,31}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const MAX_SOURCES = 8;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_QUOTES = 1000;
const MAX_POINTER = 1024;
const MAX_TEXT = 256 * 1024;
const MAX_STRING_VALUE = 200;
const MAX_UNQUOTED = 10_000;
const MAX_UNQUOTED_CHARS = 200;

export type QuoteKind = "number" | "string" | "boolean";

export type QuoteEntry = {
  /** UTF-16 positions in `text`. */
  start: number;
  end: number;
  source: string;
  /** RFC 6901 JSON Pointer into the body of `source`. */
  pointer: string;
  value: string;
  kind: QuoteKind;
};

export type QuoteAnswer = {
  v: typeof QUOTE_ANSWER_VERSION;
  text: string;
  quotes: QuoteEntry[];
  /** SHA-256 of the UTF-8 bytes of each quoted body. */
  sources: { name: string; sha256: string }[];
  /** Every number in `text` outside the quotes, in reading order of the scan. Nobody checked these. */
  unquoted_numbers: string[];
};

export type FillQuotesInput = {
  /** Holes look like {{weather#/daily/0/max}}. */
  template: string;
  sources: Record<string, { body: string }>;
  /** Numbers the template may write itself, character for character. */
  allow_numbers?: readonly string[];
};

export type FillQuotesResult = { ok: true; answer: QuoteAnswer } | { ok: false; problems: string[] };

export type CheckQuoteItemState = "match" | "changed" | "source_changed" | "missing_body" | "pointer_missing";

export type CheckQuoteItem = {
  index: number;
  state: CheckQuoteItemState;
  source: string;
  pointer: string;
  value: string;
};

export type CheckQuotesResult = {
  verdict: "match" | "mismatch" | "unreadable";
  items: CheckQuoteItem[];
  problems: string[];
  unquoted_numbers: string[];
};

export function sha256Utf8Body(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

// Control, direction, zero-width and lone surrogate characters can make text look different from what it is.
const HIDDEN_CHARS_RE =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\p{Cs}]/u;

/** Numbers outside the quotes. Word lists are never complete, so this is a check on what it knows. */
function numbersIn(gap: string): string[] {
  const found = extractSurfaceNumbers(gap);
  for (const m of gap.matchAll(/\bdozens?\b/gi)) found.push(m[0]);
  for (const m of gap.matchAll(/\p{N}+/gu)) {
    if (!/^[0-9０-９]+$/.test(m[0])) found.push(m[0]);
  }
  for (const m of gap.matchAll(/(?<![\p{L}\p{N}])[-−－﹣]\p{N}+(?:[.．]\p{N}+)?/gu)) found.push(m[0]);
  return found;
}

function numbersOutside(text: string, quotes: readonly { start: number; end: number }[]): string[] {
  const out: string[] = [];
  let pos = 0;
  for (const q of quotes) {
    out.push(...numbersIn(text.slice(pos, q.start)));
    pos = q.end;
  }
  out.push(...numbersIn(text.slice(pos)));
  return out;
}

const STARTS_AS_NUMBER_RE = /^[-−－﹣+＋.．]?\p{N}/u;
const ENDS_AS_NUMBER_RE = /\p{N}$/u;
// What may touch a quoted number. Unicode has many signs that change a number, so the characters that are fine are
// listed and every other one is refused. A space always works.
const PLAIN = String.raw`\s\p{L}\p{Sc}"'“”‘’\x60*_|=<>~〜～≈≤≥→:：;；,，、。!！?？/／&#@•・…`;
const MAY_BE_BEFORE_RE = new RegExp(String.raw`[${PLAIN}\p{Ps}\p{Pi}]$`, "u");
const MAY_BE_AFTER_RE = new RegExp(String.raw`^[${PLAIN}\p{Pe}\p{Pf}.．%％‰°℃℉\-–—]`, "u");
// Fine on their own, and part of a number between digits: 1,2 1:2 1/2 1'2 1_2 1e2 1*2.
const JOINS = String.raw`[.．,，:：/／'’_^*eE]`;
// One letter between two numbers is read as one number (5x3, 5e3, 5点3), except in 5月3日, 5時3分 and the like.
const LETTER_BETWEEN = String.raw`(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\p{L}|[点割])`;
const JOINED_BEFORE_RE = new RegExp(
  // ー is a letter in コーヒー and a minus sign on its own.
  String.raw`(?:\p{N}(?:${JOINS}|${LETTER_BETWEEN})?|(?<![ぁ-んァ-ヶｦ-ﾟーｰ])[ーｰ]|[\u02b0-\u02ff]|(?:\bminus|\bnegative|マイナス)\s*)$`,
  "iu",
);
const JOINED_AFTER_RE = new RegExp(String.raw`^(?:\p{N}|(?:${JOINS}|${LETTER_BETWEEN})[^\s\p{L}]?\p{N})`, "u");
const MARK_RE = /\p{M}/u;

function gluedToNumber(text: string, q: { start: number; end: number; value: string }): boolean {
  // A combining mark right after a quote is drawn over its last character.
  const after = text.slice(q.end, q.end + 8);
  if (/^\p{M}/u.test(after)) return true;
  if (STARTS_AS_NUMBER_RE.test(q.value)) {
    let end = q.start;
    while (end > 0 && MARK_RE.test(text[end - 1]!)) end--;
    const before = text.slice(Math.max(0, end - 64), end);
    if (before !== "" && (!MAY_BE_BEFORE_RE.test(before) || JOINED_BEFORE_RE.test(before))) return true;
  }
  return ENDS_AS_NUMBER_RE.test(q.value) && after !== "" && (!MAY_BE_AFTER_RE.test(after) || JOINED_AFTER_RE.test(after));
}

type Scalar = { kind: QuoteKind; value: string };

function pointerParts(pointer: string): string[] | null {
  if (!pointer.startsWith("/") || pointer.length > MAX_POINTER || /~(?![01])/.test(pointer)) return null;
  return pointer
    .slice(1)
    .split("/")
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function scalarAt(root: RoleDecisionJsonValue, pointer: string): Scalar | "pointer_missing" | "not_quotable" {
  const parts = pointerParts(pointer);
  if (parts === null) return "pointer_missing";
  let cur = root;
  for (const part of parts) {
    let next: RoleDecisionJsonValue | undefined;
    if (cur.kind === "object") next = cur.entries.get(part);
    else if (cur.kind === "array" && /^(?:0|[1-9][0-9]{0,8})$/.test(part)) next = cur.items[Number(part)];
    if (next === undefined) return "pointer_missing";
    cur = next;
  }
  // `raw` is the number as the body wrote it. It never passes through a JavaScript number.
  if (cur.kind === "number") return { kind: "number", value: cur.raw };
  if (cur.kind === "boolean") return { kind: "boolean", value: cur.value ? "true" : "false" };
  if (cur.kind !== "string") return "not_quotable";
  const value = cur.value;
  if (value.length === 0 || value.length > MAX_STRING_VALUE || /[\n\t]/.test(value) || HIDDEN_CHARS_RE.test(value)) {
    return "not_quotable";
  }
  return { kind: "string", value };
}

type ReadBody = { ok: true; sha256: string; root: RoleDecisionJsonValue } | { ok: false; problem: string };

function readBody(body: unknown): ReadBody {
  if (typeof body !== "string") return { ok: false, problem: "source_body_invalid" };
  if (body.length > MAX_BODY_BYTES || Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
    return { ok: false, problem: "source_body_too_large" };
  }
  // A lone surrogate has no UTF-8 bytes of its own, so two bodies would share one hash.
  if (/\p{Cs}/u.test(body)) return { ok: false, problem: "source_body_invalid" };
  const parsed = parseRoleDecisionJson(body);
  if (!parsed.ok) {
    const known = parsed.error === "duplicate_key" || parsed.error === "depth_exceeded";
    return { ok: false, problem: known ? `source_${parsed.error}` : "source_json_invalid" };
  }
  return { ok: true, sha256: sha256Utf8Body(body), root: parsed.value };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNumberList(v: unknown): v is string[] {
  // The length comes first, so a very long list costs nothing.
  return Array.isArray(v) && v.length <= MAX_UNQUOTED && Array.from(v).every((n) => typeof n === "string" && n.length <= MAX_UNQUOTED_CHARS);
}

function hasExactly(v: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(v);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(v, k));
}

const HOLE_RE = /\{\{([a-z][a-z0-9_]{0,31})#(\/[^{}]*)\}\}/g;

export function fillQuotes(input: FillQuotesInput): FillQuotesResult {
  const fail = (...problems: string[]): FillQuotesResult => ({ ok: false, problems });
  try {
    if (!isObject(input) || typeof input.template !== "string") return fail("template_invalid");
    const { template, sources } = input;
    if (template.length > MAX_TEXT) return fail("template_too_large");
    if (!isObject(sources)) return fail("sources_invalid");
    const names: string[] = [];
    for (const name in sources) {
      if (names.push(name) > MAX_SOURCES) return fail("too_many_sources");
    }
    const allowed = input.allow_numbers ?? [];
    if (!isNumberList(allowed)) return fail("allow_numbers_invalid");
    const allow = new Set<string>(allowed);

    const problems = new Set<string>();
    const bodies = new Map<string, Extract<ReadBody, { ok: true }>>();
    for (const name of names) {
      if (!SOURCE_NAME_RE.test(name)) return fail("source_name_invalid");
      const source: unknown = sources[name];
      const read = readBody(isObject(source) ? source.body : undefined);
      if (read.ok) bodies.set(name, read);
      else problems.add(`${read.problem}:${name}`);
    }
    if (problems.size > 0) return fail(...problems);

    const holes = [...template.matchAll(HOLE_RE)];
    if (holes.length === 0) return fail("no_quotes");
    if (holes.length > MAX_QUOTES) return fail("too_many_quotes");

    let text = "";
    let pos = 0;
    const quotes: QuoteEntry[] = [];
    const addGap = (gap: string) => {
      // A hole with a typing mistake must not reach the reader as text.
      if (gap.includes("{{") || gap.includes("}}")) problems.add("hole_unreadable");
      text += gap;
    };
    for (const hole of holes) {
      addGap(template.slice(pos, hole.index));
      pos = hole.index + hole[0].length;
      const [, source, pointer] = hole as unknown as [string, string, string];
      const body = bodies.get(source);
      if (body === undefined) {
        problems.add(`source_missing:${source}`);
        continue;
      }
      const at = scalarAt(body.root, pointer);
      if (typeof at === "string") {
        problems.add(`${at}:${source}#${pointer}`);
        continue;
      }
      quotes.push({ start: text.length, end: text.length + at.value.length, source, pointer, ...at });
      text += at.value;
      if (text.length > MAX_TEXT) return fail("text_too_large");
    }
    addGap(template.slice(pos));
    if (problems.size > 0) return fail(...problems);

    const unquoted_numbers = numbersOutside(text, quotes);
    if (unquoted_numbers.some((n) => !allow.has(n))) return fail("extra_number");
    if (unquoted_numbers.length > MAX_UNQUOTED) return fail("too_many_unquoted_numbers");
    const used = [...new Set(quotes.map((q) => q.source))].sort();
    const answer: QuoteAnswer = {
      v: QUOTE_ANSWER_VERSION,
      text,
      quotes,
      sources: used.map((name) => ({ name, sha256: bodies.get(name)!.sha256 })),
      unquoted_numbers,
    };
    // The checker decides, so an answer that leaves here always passes it.
    const checked = checkQuotes({
      answer,
      bodies: Object.fromEntries(used.map((name) => [name, sources[name]!.body])),
    });
    return checked.verdict === "match" ? { ok: true, answer } : fail(...checked.problems);
  } catch {
    return fail("internal_error");
  }
}

function readAnswer(raw: unknown): QuoteAnswer | string {
  if (!isObject(raw) || !hasExactly(raw, ["v", "text", "quotes", "sources", "unquoted_numbers"])) {
    return "answer_fields_invalid";
  }
  const { text, quotes, sources, unquoted_numbers } = raw;
  if (raw.v !== QUOTE_ANSWER_VERSION) return "answer_version_invalid";
  if (typeof text !== "string" || text.length > MAX_TEXT) return "answer_text_invalid";
  if (HIDDEN_CHARS_RE.test(text)) return "answer_text_hidden_characters";
  if (!Array.isArray(quotes) || quotes.length === 0 || quotes.length > MAX_QUOTES) return "answer_quotes_invalid";
  if (!Array.isArray(sources) || sources.length > MAX_SOURCES) return "answer_sources_invalid";
  if (!isNumberList(unquoted_numbers)) return "answer_unquoted_invalid";
  const named = new Set<string>();
  for (const s of sources as unknown[]) {
    if (!isObject(s) || !hasExactly(s, ["name", "sha256"])) return "answer_sources_invalid";
    if (typeof s.name !== "string" || !SOURCE_NAME_RE.test(s.name) || named.has(s.name)) return "answer_sources_invalid";
    if (typeof s.sha256 !== "string" || !SHA256_RE.test(s.sha256)) return "answer_sources_invalid";
    named.add(s.name);
  }
  const quoted = new Set<string>();
  let pos = 0;
  for (const q of quotes as unknown[]) {
    if (!isObject(q) || !hasExactly(q, ["start", "end", "source", "pointer", "value", "kind"])) return "quote_fields_invalid";
    if (!Number.isSafeInteger(q.start) || !Number.isSafeInteger(q.end)) return "quote_range_invalid";
    const [start, end] = [q.start as number, q.end as number];
    // In order, not empty, not overlapping, inside the text.
    if (start < pos || end <= start || end > text.length) return "quote_range_invalid";
    pos = end;
    if (typeof q.source !== "string" || !named.has(q.source)) return "quote_source_invalid";
    if (typeof q.pointer !== "string" || pointerParts(q.pointer) === null) return "quote_pointer_invalid";
    if (typeof q.value !== "string") return "quote_value_invalid";
    if (q.kind !== "number" && q.kind !== "string" && q.kind !== "boolean") return "quote_kind_invalid";
    quoted.add(q.source);
  }
  // A listed source that no quote uses would look checked.
  if (quoted.size !== named.size) return "answer_sources_invalid";
  return raw as unknown as QuoteAnswer;
}

export function checkQuotes(input: { answer: unknown; bodies: Record<string, string> }): CheckQuotesResult {
  const unreadable = (problem: string): CheckQuotesResult => ({
    verdict: "unreadable",
    items: [],
    problems: [problem],
    unquoted_numbers: [],
  });
  try {
    if (!isObject(input) || !isObject(input.bodies)) return unreadable("bodies_invalid");
    const answer = readAnswer(input.answer);
    if (typeof answer === "string") return unreadable(answer);

    const problems = new Set<string>();
    // Each body is hashed and parsed once, however many quotes point into it.
    const bodies = new Map<string, ReadBody | "missing_body" | "source_changed">();
    for (const { name, sha256 } of answer.sources) {
      if (!Object.hasOwn(input.bodies, name)) {
        bodies.set(name, "missing_body");
        continue;
      }
      const read = readBody(input.bodies[name]);
      if (!read.ok) problems.add(`${read.problem}:${name}`);
      bodies.set(name, read.ok && read.sha256 !== sha256 ? "source_changed" : read);
    }

    const items = answer.quotes.map((q, index): CheckQuoteItem => {
      const item = (state: CheckQuoteItemState) => ({ index, state, source: q.source, pointer: q.pointer, value: q.value });
      const body = bodies.get(q.source)!;
      if (typeof body === "string") return item(body);
      if (!body.ok) return item("source_changed");
      const at = scalarAt(body.root, q.pointer);
      if (at === "pointer_missing") return item("pointer_missing");
      if (at === "not_quotable" || at.kind !== q.kind) return item("changed");
      const same = at.value === q.value && answer.text.slice(q.start, q.end) === q.value;
      if (same && gluedToNumber(answer.text, q)) problems.add(`quote_glued_to_number:${index}`);
      return item(same ? "match" : "changed");
    });

    const outside = numbersOutside(answer.text, answer.quotes);
    const listed = answer.unquoted_numbers;
    if (outside.length !== listed.length || outside.some((n, i) => n !== listed[i])) problems.add("extra_number");

    const match = problems.size === 0 && items.every((i) => i.state === "match");
    return { verdict: match ? "match" : "mismatch", items, problems: [...problems], unquoted_numbers: outside };
  } catch {
    return unreadable("internal_error");
  }
}

/** One line per quote, for a reader. Full hashes stay in `answer.sources`. */
export function formatQuoteSources(answer: QuoteAnswer): string {
  const sha = new Map(answer.sources.map((s) => [s.name, s.sha256]));
  return answer.quotes
    .map((q, i) => `[${i + 1}] ${q.source} ${q.pointer} = ${q.value} (sha256 ${(sha.get(q.source) ?? "").slice(0, 12)}…)`)
    .join("\n");
}
