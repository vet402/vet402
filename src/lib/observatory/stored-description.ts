// カタログに保存する説明文の上限（audit-inputs 2026-12-26）。公開の seller_description は 200 字だが、
// DB にはもっと長い第三者入力が来うる。usebuy-catalog が 4000 字で切っていたのでそれに揃える。
export const STORED_DESCRIPTION_MAX_CHARS = 4000;

/** 保存前に切る。切った印は付けない（公開表示の slice は別）。 */
export function truncateStoredDescription(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const flat = raw.replace(/\s+/g, " ").trim();
  if (flat === "") return null;
  const cps = [...flat];
  if (cps.length <= STORED_DESCRIPTION_MAX_CHARS) return flat;
  return cps.slice(0, STORED_DESCRIPTION_MAX_CHARS).join("");
}