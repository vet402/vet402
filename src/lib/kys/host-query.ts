// GET /api/v1/kys?host= のホスト引数（鍵なし・読むだけ）。
// 正規化は sellerHostOf（src/lib/sellers/host.ts）と同じ。scheme・port・path・空白・IP は 400 invalid_host。
import { isIP } from "node:net";
import { parseSellerHostParam, sellerHostOf } from "@/lib/sellers/host";

/** クエリの host 値を読む。不正なら null（route は 400 invalid_host）。 */
export function parseKysHostQuery(raw: string | null): string | null {
  if (raw === null || raw === "") return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const trimmed = decoded.trim();
  if (trimmed !== decoded || /\s/.test(trimmed)) return null;
  if (trimmed.includes("://") || trimmed.includes("/") || trimmed.includes(":")) return null;
  const normalized = sellerHostOf(trimmed);
  if (isIP(normalized) !== 0) return null;
  return parseSellerHostParam(normalized);
}