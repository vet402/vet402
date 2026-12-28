// ============================================================
// Accept の読み方（2026-12-28）。text/markdown を名指しした相手だけに文字を返すかを決める。
// ブラウザは text/markdown を送らない。Claude Code の WebFetch は `text/markdown, text/html, */*` を送る（2026-12-28 実測）ので、
// 同じ q なら文字を返す。型の名前は大文字と小文字を区別しない（RFC 9110 8.3.1）。
// 入口: prefersMarkdown、ACCEPTS_HTML_PATTERN。
// ============================================================

function qOf(accept: string, type: string): number | null {
  let best: number | null = null;
  for (const part of accept.toLowerCase().split(",")) {
    const [name, ...params] = part.split(";").map((s) => s.trim());
    if (name !== type) continue;
    const raw = params.find((p) => p.startsWith("q="))?.slice(2);
    const q = raw === undefined ? 1 : Number(raw);
    // 読めない q は 0 とみなす（文字を押しつけない側に倒す）。
    const value = raw !== "" && Number.isFinite(q) && q >= 0 && q <= 1 ? q : 0;
    best = best === null ? value : Math.max(best, value);
  }
  return best;
}

/** text/markdown を名指しし、text/html より低く置いていない時だけ true。星印では true にしない。 */
export function prefersMarkdown(accept: string | null): boolean {
  if (!accept) return false;
  const md = qOf(accept, "text/markdown");
  return md !== null && md > 0 && md >= (qOf(accept, "text/html") ?? 0);
}

/** next.config の has/missing は大文字小文字を分けて比べるので、文字ごとに両方を書く。 */
export const ACCEPTS_HTML_PATTERN = ".*[tT][eE][xX][tT]/[hH][tT][mM][lL].*";
