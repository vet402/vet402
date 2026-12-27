// The note that `npx vet402 init` writes, and the text operations around it. No file access here.
// File contents are handled as latin1 strings: one character is one byte, so what is outside the
// markers goes back to disk byte for byte, whatever the encoding of the file is.

export const NOTE_START = "<!-- vet402:start -->";
export const NOTE_END = "<!-- vet402:end -->";

/** Six lines with the markers. ASCII, so the bytes are the same in every encoding init accepts. */
export const NOTE_LINES: readonly string[] = [
  NOTE_START,
  "## Before paying an x402 URL: check it with vet402",
  '- When a URL answers HTTP 402 with x402 payment terms, first run `curl -sG https://vet402.com/api/v1/check --data-urlencode "url=THE_URL"`. It needs no key. Leave keys, logins and personal data out of THE_URL. Where the short form is live, `https://vet402.com/https://host/path` answers in plain text.',
  "- Read `recommendation`. `BLOCK`: do not pay. `null`: vet402 has no verdict, which says nothing good or bad about the seller. `ALLOW` and `WARN` describe past purchases. Set your own spending limit in each case.",
  "- If vet402 itself answers 402 or 429, the URL was not checked: ask your user before paying for a check. To remove this note, run `npx vet402 init --remove`.",
  NOTE_END,
];

/** A new Cursor rule file needs this header: Cursor reads `.mdc` files and applies them by their frontmatter. */
const MDC_HEADER = ["---", "description: Check an x402 URL before paying it", "alwaysApply: true", "---"].join("\n");

const UTF8_BOM = "\u00ef\u00bb\u00bf";
const ANY_MARKER = /<!--\s*vet402:(?:start|end)\s*-->/gi;

export type NoteState = { state: "none" } | { state: "broken"; reason: string } | { state: "ok"; start: number; end: number; eol: string };

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** Where the note is. Anything but one start line followed by one end line is "broken". */
export function findNote(text: string): NoteState {
  const markers = text.match(ANY_MARKER) ?? [];
  if (markers.length === 0) return { state: "none" };
  if (markers.length !== 2 || count(text, NOTE_START) !== 1 || count(text, NOTE_END) !== 1) {
    return { state: "broken", reason: `expected one start marker and one end marker, found ${markers.length} marker(s)` };
  }
  const start = text.indexOf(NOTE_START);
  const endMarker = text.indexOf(NOTE_END);
  if (endMarker < start) return { state: "broken", reason: "the end marker comes before the start marker" };
  const end = endMarker + NOTE_END.length;
  const eol = /^\r?\n/.exec(text.slice(start + NOTE_START.length))?.[0];
  const before = text.slice(0, start);
  const startsLine = isBlank(before) || before.endsWith("\n");
  const endsLine = end === text.length || /^\r?\n/.test(text.slice(end));
  if (!eol || !startsLine || !endsLine || text[endMarker - 1] !== "\n") {
    return { state: "broken", reason: "a marker shares its line with other text" };
  }
  return { state: "ok", start, end, eol };
}

/** The line ending most lines of the file use. */
function eolOf(text: string): string {
  const crlf = count(text, "\r\n");
  return crlf > count(text, "\n") - crlf ? "\r\n" : "\n";
}

const note = (eol: string) => NOTE_LINES.join(eol);
const isBlank = (text: string) => text === "" || text === UTF8_BOM;

/** The file with the current note: replaced inside the markers, or appended after a blank line. */
export function withNote(text: string): string {
  const at = findNote(text);
  if (at.state === "broken") throw new Error(at.reason);
  if (at.state === "ok") return text.slice(0, at.start) + note(at.eol) + text.slice(at.end);
  const eol = eolOf(text);
  if (isBlank(text)) return text + note(eol) + eol;
  // A file without a line break at its end keeps that ending, so that --remove can give back the same bytes.
  return text.endsWith("\n") ? text + eol + note(eol) + eol : text + eol + eol + note(eol);
}

export function newFileWithNote(isMdc: boolean): string {
  return (isMdc ? `${MDC_HEADER}\n\n` : "") + withNote("");
}

/** The file without the note. null: nothing is left that init did not write. */
export function withoutNote(text: string): string | null {
  const at = findNote(text);
  if (at.state === "broken") throw new Error(at.reason);
  if (at.state === "none") return text;
  let before = text.slice(0, at.start);
  const after = text.slice(at.end).replace(/^\r?\n/, "");
  // The blank line above the note is init's own when the note is the last thing in the file.
  // Text that somebody added below the note keeps it.
  if (after === "") {
    const blank = at.end === text.length ? at.eol + at.eol : at.eol;
    const rest = before.slice(0, -blank.length);
    if (before.endsWith(blank) && (blank !== at.eol || rest.endsWith("\n"))) before = rest;
  }
  const left = before + after;
  return left === "" || left.replaceAll("\r\n", "\n").trimEnd() === MDC_HEADER ? null : left;
}

const utf8 = (latin1: string) => Buffer.from(latin1, "latin1").toString("utf8");

/** Control and direction characters in a file or a path must not repaint the screen the user agrees on. */
export function printable(s: string): string {
  return s.replace(
    /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function splitLines(text: string): string[] {
  return text === "" ? [] : text.split(/(?<=\n)/);
}

/** A unified diff of one change. null stands for a file that does not exist. */
export function renderDiff(name: string, before: string | null, after: string | null, context = 3): string {
  const a = splitLines(before ?? "");
  const b = splitLines(after ?? "");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const from = Math.max(0, head - context);
  const keep = Math.min(tail, context);
  const aEnd = a.length - tail;
  const bEnd = b.length - tail;
  const show = (sign: string, line: string) =>
    `${sign}${printable(utf8(line.replace(/\r?\n$/, "")))}${line.endsWith("\n") ? "" : "\n\\ No newline at end of file"}`;
  const range = (length: number) => `${length === 0 ? from : from + 1},${length}`;
  const shown = printable(name);
  return [
    before === null ? "--- /dev/null" : `--- a/${shown}`,
    after === null ? "+++ /dev/null" : `+++ b/${shown}`,
    `@@ -${range(aEnd + keep - from)} +${range(bEnd + keep - from)} @@`,
    ...a.slice(from, head).map((l) => show(" ", l)),
    ...a.slice(head, aEnd).map((l) => show("-", l)),
    ...b.slice(head, bEnd).map((l) => show("+", l)),
    ...a.slice(aEnd, aEnd + keep).map((l) => show(" ", l)),
  ].join("\n");
}
