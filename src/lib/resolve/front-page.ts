// 聞かれた URL が、ホストの入口のページ（経路もクエリも無い）か。売り手の有料の URL は普通その下の経路にある。
import { SITE_URL } from "@/lib/site-url";

/** 入口のページなら、そのホスト名。違えば null。 */
export function frontPageHost(url: string): string | null {
  try {
    const u = new URL(url);
    return u.pathname === "/" && u.search === "" ? u.hostname : null;
  } catch {
    return null;
  }
}

/** ホストごとの記録のページ。 */
export const hostRecordsUrl = (host: string): string => `${SITE_URL}/sellers/${host}`;
