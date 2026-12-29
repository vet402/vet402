// ============================================================
// 失敗の辞典の索引の絞り込み。貼った文の一部でも、エラー文を含む長い応答の丸ごとでも当たる。
// 入口: matchesX402Error。依存なし（ブラウザの側でも動く）。貼った文はどこへも送らない。
// ============================================================
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** 名前が語の切れ目で入っているか。もっと長い別のエラー名の一部には当てない。 */
function includesName(q: string, name: string): boolean {
  const word = /[a-z0-9_]/;
  for (let i = q.indexOf(name); i >= 0; i = q.indexOf(name, i + 1)) {
    if (!word.test(q[i - 1] ?? "") && !word.test(q[i + name.length] ?? "")) return true;
  }
  return false;
}

export type MatchableError = { text: string; alsoSeenAs: readonly string[]; short: string };

export function matchesX402Error(query: string, error: MatchableError): boolean {
  const q = norm(query);
  if (q === "") return true;
  const names = [error.text, ...error.alsoSeenAs].map(norm);
  if (names.some((n) => includesName(q, n))) return true;
  const hay = [...names, norm(error.short)].join("\n");
  return q.split(" ").every((word) => hay.includes(word));
}
