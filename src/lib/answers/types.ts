// ============================================================
// 表とコードの載る記事（/blog の一部）の本文の形。HTML（AnswerBody.tsx）と .md（markdown.ts）が同じ配列から描く。
// 入口: AnswerBlock、inlineParts、utcText。
// 文の中の印は 3 つだけ: `コード`、そのままの https の URL、[言葉](https の URL)。後の 2 つは HTML ではリンクになる。
// ============================================================

export type AnswerBlock =
  | { kind: "h2" | "p"; text: string }
  | { kind: "ul" | "ol"; items: readonly string[] }
  | { kind: "code"; lang: "bash" | "python" | "sh" | "text"; label: string; code: string }
  | { kind: "table"; label: string; head: readonly string[]; rows: readonly (readonly string[])[]; numeric?: boolean };

export type InlinePart = { kind: "text" | "code" | "url"; text: string } | { kind: "link"; text: string; href: string };

/** 文を、地の文・コード・URL・言葉つきのリンクに分ける。URL の後の句読点は地の文に残す。 */
export function inlineParts(text: string): InlinePart[] {
  const out: InlinePart[] = [];
  let at = 0;
  for (const m of text.matchAll(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|`([^`]+)`|https:\/\/[^\s`]*[^\s`.,:)]/g)) {
    if (m.index > at) out.push({ kind: "text", text: text.slice(at, m.index) });
    if (m[1] !== undefined && m[2] !== undefined) out.push({ kind: "link", text: m[1], href: m[2] });
    else out.push(m[3] === undefined ? { kind: "url", text: m[0] } : { kind: "code", text: m[3] });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ kind: "text", text: text.slice(at) });
  return out;
}

/** 2026-01-02T03:04:05Z → 2026-01-02 at 03:04 UTC */
export const utcText = (iso: string) => `${iso.slice(0, 10)} at ${iso.slice(11, 16)} UTC`;
