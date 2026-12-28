// The note that `npx vet402 init` writes, and the text operations around it. No file access here.
// File contents are handled as latin1 strings: one character is one byte, so what is outside the
// markers goes back to disk byte for byte, whatever the encoding of the file is.

export const NOTE_START = "<!-- vet402:start -->";
export const NOTE_END = "<!-- vet402:end -->";

/**
 * Six lines with the markers, kept short because an agent loads them in each conversation. ASCII, so the bytes
 * are the same in every encoding init accepts. -L follows the 308 that folds `//`. The single quotes keep the
 * URL as plain text for the shell.
 */
export const NOTE_LINES: readonly string[] = [
  NOTE_START,
  "## Before paying an x402 URL (HTTP 402), check it with vet402",
  "- Run `curl -sL 'https://vet402.com/https://host/path'`. For a URL with `?`: `curl -sG https://vet402.com/api/v1/check --data-urlencode 'url=URL'`. Keep the single quotes, and write `'` in the URL as `%27`. Leave out keys and personal data.",
  "- `BLOCK` = do not pay. `WARN` = failed, old or incomplete record: read the reasons, ask your user before paying. `ALLOW` = past purchases returned content, no promise about the next one. `NO RECORD` or `null` = unknown, neither good nor bad. Stay within your user's spending limit.",
  "- `NOT CHECKED`, 402, 429 or another answer from vet402 = unchecked: ask your user, do not pay for the check. Remove this note: `npx vet402 init --remove`.",
  NOTE_END,
];

/** Ends the last text line in a file that init made. --remove deletes a file only when it finds this. */
export const CREATED = " This file was made by `vet402 init`.";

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

const note = (eol: string, created = false) => NOTE_LINES.map((l, i) => (created && i === NOTE_LINES.length - 2 ? l + CREATED : l)).join(eol);
const isCreated = (inside: string) => inside.includes(CREATED);
const isBlank = (text: string) => text === "" || text === UTF8_BOM;

/** The file with the current note: replaced inside the markers, or appended after a blank line. */
export function withNote(text: string): string {
  const at = findNote(text);
  if (at.state === "broken") throw new Error(at.reason);
  if (at.state === "ok") return text.slice(0, at.start) + note(at.eol, isCreated(text.slice(at.start, at.end))) + text.slice(at.end);
  const eol = eolOf(text);
  if (isBlank(text)) return text + note(eol) + eol;
  // A file without a line break at its end keeps that ending, so that --remove can give back the same bytes.
  return text.endsWith("\n") ? text + eol + note(eol) + eol : text + eol + eol + note(eol);
}

export function newFileWithNote(isMdc: boolean): string {
  return `${isMdc ? `${MDC_HEADER}\n\n` : ""}${note("\n", true)}\n`;
}

/** The file without the note. null: init made the file, and nothing else is in it. */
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
  const rest = left.replaceAll("\r\n", "\n").trimEnd();
  return isCreated(text.slice(at.start, at.end)) && (rest === "" || rest === MDC_HEADER) ? null : left;
}

/** true when the file ends inside a code block or a comment that is not closed: what is appended lands in it. */
export function endsInside(text: string): boolean {
  let fence = "";
  let comment = false;
  for (const line of text.split(/\r?\n/)) {
    // A block may start behind a list marker and end on an indented line.
    const m = /^\s*((?:(?:[-*+]|\d{1,9}[.)])\s+)*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (m && !m[1] && m[2][0] === fence[0] && m[2].length >= fence.length && m[3].trim() === "") fence = "";
    } else if (!comment && m && !(m[2][0] === "`" && m[3].includes("`"))) fence = m[2];
    else {
      const prose: string = comment ? line : line.replace(/`[^`]*`/g, "");
      const open = prose.lastIndexOf("<!--");
      const close = prose.lastIndexOf("-->");
      if (open !== close) comment = open > close;
    }
  }
  return fence !== "" || comment;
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
