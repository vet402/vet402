// ============================================================
// 見本の ID がパス区切りになっている URL（2027-01-02）。
//
// `/v1/test/foo` のようにセグメント全体が test・example などのとき、前回 400/404 なら
// 自動購入候補から外す。セグメントの途中（/latest・/testing）は対象外。
// ============================================================

const SAMPLE_ID_LITERAL_SEGMENTS = new Set([
  "test",
  "example",
  "sample",
  "placeholder",
  "string",
  "undefined",
  "null",
]);

const BRACE_SEGMENT = /^\{[^/]*\}$/i;
const ENCODED_BRACE_SEGMENT = /^%7B[^/]*%7D$/i;
const COLON_PARAM_SEGMENT = /^:[A-Za-z_][\w-]*$/;

export function isSampleIdPathSegment(segment: string): boolean {
  if (segment === "") return false;
  if (SAMPLE_ID_LITERAL_SEGMENTS.has(segment.toLowerCase())) return true;
  if (BRACE_SEGMENT.test(segment)) return true;
  if (ENCODED_BRACE_SEGMENT.test(segment)) return true;
  if (COLON_PARAM_SEGMENT.test(segment)) return true;
  return false;
}

/** 純関数。pathname のいずれかの区切りが見本 ID なら true。 */
export function hasSampleIdPathSegment(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.pathname.split("/").some((s) => s !== "" && isSampleIdPathSegment(s));
}
