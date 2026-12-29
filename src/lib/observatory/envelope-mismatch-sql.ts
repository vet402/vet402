// 何も import しない（/sellers の頁からも読むので、支払いのモジュールに届かせない）。

/** この時刻より前の購入だけを envelopeDiffersFromChallengeSql が見る。後の購入は、402 の写しをそのまま送る。 */
export const ENVELOPE_COPIES_CHALLENGE_SINCE = "2026-12-07T04:36:46Z";

/**
 * vet402 が送った封筒が、同じ購入で受け取った 402 と食い違っていた古い行か（SQL・真偽 1 つだけを返す）。
 * 読み手（sellers/reader.ts・decision/l1-window-purchases.ts）はこの真偽だけを受け取り、2 列の中身は外へ出さない。
 * 店の文だけでは真にならない: 日付・網・方式・行に残した 402 と送った封筒の差・断りの型を全部要る。2 列の無い行は偽。
 * 重い 2 列は、安い条件を通った行だけ開く（CASE）。
 */
export function envelopeDiffersFromChallengeSql(alias: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) throw new Error("envelopeDiffersFromChallengeSql: alias must be a plain identifier");
  const p = `${alias}.`;
  const asked = `${p}challenge_402 #> '{document,resource,url}'`;
  const sent = `${p}payment_payload #> '{decoded,resource,url}'`;
  return (
    `coalesce(CASE WHEN ${p}status = 'settle_failed' AND ${p}http_status_paid = 402 AND coalesce(${p}tx_hash, '') = ''` +
    ` AND ${p}network = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'` +
    ` AND ${p}attempted_at < TIMESTAMPTZ '${ENVELOPE_COPIES_CHALLENGE_SINCE}'` +
    ` AND ${p}raw_response_meta->>'bodyHead' ~ '"message"\\s*:\\s*"Resource mismatch:'` +
    ` THEN ${p}payment_payload #>> '{decoded,accepted,scheme}' = 'exact'` +
    ` AND jsonb_typeof(${asked}) = 'string' AND jsonb_typeof(${sent}) = 'string'` +
    ` AND ${p}payment_payload #> '{decoded,resource}' = jsonb_build_object('url', ${sent})` +
    ` AND ${sent} <> ${asked} END, false)`
  );
}
