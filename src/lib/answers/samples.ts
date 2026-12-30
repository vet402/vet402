// ============================================================
// 記事に載せる、日付つきの見本の答え。値はここだけに置き、記事の文は全部ここから組む。
// 入口: SELLER_SAMPLE（/blog/how-to-check-an-x402-api-before-paying と /blog/which-x402-apis-actually-work）、
//       AFTER_PAY_SAMPLE（/blog/x402-paid-but-no-response）、READ_402_SAMPLE（払う前の記事の 402 の読み方と read_402.py の出力）。
// 取り直し: scripts/answers-refresh.ts（手順は docs/handoffs/changes/2026-12-28-answer-pages.md）。checkedAt は実際に実行した時刻だけを書く。
// ============================================================

export const SELLER_SAMPLE = {
  /** この時刻に check を呼び、台本も通した。 */
  checkedAt: "2026-12-29T23:18Z",
  url: "https://api.exa.ai/search",
  method: "POST",
  /** 台本に渡す上限（USD）。 */
  capUsd: "0.01",
  recommendation: "ALLOW",
  /** evidence_age.last_delivered_at の日付。30 日を過ぎると答えは WARN（l1_stale）に変わる。 */
  deliveredOn: "2026-12-28",
  /** 台本が出した行の値。 */
  payTo: "0x6d6E695b09861467c7d462f5AAF31cF3540B9192",
  priceUsd: "0.007",
} as const;

/**
 * Settle Watch の記事（settle-watch.ts）の値。取り直しは scripts/settle-watch-refresh.ts。手で書き換えない。
 * 頁の 1 of 1 と、住所が全部一致した事も台本が確かめる。違えば書かずに止まる。
 */
export const SETTLE_WATCH_SAMPLE = {
  readAt: "2026-12-30T00:16Z",
  /** delivery/sellers.json の全部の行と、30 日の支払いが 1 回の行。 */
  feedRows: 2701,
  oneAttemptRows: 2511,
  /** settlewatch.com の api.exa.ai の頁の /contents の行。 */
  lastDelivered: "2026-12-28",
  /** 売り手が DNS か自分の site で受取先を公開していて、vet402 に 30 日の届いた購入がある host。 */
  matchedHosts: 14,
} as const;

export const AFTER_PAY_SAMPLE = {
  checkedAt: "2026-12-28T17:02Z",
  network: "eip155:8453",
  /** vet402 自身の購入（公開の台帳にある）。 */
  transaction: "0xfda76755eae1d9819e64b8c4e9a31d13dca39c297b965fea43b010257d780b1d",
  do: "find_your_hash",
  moved: "yes",
  amountUsd: "0.01",
} as const;

/** read_402.py を実際に動かした時の出力。answers-refresh.ts は書き換えない。取り直す時は、頁の台本をそのまま動かして全部の欄を替える。 */
export const READ_402_SAMPLE = {
  readAt: "2026-12-29T23:19Z",
  url: "https://api.exa.ai/search",
  method: "POST",
  /** 最初の offer の値。 */
  amount: "7000",
  amountUsd: "0.007",
  payTo: "0x6d6E695b09861467c7d462f5AAF31cF3540B9192",
  output: [
    "Offer 1 (header, scheme 'exact'): 0.007 USDC on Base to 0x6d6E695b09861467c7d462f5AAF31cF3540B9192, name 'USD Coin'",
    "Offer 2: SKIPPED, network 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' is not Base",
    "Offer 3 (header, scheme 'exact'): 0.007 USDC on Base to 0xB98eF29eb2be19Ae646A8FC0248255B90A332dbC, name 'GatewayWalletBatched'",
    "Offer 4: SKIPPED, network 'eip155:480' is not Base",
    "Offer 5: SKIPPED, network 'eip155:5042' is not Base",
    "Offer 6: SKIPPED, network 'eip155:5042' is not Base",
    "Offer 7 (header, scheme 'exact'): 0.007 USDC on Base to 0xB98eF29eb2be19Ae646A8FC0248255B90A332dbC, name 'USD Coin'",
    "0x6d6e695b09861467c7d462f5aaf31cf3540b9192: 182 USDC transfers in over 2.2 hours, 79 at a price above, from 4 senders",
    "0xb98ef29eb2be19ae646a8fc0248255b90a332dbc: 0 USDC transfers in over 2.2 hours, 0 at a price above, from 0 senders",
  ],
} as const;
