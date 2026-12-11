/**
 * 判定が無い 200。カタログに無い URL（not_in_catalog）と、名乗った網に掲載が無い
 * decision（network_unmatched）は、同じ無課金の答え。verify / settle / payTo / 額は見ない。
 */
export function isNoVerdictAnswer(body: unknown): boolean {
  if (typeof body !== "object" || body === null) return false;
  const row = body as { not_in_catalog?: unknown; network_unmatched?: unknown };
  return row.not_in_catalog === true || row.network_unmatched === true;
}
