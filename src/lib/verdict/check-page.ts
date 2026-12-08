// 2026-12-08 監査 r2 B/C: /check?url= のページ（src/app/check/page.tsx）の小さな純関数。

/** 見出しに使う `{host}{path}`。記録頁の resource_key と同じ形。読めない値はそのまま返す。 */
export function checkPageSubject(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname === "/" ? "" : u.pathname;
    return `${u.host}${path}`;
  } catch {
    return url;
  }
}

/** 見出し（記録頁の recordPageHeading と同じ文）。 */
export function checkPageHeading(url: string): string {
  return `Does ${checkPageSubject(url)} deliver when paid?`;
}
