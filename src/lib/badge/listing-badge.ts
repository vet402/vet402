// ============================================================
// 出品 URL 1 つで貼れる受領証バッジ（2026-12-16・x402 の一覧・市場向け）。
//
// 一覧は vet402 の出品 id を知らず、出品の URL だけを持っている。/api/v1/check と同じ選び方
// （network を名乗らなければ Base を先に・名乗れば Celo や Arc の出品）で出品を1つ決め、
// 既存の /api/badge/endpoint/<id>.svg と記録の頁へ送る。描画は endpoint バッジが持つ（有料／L0 のみ／未測定）。
// 目録に無い・選べない URL は「まだ測っていない」バッジと /check の頁へ送る（別の出品の判定へ落とさない）。
// ============================================================
import { UUID_RE } from "@/lib/validation/uuid";

const RECORD_PATH = /\/observatory\/e\/([0-9a-f-]{36})(?:[/?#]|$)/i;

/** check の record_url（https://vet402.com/observatory/e/<id>）から出品 id を取る。読めなければ null。 */
export function endpointIdFromRecordUrl(recordUrl: string | null | undefined): string | null {
  if (!recordUrl) return null;
  const m = RECORD_PATH.exec(recordUrl);
  if (!m) return null;
  const id = m[1].toLowerCase();
  return UUID_RE.test(id) ? id : null;
}

export type ListingBadgeTarget = "badge" | "record";

/** `to` の値。無ければ badge。知らない値は null（400）。 */
export function parseListingBadgeTarget(raw: string | null): ListingBadgeTarget | null {
  if (raw === null || raw === "" || raw === "badge") return "badge";
  if (raw === "record") return "record";
  return null;
}

/**
 * 送り先のパス（同じサイトの中だけ。外の URL を組み立てない）。
 * 出品が決まらないバッジは null（呼び手がその場で「まだ測っていない」を描く）。
 * 記録の頁は、出品が決まらなければ /check の頁（目録に無いことをそこで言う。/check の頁は network を取らない）。
 */
export function listingBadgeLocation(
  target: ListingBadgeTarget,
  endpointId: string | null,
  query: { url: string; method?: string | null },
): string | null {
  if (endpointId) {
    return target === "badge" ? `/api/badge/endpoint/${endpointId}.svg` : `/observatory/e/${endpointId}`;
  }
  if (target === "badge") return null;
  const p = new URLSearchParams({ url: query.url });
  if (query.method) p.set("method", query.method);
  return `/check?${p.toString()}`;
}
