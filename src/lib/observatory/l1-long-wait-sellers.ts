// ============================================================
// 長い待ちを許す売り手の一覧（2026-12-06・SAFE_PAY C1・リポで公開の正典）。
//
// 毎日の L1 バッチは支払い付きの要求を 20 秒（Celo・XRPL は 45 秒）で打ち切る。応答に 20 秒より長く掛かる売り手は
// 「届かない」と記録される（売り手 2 組が指摘）。ここに載せた掲載だけを、別の経路 /api/cron/l1-long-wait が
// 1 回 L1_LONG_WAIT_MAX_PER_RUN 件まで、支払い付きの待ち L1_LONG_WAIT_PAID_TIMEOUT_MS（60 秒）で買う。
// 毎日のバッチの予算（L1_BATCH_BUDGET_MS）と待ちは変えない。
//
// 載せる条件: 売り手からの申し出（申し立て・測り直しの依頼）で、その掲載が 20 秒より長く掛かると分かった物だけ。
// 出品が待ち時間を宣言する欄は確かめられていないので、目録から自動では載せない。最初は空。
// 1 行 = 1 掲載。売り手の文面・メールアドレス・人名は書かない。
// このファイルは DB も支払いのコードも import しない。
// ============================================================

export type LongWaitSeller = {
  /** 一意の名前（例: host-yyyy-mm-dd）。 */
  id: string;
  /** x402_endpoints.resource_url と同じ https の完全な URL。 */
  resourceUrl: string;
  /** 掲載の method（大文字）。 */
  method: string;
  /** 申し出を受けた日（JST）。 */
  requestedOn: string;
  /** 申し出の経路。 */
  source: "dispute" | "seller_retest";
};

export const L1_LONG_WAIT_SELLERS: readonly LongWaitSeller[] = [];
