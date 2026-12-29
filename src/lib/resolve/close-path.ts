// ============================================================
// 記録の無い URL と、同じホストの掲載の経路の近さ（打ち間違い・区切りの過不足・単数と複数）。
// 入口: pathCloseness、CLOSE_PATH、isClosePath。純関数。判定には使わない。
// ============================================================

/** これ以上なら「この URL の事か」と聞く。同じ語が 3 分の 2 より多い。 */
export const CLOSE_PATH = 0.67;
/** 比べる語の数の上限。 */
const MAX_WORDS = 24;

function wordsOf(url: string): string[] | null {
  if (!URL.canParse(url)) return null;
  let path = new URL(url).pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // 読めない綴りは、そのまま比べる。
  }
  const all = path.toLowerCase().split(/[/\-_.\s]+/).filter(Boolean);
  // api と版は、どの経路にもあるので数えない（/api/v1/create/user と /api/v1/delete/user を近いと言わない）。
  const words = all.filter((w) => !/^(?:apis?|v\d+)$/.test(w));
  return (words.length > 0 ? words : all).slice(0, MAX_WORDS);
}

/** 1 字の足し・抜け・隣どうしの入れ替わりまで。1 字の違いは 6 字以上の語だけ（send と seed は別の語）。短い語は同じ綴りだけ。 */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [ra, rb] = [a.slice(i), b.slice(i)];
  return ra.slice(1) === rb || ra === rb.slice(1) || (a.length >= 6 && ra.slice(1) === rb.slice(1)) || (ra[0] === rb[1] && ra[1] === rb[0] && ra.slice(2) === rb.slice(2));
}

/** 0〜1。同じ並びで共通する語の割合。どちらかに語が無ければ 0。 */
export function pathCloseness(a: string, b: string): number {
  const [x, y] = [wordsOf(a), wordsOf(b)];
  if (!x?.length || !y?.length) return 0;
  const best = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) {
      best[i]![j] = sameWord(x[i - 1]!, y[j - 1]!) ? best[i - 1]![j - 1]! + 1 : Math.max(best[i - 1]![j]!, best[i]![j - 1]!);
    }
  }
  return (2 * best[x.length]![y.length]!) / (x.length + y.length);
}

export const isClosePath = (a: string, b: string): boolean => pathCloseness(a, b) >= CLOSE_PATH;
