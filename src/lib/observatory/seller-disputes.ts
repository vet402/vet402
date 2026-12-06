// ============================================================
// 売り手からの申し立てと vet402 の判定（2026-12-06・リポで公開の正典）。
//
// 1 件 = 売り手が測定の結果（fail_reason）に申し立てをし、vet402 が判定した 1 回。公開頁 /x402/seller-disputes と
// 売り手頁の節（src/app/sellers/[host]/DisputesSection.tsx）がここを読み、判定の後に測定で何が変わったかを DB から数える
// （seller-disputes-public.ts）。
//
// 出す物: 日付・対象の host（接尾辞）・payTo・理由コード・受付時点の数・vet402 の判定（英語の公開文）。
// 出さない物: 売り手のメールの文面・異議の中身（売り手の言葉）・メールアドレス・人名。RetestRequestsSection と同じ方針。
// このファイルは DB も支払いのコードも import しない（OG 画像・sitemap・売り手頁から読むため）。
//
// 公開の英語: 主語は vet402。we・em dash・セミコロン・通話の誘いを書かない。
// ============================================================

export type SellerDispute = {
  id: string;
  /** 申し立てを受けた日（JST）。 */
  receivedOn: string;
  /** vet402 が判定を返した日（JST）。 */
  repliedOn: string;
  /** この接尾辞の host 全部が対象（host そのもの、または「.接尾辞」で終わる host）。小文字。 */
  hostSuffix: string;
  /** 掲載の受取先（表示用。数える母集団は hostSuffix で決める）。 */
  payTo: string;
  /** 申し立ての対象の理由コード（x402_l0_probes.fail_reason）。 */
  failReason: string;
  /** 受付時点の数: active 掲載の数と、最新の L0 が failReason の数。 */
  atReceipt: { listings: number; failing: number };
  /** vet402 の判定（英語の公開文）。 */
  decision: string;
  /** 判定の根拠の頁（サイト内の path と見出し）。 */
  decisionHref: string;
  /**
   * 判定が本番で効き始めた時刻（ISO8601 UTC）。「判定の後に測り直した」はこの時刻以後の最新 L0 で数える。
   * 受付の日付だけで数えると、同じ日の判定前の測定まで「測り直し」に入るため。
   */
  effectiveFrom: string;
};

export const SELLER_DISPUTES: readonly SellerDispute[] = [
  {
    id: "fmf-2026-12-06-price",
    receivedOn: "2026-12-06",
    repliedOn: "2026-12-06",
    hostSuffix: "fmf-x402.workers.dev",
    payTo: "0xB2070a4A874E7141E551890a3642bF7B24a1a148",
    failReason: "price_mismatch",
    atReceipt: { listings: 208, failing: 127 },
    decision:
      "A 402 that asks less than the listing, in the same asset on the same network, counts as a match, and vet402 pays the amount in the 402. This applies from 2026-12-06. A 402 that asks more than the listing is still recorded as price_mismatch.",
    decisionHref: "/observatory/methodology#price-at-or-below",
    // ab9497e4（price-at-or-below.ts）を載せた 5c79d4e5 の本番反映。main の indexnow（反映の後に走る）が 06:45:59Z に始まった。
    effectiveFrom: "2026-12-06T06:46:00Z",
  },
];

/** host が接尾辞に当たるか（host そのもの、または「.接尾辞」で終わる）。大文字小文字と末尾の点は問わない。 */
export function hostMatchesSuffix(host: string, suffix: string): boolean {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  const s = suffix.trim().toLowerCase().replace(/^\./, "").replace(/\.$/, "");
  if (!h || !s) return false;
  return h === s || h.endsWith(`.${s}`);
}

/** その host に当たる申し立て（受付の新しい順）。当たらなければ空。 */
export function disputesForHost(host: string, list: readonly SellerDispute[] = SELLER_DISPUTES): SellerDispute[] {
  return list
    .filter((d) => hostMatchesSuffix(host, d.hostSuffix))
    .sort((a, b) => b.receivedOn.localeCompare(a.receivedOn) || a.id.localeCompare(b.id));
}

// ---- 頁の表題と説明（OG 画像・sitemap からも読む。数字はここに書かない） ----

export const DISPUTES_PATH = "/x402/seller-disputes";
export const DISPUTES_JSON_PATH = "/x402/seller-disputes.json";

export const DISPUTES_PAGE_TITLE = "x402 seller disputes and vet402 decisions";

export const DISPUTES_PAGE_DESCRIPTION =
  "Each time an x402 seller disputed a vet402 measurement: the date, the hosts, the reason code, vet402's decision, and what the next checks of those listings found after the decision took effect.";

export const DISPUTES_MEASUREMENT_TECHNIQUE =
  "For each dispute, vet402 takes the active listings whose host is the disputed host or ends in it, and reads the latest L0 check of each (an unpaid request under vet402's own User-Agent). It counts the listings that fail on the disputed reason code, the listings that pass, and the listings checked again after the decision took effect.";
