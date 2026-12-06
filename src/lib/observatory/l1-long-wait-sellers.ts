// ============================================================
// 長い待ちを許す売り手の一覧（2026-12-06・SAFE_PAY C1・リポで公開の正典）。
//
// 毎日の L1 バッチは支払い付きの要求を 20 秒（Celo・XRPL は 45 秒）で打ち切る。応答に 20 秒より長く掛かる売り手は
// 「届かない」と記録される（売り手 2 組が指摘）。ここに載せた掲載だけを、別の経路 /api/cron/l1-long-wait が
// 1 回 L1_LONG_WAIT_MAX_PER_RUN 件まで、支払い付きの待ち L1_LONG_WAIT_PAID_TIMEOUT_MS（60 秒）で買う。
// 毎日のバッチの予算（L1_BATCH_BUDGET_MS）と待ちは変えない。
//
// 載せる条件: 売り手からの申し出（申し立て・測り直しの依頼）で、その掲載が 20 秒より長く掛かると分かった物だけ。
// 出品が待ち時間を宣言する欄は確かめられていないので、目録から自動では載せない（説明文に秒数を書く売り手はいるが、申し出の無い物は載せない）。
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

export const L1_LONG_WAIT_SELLERS: readonly LongWaitSeller[] = [
  // 根拠（2026-12-06 に確認）: 11/11 に vet402 が失敗の記録を時刻つきで売り手（SiteCheck・payTo 0xb849…eafa）へ送り、
  // 11/12 01:06Z の返信で売り手自身が「描画の中継で 13〜25 秒かかる・説明に書いた」と答えた（.company/GROWTH_PDCA.md 11/12 の行）。
  // 掲載の説明も "Takes 13 to 25 s; allow a 45 s timeout."（x402_endpoints.description・本番 DB 読み取り）。
  // 本番 DB の x402_l1_purchases（2026-12-06 読み取り）: 支払い付き 4 回。Arc（11/20・20.2 秒）と Stellar（11/11・22.4 秒）は応答の状態が記録されず、
  // Celo（10/27・45 秒の待ち）は 45.1 秒で届いた。
  // 失敗の記録への売り手の返答なので source は dispute。
  {
    id: "healthtravel-carsdirect-vehicle-2026-11-12",
    resourceUrl: "https://api.healthtravel-api.workers.dev/api/travel/carsdirect-vehicle",
    method: "GET",
    requestedOn: "2026-11-12",
    source: "dispute",
  },
  // 根拠: 同じ 11/12 の返信で売り手が「描画の中継で 30〜90 秒かかる・説明に書いた」と答えた。
  // 掲載の説明も "Takes 30 to 90 s; allow a 120 s timeout."。支払い付き 3 回: Avalanche（11/10・20.8 秒）と Celo（11/02・45.8 秒）で
  // 応答の状態が記録されず、Arc（10/26）は 402 のまま。
  // この経路の待ち（L1_LONG_WAIT_PAID_TIMEOUT_MS = 60 秒）でも、売り手の言う上限 90 秒には届かない。
  {
    id: "companyrecords-trustpilot-reviews-2026-11-12",
    resourceUrl: "https://api.companyrecords-api.workers.dev/api/b2b/trustpilot-reviews",
    method: "GET",
    requestedOn: "2026-11-12",
    source: "dispute",
  },
];
