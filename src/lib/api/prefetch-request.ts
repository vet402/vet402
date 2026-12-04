// Next のリンク先読み・RSC 先読みの判定と、その別枠の上限。
// /payee・/agent（src/lib/scoring/public-page-limit.ts）と /sellers（src/lib/sellers/page-limit.ts）の両方が使う。
// public-page-limit.ts は page-limit.ts の rateLimitPageHtml を読むので、page-limit.ts から
// public-page-limit.ts を読むと循環して初期化前参照になる。共通部分をここに切り出した（2026-12-03）。

/**
 * 先読みは別の広い枠で数える。先読みのヘッダは呼び手が自由に付けられるので、枠を外す理由にはしない
 * （11/22 証明の監査 whitehat-R5-2 / adversary-N2。前は数えずに通していた）。
 */
export const PREFETCH_RL_LIMIT = 60;

/** Next のリンク先読み・RSC 先読みか（adversary-4）。 */
export function isPrefetchRequest(request: Request): boolean {
  const h = request.headers;
  if (h.get("next-router-prefetch") === "1") return true;
  const purpose = (h.get("purpose") ?? h.get("sec-purpose") ?? "").toLowerCase();
  if (purpose.includes("prefetch")) return true;
  if (h.get("rsc") === "1" && h.get("next-router-prefetch") != null) return true;
  return false;
}
