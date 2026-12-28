// ============================================================
// host の欄に URL を渡されたとき、ホスト名を取り出す。
// 入口: hostOfText。
// ============================================================
import { completeHttpsUrl } from "@/lib/ids/url-text";
import { parseKysHostQuery } from "@/lib/kys/host-query";

/** ホスト名そのもの、または URL（https:// の有無は問わない）から、正規のホスト名。決められなければ null。 */
export function hostOfText(raw: string | null): string | null {
  const bare = parseKysHostQuery(raw);
  if (bare || raw === null || raw.length > 2048) return bare;
  let url: URL;
  try {
    url = new URL(completeHttpsUrl(raw.trim()));
  } catch {
    return null;
  }
  // 別のポートは別の売り手かもしれず、user:pass@ は書き間違いか成りすまし。どちらも推測しない。
  if (!/^https?:$/.test(url.protocol) || url.port !== "" || url.username !== "" || url.password !== "") return null;
  return parseKysHostQuery(url.hostname);
}
