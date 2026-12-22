// ============================================================
// 経路 3（EVM）: 既知の payTo への USDC Transfer をチェーンから読む（§7.1 / §7.2）。
//
// 全 USDC 転送を舐めない。カタログが宣言した受取先（x402_endpoints.pay_to）を
// `to` にした Transfer ログだけを、チェックポイントから続きで読む。1 回の走査は
// 上限ブロック数と締切で止め、未読は次回に持ち越す（cron 1 回で終わらなくてよい）。
//
// チェーンは表で足す。Polygon（eip155:137）は POLYGON_RPC_URL が入れば有効。
// Arc（eip155:5042・2026-09-17）は ARC_RPC_URL が入れば有効。scoring の CHAINS 登録簿には
// 載せない（chain/arc.ts 参照）ので、クライアントは行の makeClient で組む。
// Celo（eip155:42220・2026-10-10）は CELO_RPC_URL が入れば有効（Arc と同じ作り・chain/celo.ts）。
// Arbitrum One（eip155:42161・2026-10-22）は ARBITRUM_RPC_URL が入れば有効（Celo と同じ作り・chain/arbitrum.ts）。
// Avalanche C-Chain（eip155:43114・2026-10-26）は AVALANCHE_RPC_URL が入れば有効（Arbitrum と同じ作り・chain/avalanche.ts）。
// BNB Chain（eip155:56・2026-10-19）は BNB_RPC_URL が入れば有効。トークンは USD1（18 桁）。
// 索引に書く額は 6 桁（10^12 で割る）。割り切れない額は行にしない。公開 RPC へは倒れない。
// ============================================================
import { createPublicClient, http, parseAbiItem, type Address } from "viem";
import { bsc, tempo as tempoChain } from "viem/chains";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { getLogScanClient } from "@/lib/chain/client";
import { ARC_CHAIN_ID, ARC_USDC_ADDRESS, getArcPublicClient } from "@/lib/chain/arc";
import { BNB_CAIP2, BNB_CHAIN_ID, BNB_USD1_ADDRESS } from "@/lib/chain/bnb";
import { ARBITRUM_CAIP2, ARBITRUM_CHAIN_ID, ARBITRUM_USDC_ADDRESS, getArbitrumPublicClient } from "@/lib/chain/arbitrum";
import { AVALANCHE_CAIP2, AVALANCHE_CHAIN_ID, AVALANCHE_USDC_ADDRESS, getAvalanchePublicClient } from "@/lib/chain/avalanche";
import { CELO_CAIP2, CELO_CHAIN_ID, CELO_USDC_ADDRESS, getCeloPublicClient } from "@/lib/chain/celo";
import { bnbLedgerUnits } from "@/lib/observatory/x402-payer";
import { logServerErrorChainSafe, logServerErrorSafe } from "@/lib/util/log-safe";
import { getLogsChunked } from "@/lib/chain/chunked-logs";
import {
  BASE_BLOCK_TIME_SCHEDULE,
  SECONDS_PER_DAY,
  constantClock,
  scheduleClock,
  timestampOfBlock,
  type BlockTimeSegment,
} from "@/lib/chain/block-clock";
import { DeadlineExceededError } from "@/lib/util/deadline";
import { getIndexerCheckpoint, setIndexerCheckpoint } from "@/lib/db/owner-index";
import { payeeId as toPartyId } from "@/lib/ids/canonical";
import { loadWashClassifier, type WashClassifier } from "./context";
import { buildRow, knownPurchaseIds, rowsOf, upsertSettlementsBatch } from "./upsert";
import type { SettlementRow } from "./types";
import { attribute } from "./attribution";
import { classifyWash } from "./wash";
import { purchaseId as toPurchaseId } from "@/lib/ids/canonical";
import { TEMPO_CHAIN_ID, TEMPO_USDC_E, isMppAttributionMemo, tempoRpcUrl } from "@/lib/observatory/mpp-payer";
import { redactedError } from "@/lib/observatory/redact";

export const TRANSFER_EVENT = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
/** TIP-20（Tempo）の memo 付き転送。MPP の client は transferWithMemo を呼ぶ（2026-09-17）。 */
export const TRANSFER_WITH_MEMO_EVENT = parseAbiItem(
  // memo は indexed（topics[3]）。2026-09-18 本番の receipt で実測。非 indexed で宣言すると viem が decode できない。
  "event TransferWithMemo(address indexed from, address indexed to, uint256 amount, bytes32 indexed memo)",
);

type Ep = { id: string; resource_id: string | null; pay_to: string; price_amount: string | null; price_asset: string | null; network: string | null };

const ENDPOINT_PAGE_ROWS = 20_000;
const ENDPOINT_PAGE_ATTEMPTS = 3;
const ENDPOINT_RETRY_DELAY_MS = 5_000;
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

/**
 * チェーンの有効なエンドポイントを id の順に分けて読む。
 * Base は 12 万行・25 MB あり、1 文で読むと HTTP の流れが途中で切れることがある（2026-11-04 実測）。
 * 分けて読んでも切れた回があるので、読むだけのページは試し直す（同じ実測）。
 */
export async function loadChainEndpoints(
  db: { execute: (query: SQL) => Promise<unknown> },
  caip2: string,
  pageRows: number = ENDPOINT_PAGE_ROWS,
  retryDelayMs: number = ENDPOINT_RETRY_DELAY_MS,
  onRetry: () => void = () => {},
): Promise<Ep[]> {
  const rows: Ep[] = [];
  for (let afterId = ZERO_UUID; ; ) {
    const query = sql`
      SELECT id::text AS id, resource_id, lower(pay_to) AS pay_to, price_amount, price_asset, network
      FROM x402_endpoints WHERE pay_to IS NOT NULL AND pay_to LIKE '0x%' AND status = 'active'
        AND (network = ${caip2} OR (${caip2} = 'eip155:8453' AND network = 'base'))
        AND id > ${afterId}::uuid
      ORDER BY id LIMIT ${pageRows}
    `;
    const page = await readEndpointPage(db, query, caip2, retryDelayMs, onRetry);
    rows.push(...page);
    if (page.length < pageRows) return rows;
    afterId = page[page.length - 1].id;
  }
}

async function readEndpointPage(
  db: { execute: (query: SQL) => Promise<unknown> },
  query: SQL,
  caip2: string,
  retryDelayMs: number,
  onRetry: () => void,
): Promise<Ep[]> {
  for (let attempt = 1; ; attempt++) {
    try {
      return rowsOf<Ep>(await db.execute(query));
    } catch (error) {
      if (attempt >= ENDPOINT_PAGE_ATTEMPTS) throw error;
      logServerErrorChainSafe(`settlements.index-evm.endpoint-page-retry:${caip2}`, error);
      onRetry();
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
    }
  }
}

export type EvmIndexChain = {
  caip2: string;
  chainId: number;
  usdc: Address;
  rpcEnv: string;
  /** 初回の遡り幅（ブロック）。blockTimeSchedule と initialLookbackDays を持つチェーン（Base）は時間で数える。 */
  initialLookbackBlocks?: bigint;
  /** 初回の遡り幅（日・チェーンの時間）。blockTimeSchedule と組で使う（2026-11-07・Base）。 */
  initialLookbackDays?: number;
  /** 1 回の走査で読む最大ブロック数。 */
  maxBlocksPerRun: bigint;
  /**
   * 走査を区切る幅（ブロック）。区切りを 1 つ読み切るたびにチェックポイントを保存する。
   * 省略時は maxBlocksPerRun（区切りなし・従来どおり）。
   */
  subWindowBlocks?: bigint;
  /** 確定待ち（reorg 余裕）。 */
  confirmations: bigint;
  /** 1 日のブロック数（いまのブロック時間で）。遅れの判定 evmIndexLag は blockTimeSchedule があればそちらで時間を測る。 */
  blocksPerDay: bigint;
  /** ブロック時間の履歴（Base）。あれば遅れを「チェーンの時間」で測る（2026-11-07）。 */
  blockTimeSchedule?: readonly BlockTimeSegment[];
  /** TransferWithMemo も読む（TIP-20・Tempo）。memo が MPP の tag を持つ転送は raw.mppAttributed=true。 */
  memoTransfers?: boolean;
  /** 既定は getLogScanClient(chainId)。CHAINS 登録簿に無いチェーン（Arc・Tempo）はここで組む。 */
  makeClient?: () => ReturnType<typeof getLogScanClient>;
};

export const EVM_INDEX_CHAINS: EvmIndexChain[] = [
  {
    caip2: "eip155:8453",
    chainId: 8453,
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    rpcEnv: "BASE_RPC_URL",
    // 2026-11-07: Base は 2026-11-05T18:00Z（ブロック 53,556,127）から 0.2 秒ブロック（1 日 432,000）。
    // 以前の 40,000 ブロック（2 秒で ≈ 22 時間）は 0.2 秒では ≈ 2.2 時間で、2 時間おきの launchd とほぼ
    // 同じ速さしか進めず、Mac が止まった間の遅れ（11/07 01:25Z に 183,167 ブロック ≈ 10 時間）を
    // 取り戻せなかった。1 回の上限を時間の意味で元に戻す（400,000 ≈ 22 時間）。実際に 1 回で読む量は
    // 時間の予算と、下の区切りごとのチェックポイントで決まる。
    // 初回の遡りは 7 日（チェーンの時間）。変化点をまたいでも 7 日（initialLookbackBlocksAt）。
    initialLookbackDays: 7,
    maxBlocksPerRun: 400_000n,
    // 2026-10-02: Base は受取先 1,864 件（500 件ずつ 4 スライス）× 40,000 ブロックを全部読み切らないと
    // チェックポイントが進まない作りで、10/1 23:06 JST の混んだ区間から毎回予算切れ（deadline_exceeded）→
    // 何も保存されず同じ区間をやり直していた。4,000 ブロック（≈ 2.2 時間）ずつ読み切って保存する。
    // 2026-11-07: 0.2 秒ブロックでは 4,000 ブロックは 13 分で、400,000 ブロックを読むと区切りが 100 個・
    // getLogs の往復が 10 倍になる。20,000 ブロック（≈ 67 分・ログの量は 10/02 の区切りの約半分）にする。
    subWindowBlocks: 20_000n,
    confirmations: 32n,
    blocksPerDay: 432_000n,
    blockTimeSchedule: BASE_BLOCK_TIME_SCHEDULE,
  },
  {
    caip2: "eip155:137",
    chainId: 137,
    usdc: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
    rpcEnv: "POLYGON_RPC_URL",
    initialLookbackBlocks: 40_000n * 7n,
    maxBlocksPerRun: 40_000n,
    confirmations: 64n,
    blocksPerDay: 40_000n,
  },
  // Arc（Circle のステーブルコイン L1・メインネット公開 2026-09-16）。2026-09-17 Arc レーン。
  //  - ブロックは約 1 秒（オーナー実測 2026-09-17）→ 2026-11-08 の実測で約 0.51 秒。数字は下の行のとおり 1 日 170,000 ブロックで数える。
  //    チェーンが若いので初回は safeTip − lookback が 0 を割り、実際には genesis 付近から読む。
  //  - 1 回の走査は 172,800 ブロック（= 2 日ぶん）。cron は 1 日 1 回（vercel.json 13:00 UTC）
  //    なので、Base と同じ 40,000 では 1 日 86,400 ブロックに永遠に追いつかない（レビュー
  //    2026-09-17 指摘）。2 日ぶん読めば、遅れた日も翌日に回収できる。往復数: 既定の
  //    GET_LOGS_CHUNK_BLOCKS 2,000 で 87 チャンク／payee 500 件のスライス 1 つ、
  //    GET_LOGS_CHUNK_CONCURRENCY 4 で約 22 ラウンド。1 ラウンド 0.2〜0.5 秒なら 5〜11 秒。
  //    （当時の Base は 2 秒/ブロックで 40,000 = ≈ 22 時間・20 チャンク。2026-11-05 から 0.2 秒。）
  //  - 遅れが 1 日ぶん（blocksPerDay）を超えたら summary.lagBlocks と partial で鳴らす
  //    （evmIndexLag・全チェーン共通）。
  //  - 確定待ち 64 ブロック（≈ 64 秒）。Arc の合意は BFT 系で確定的と Circle は説明するが、
  //    我々はそれを実測していない。Polygon と同じ余裕を取っても遅れは 1 分で、reorg を
  //    「確認済み」と刻む事故に比べれば安い。
  //  - ARC_RPC_URL が無ければ skipped（`ARC_RPC_URL_unset`）——公開 RPC へ無言で倒れない。
  {
    caip2: "eip155:5042",
    chainId: ARC_CHAIN_ID,
    usdc: ARC_USDC_ADDRESS,
    rpcEnv: "ARC_RPC_URL",
    // 2026-11-08: 実測 506.9〜508.1 ms/ブロック（公開 RPC の直近 10 万／100 万ブロックの時刻差・1 日 約 170,000）。
    // 上の「約 1 秒」（2026-09-17）のままだと 2 日ぶんの走査が 1 日にしか届かず、遅れの判定も 2 倍甘い。
    // 日数は据え置き、ブロック数を実測に合わせる（BNB・Tempo と同じ扱い）。
    // 1 回 340,000 ブロックを区切り無しで読むと、途中で予算が切れた回はチェックポイントが進まない。
    // 20,000 ブロック（≈ 2.8 時間）ずつ読み切って保存する（Base の subWindow と同じ理由）。
    initialLookbackBlocks: 170_000n * 7n,
    maxBlocksPerRun: 170_000n * 2n,
    subWindowBlocks: 20_000n,
    confirmations: 64n,
    blocksPerDay: 170_000n,
    makeClient: () => getArcPublicClient("batch"),
  },
  // Celo mainnet（2026-10-10 Celo レーン）。理由は Arc と同じ（Celo は実測で 1 秒）:
  //  - ブロックは 1 秒（2026-10-10 実測: forno の直近 86,400 ブロックの時刻差がちょうど 86,400 秒）。
  //  - 1 回の走査は 2 日ぶん（172,800 ブロック）。日次 cron が 1 日 86,400 ブロックに追いつき、遅れた日も翌日に回収できる。
  //    eth_getLogs は既定の 2,000 ブロックずつ（forno は 2,000 ブロックの問い合わせに答え、2 日ぶんを 1 回で問うと断る——実測）。
  //  - 確定待ち 64 ブロック（≈ 64 秒）。Celo の確定の仕様は実測していないので、1 秒ブロックに対して Arc / Tempo と同じ余裕を取る。
  //  - CELO_RPC_URL が無ければ skipped（`CELO_RPC_URL_unset`）——公開 RPC へ無言で倒れない（Arc と同じ）。
  //  - 受取先は Celo を主ネットワークにする出品の pay_to だけ（下の SELECT・他のチェーンの行と同じ規則）。
  //    2026-10-11: つまり Base が先頭の出品の Celo の accept（我々が実際に Celo で買う相手）の受取先は、この索引に入らない。
  //    その購入が遅れて決済されたときの回収は、索引ではなく recover-late.ts の Celo のチェーン直読み（nonce で決める）が持つ。
  {
    caip2: CELO_CAIP2,
    chainId: CELO_CHAIN_ID,
    usdc: CELO_USDC_ADDRESS,
    rpcEnv: "CELO_RPC_URL",
    initialLookbackBlocks: 86_400n * 7n,
    maxBlocksPerRun: 86_400n * 2n,
    confirmations: 64n,
    blocksPerDay: 86_400n,
    makeClient: () => getCeloPublicClient("batch"),
  },
  // Arbitrum One（2026-10-22 Arbitrum レーン）。数字は 2026-10-22T11:16:31Z に https://arb1.arbitrum.io/rpc で測った値:
  //  - ブロックは 278.25 ms（直近 345,600 ブロックの時刻差 96,162 秒）。1 日 ≈ 310,500 ブロック。
  //  - eth_getLogs: ネイティブ USDC の Transfer を 2,000 ブロックで問うと 7,313 件で答える。5,000 ブロックは
  //    "Missing or invalid parameters"（10,000 件のログ上限）で断る。走査の区切りは 2,000 ブロック
  //    （GET_LOGS_CHUNK_BLOCKS の既定と同じ）。区切りごとにチェックポイントを保存する——1 日 310,500 ブロックを
  //    2,000 ずつ読むので、途中で予算切れても同じ区間をやり直さない（Base の subWindow と同じ理由）。
  //  - 1 回の走査は 2 日ぶん（621,000 ブロック）。日次 cron が 1 日 310,500 ブロックに追いつき、遅れた日も翌日に回収できる。
  //  - 初回の遡りは 3 日（931,500 ブロック）。Celo の 7 日だと 2.17M ブロックになり、公開 RPC の 2,000 ブロック窓では
  //    初回だけで数千チャンクになる。3 日なら日次の 2 日走査で追いつける。Tempo と同じ理由。
  //  - 確定待ち 256 ブロック（≈ 71 秒 at 278 ms）。Celo / Arc の 64 ブロック ≈ 64 秒に壁時計を合わせる。
  //    ブロック数で 64 だと 18 秒しかなく、reorg 余裕として浅い。
  //  - ARBITRUM_RPC_URL が無ければ skipped（`ARBITRUM_RPC_URL_unset`）——公開 RPC へ無言で倒れない（Celo と同じ）。
  //  - 受取先は Arbitrum を主ネットワークにする出品の pay_to だけ（下の SELECT・他のチェーンの行と同じ規則）。
  //    Base が先頭の出品の Arbitrum の accept（我々が実際に Arbitrum で買う相手）の受取先は、この索引に入らない。
  //    その購入が遅れて決済されたときの回収は recover-late.ts の Arbitrum のチェーン直読み（nonce で決める）が持つ。
  {
    caip2: ARBITRUM_CAIP2,
    chainId: ARBITRUM_CHAIN_ID,
    usdc: ARBITRUM_USDC_ADDRESS,
    rpcEnv: "ARBITRUM_RPC_URL",
    initialLookbackBlocks: 310_500n * 3n,
    maxBlocksPerRun: 310_500n * 2n,
    // 受取先で絞った問い合わせ。2026-10-22 実測: 公開 RPC は宛先で絞った 10,000 ブロックの getLogs に答える
    // （2,000 は絞らない問い合わせの 10,000 件上限で測った値で、ここには効かない）。
    // 2026-10-22 審査: getLogsChunked は区切りの幅を渡されないと既定の 2,000 で刻むので、問い合わせは 1 日 ≈ 155 回のまま。
    // この値が効くのは並列で読む区間の幅。刻みを 10,000 にするなら getLogsChunked に幅を渡す。
    subWindowBlocks: 10_000n,
    confirmations: 256n,
    blocksPerDay: 310_500n,
    makeClient: () => getArbitrumPublicClient("batch"),
  },
  // Avalanche C-Chain（2026-10-26 Avalanche レーン）。数字は 2026-10-26T10:42:23.389Z に
  // https://api.avax.network/ext/bc/C/rpc で測った値（再導出しない）:
  //  - eth_chainId 0xa86a = 43114。ヘッド 98596954 の時刻 2026-10-26T10:42:25.000Z。
  //    172,800 ブロック前との時刻差 167,543 秒 → 969.578 ms/ブロック。
  //    1 日 = round(86400 * 172800 / 167543) = 89,111 ブロック。
  //  - eth_getLogs は 2026-10-26T10:43:41.960Z（ヘッド 98597030）に測った。包含 100 ブロックは答え、
  //    101 ブロックは -32602「block range too large: ... maximum of 100 blocks」で断る。
  //    宛先で絞っても上限は上がらない。getLogsChunked は区切り幅を渡されないと既定 2,000 で刻むので、
  //    この subWindow 自体を 100 ブロック（包含）にし、1 回の問い合わせが上限を超えないようにする。
  //  - 1 回の走査は 2 日ぶん（178,222 ブロック）。区切りごとにチェックポイントを保存する。
  //    100 ブロック窓は 1 日で約 891 回になるので、予算が尽きれば partial のまま次回へ続く（Base の subWindow と同じ理由）。
  //  - 初回の遡りは 3 日（267,333 ブロック）。Arbitrum と同じ理由: 7 日だと公開 RPC の 100 ブロック窓では初回だけで数千チャンクになる。
  //  - 確定待ち 64 ブロック（≈ 62 秒 at 969.578 ms）。Celo / Arc の 64 秒に壁時計を合わせる。
  //    Arbitrum の 256 は 278 ms ブロックで同じ壁時計にするための数で、ここには写さない。
  //  - AVALANCHE_RPC_URL が無ければ skipped（`AVALANCHE_RPC_URL_unset`）。公開 RPC へ無言で倒れない。
  //  - 受取先は Avalanche を主ネットワークにする出品の pay_to だけ。2026-10-26 の実測ではその行は 0 件。
  //    Base が先頭の出品の Avalanche の accept の受取先は、この索引に入らない。
  //    遅れて決済された購入は recover-late.ts の Avalanche のチェーン直読み（nonce で決める）が持つ。
  {
    caip2: AVALANCHE_CAIP2,
    chainId: AVALANCHE_CHAIN_ID,
    usdc: AVALANCHE_USDC_ADDRESS,
    rpcEnv: "AVALANCHE_RPC_URL",
    initialLookbackBlocks: 89_111n * 3n,
    maxBlocksPerRun: 89_111n * 2n,
    subWindowBlocks: 100n,
    confirmations: 64n,
    blocksPerDay: 89_111n,
    makeClient: () => getAvalanchePublicClient("batch"),
  },
  // BNB Chain mainnet（2026-10-19・BNB レーン）。走査の数字は Celo と同じ値を置く。
  // ブロック間隔は 2026-10-19 に測っていない（再導出しない）。1 秒ブロックとしての 86,400/日は、
  // viem の bsc.blockTime（750ms）より遅めの見積もりで、1 回の走査（2 日ぶん）は日次の増加より広い。
  //  - BNB_RPC_URL が無ければ skipped（`BNB_RPC_URL_unset`）。makeClient も公開 RPC を使わない。
  //  - 読むトークンは USD1 だけ。額は evmIndexLedgerAmount（18 桁 → 6 桁）。10^12 で割り切れない額は行にしない。
  //  - 受取先は eip155:56 を主ネットワークにする出品の pay_to だけ（下の SELECT・Celo と同じ規則）。
  //    Base が先頭の出品の USD1 の受取先は入らない。遅れて決済された購入は recover-late.ts が読む。
  {
    caip2: BNB_CAIP2,
    chainId: BNB_CHAIN_ID,
    usdc: BNB_USD1_ADDRESS,
    rpcEnv: "BNB_RPC_URL",
    // 2026-11-08: 実測 450.1 ms/ブロック（BNB Chain の公開 RPC で直近 100,000 ブロックの時刻差・1 日 191,957）。
    // 1 秒の見積もりのままだと 2 日ぶんの走査が 1 日に届かず、遅れの判定も 2.2 倍甘い。日数は据え置き、ブロック数を実測に合わせる。
    initialLookbackBlocks: 192_000n * 7n,
    maxBlocksPerRun: 192_000n * 2n,
    // 2026-12-21: 08:24〜08:45 UTC の回は 140273010〜140608480 を区切り無しで読む途中で 20 分の予算が切れ、
    // チェックポイントが 140273009 のまま進まなかった。Arc と同じく 20,000 ブロック（≈ 2.5 時間・1,000 ブロック／2 秒の読みで ≈ 40 秒）ずつ読み切って保存する。
    subWindowBlocks: 20_000n,
    confirmations: 64n,
    blocksPerDay: 192_000n,
    makeClient: () => {
      const rpc = process.env.BNB_RPC_URL?.trim();
      if (!rpc) throw new Error("BNB_RPC_URL_unset");
      return createPublicClient({
        chain: bsc as unknown as typeof tempoChain,
        transport: http(rpc, { timeout: 20_000, retryCount: 3 }),
      }) as unknown as ReturnType<typeof getLogScanClient>;
    },
  },
  // Tempo（MPP・2026-09-17 Tempo レーン）。~1 秒/ブロック = 86,400/日（blocksPerDay）。
  //   initialLookbackBlocks 259,200 = 3 日（Base の 7 日は 302,400 ブロックで、同じ桁に収める）。
  //   maxBlocksPerRun 172,800 = 2 日ぶん（Arc と同じ理由: 日次 cron が 1 日 86,400 に追いつき、
  //     遅れた日も翌日に回収できる）。2,000 ブロック/chunk × 87 chunk・Base 実測 0.14 秒/chunk →
  //     受取先 500 件までなら ~12 秒。
  //   confirmations 64 ≈ 1 分。Tempo の確定の仕様は未確認なので、1 秒ブロックに対して深めに取る。
  //   TEMPO_RPC_URL が無ければ skipped（`TEMPO_RPC_URL_unset`）——公開 RPC へ無言で倒れない（Arc と同じ）。
  //   TransferWithMemo も読む（MPP の client は transferWithMemo を呼ぶ）。
  // 受取先は L0 が MPP の challenge から学んだ pay_to（directory には載らない）。
  {
    caip2: `eip155:${TEMPO_CHAIN_ID}`,
    chainId: TEMPO_CHAIN_ID,
    usdc: TEMPO_USDC_E as Address,
    rpcEnv: "TEMPO_RPC_URL",
    // 2026-11-08: 実測 538.2 ms/ブロック（rpc.tempo.xyz の直近 100,000 ブロックの時刻差・1 日 160,544）。
    // 上の「~1 秒」の見積もりから日数は据え置き、ブロック数を実測に合わせる。
    initialLookbackBlocks: 160_500n * 3n,
    maxBlocksPerRun: 160_500n * 2n,
    confirmations: 64n,
    blocksPerDay: 160_500n,
    memoTransfers: true,
    makeClient: () => {
      const rpc = tempoRpcUrl();
      if (!rpc) throw new Error("TEMPO_RPC_URL_unset");
      return createPublicClient({ chain: tempoChain, transport: http(rpc, { timeout: 20_000, retryCount: 3 }) }) as unknown as ReturnType<typeof getLogScanClient>;
    },
  },
];

export type EvmIndexSummary = {
  chain: string;
  skipped?: string;
  fromBlock?: string;
  toBlock?: string;
  payees: number;
  logs: number;
  inserted: number;
  updated: number;
  partial?: boolean;
  checkpoint?: string;
  skippedKnown?: number;
  /** エンドポイントのページ読みを試し直した回数。回復した回も launchd の要約 JSON で見えるように載せる。 */
  endpointReadRetries?: number;
  /** 額を decode できず行にしなかった transfer log の数（event 宣言と実物のずれの fail-loud）。 */
  undecodable?: number;
  /** BNB の USD1 で、18 桁を 6 桁に割り切れず行にしなかった transfer log の数。 */
  unbuildable?: number;
  /** 走査後もチェックポイントが安全な先端から 1 日ぶん以上遅れているとき、その差（ブロック）。 */
  lagBlocks?: string;
};

/**
 * 走査後の遅れ（2026-09-17 レビュー）。safeTip − checkpoint が 1 日ぶんを超えたら
 * その差を返す（summary.lagBlocks に載せ、partial として鳴らす）。超えなければ null。
 * 純関数。cron の日次 1 回で追いつけていないチェーンを、静かに遅れさせない。
 * 2026-11-07: 「1 日」はチェーンの時間。blockTimeSchedule のあるチェーン（Base）は
 * その履歴で、無いチェーンは blocksPerDay で秒に直す（無いチェーンの判定は以前と同じ）。
 */
export function evmIndexLag(
  chain: Pick<EvmIndexChain, "blocksPerDay" | "blockTimeSchedule">,
  safeTip: bigint,
  checkpoint: bigint,
): bigint | null {
  const lag = safeTip - checkpoint;
  if (lag <= 0n) return null;
  const clock = chain.blockTimeSchedule
    ? scheduleClock(chain.blockTimeSchedule)
    : constantClock(Number(chain.blocksPerDay));
  return clock.secondsBetween(checkpoint, safeTip) > SECONDS_PER_DAY ? lag : null;
}

/**
 * チェーンごとの実行予算（2026-09-17 レビュー）。割る数は**実行可能な**チェーン数
 * （isEvmChainIndexable・最低 1）。以前は表の行数で割っていたので、Arc の行が増えただけで
 * ARC_RPC_URL 未設定でも Base の予算が 60 秒 → 40 秒に減った。skip される行に予算を配らない。
 */
export function perChainBudgetMs(budgetMs: number, chains: readonly EvmIndexChain[] = EVM_INDEX_CHAINS): number {
  const indexable = chains.filter(isEvmChainIndexable).length;
  return Math.max(20_000, Math.floor(budgetMs / Math.max(1, indexable)));
}

/**
 * 初回（チェックポイント無し）の遡り幅（ブロック）。Base はブロック時間の履歴で「safeTip から 7 日」を数える
 * （2026-11-07: 2 秒 → 0.2 秒の変化点をまたぐと、どの固定値も 7 日にならない）。ほかは表の固定値。
 */
export function initialLookbackBlocksAt(
  chain: Pick<EvmIndexChain, "initialLookbackBlocks" | "initialLookbackDays" | "blockTimeSchedule">,
  safeTip: bigint,
): bigint {
  if (chain.blockTimeSchedule && chain.initialLookbackDays !== undefined) {
    return scheduleClock(chain.blockTimeSchedule).blocksIn(chain.initialLookbackDays * SECONDS_PER_DAY, safeTip);
  }
  return chain.initialLookbackBlocks ?? 0n;
}

/**
 * 窓の中のブロックの時刻。Base（blockTimeSchedule あり）は履歴から正確に出す——変化点をまたぐ窓を
 * 両端の線形補間で埋めると、0.2 秒側の時刻が最大で数時間ずれる（2026-11-07）。ほかのチェーンは従来どおり、
 * 窓の両端を実測して間を線形に補間する。
 */
export function evmBlockTimeOf(
  chain: Pick<EvmIndexChain, "blockTimeSchedule">,
  fromBlock: bigint,
  t0Ms: number,
  toBlock: bigint,
  t1Ms: number,
): (n: bigint) => Date {
  const schedule = chain.blockTimeSchedule;
  if (schedule) return (n) => new Date(timestampOfBlock(schedule, n) * 1000);
  const span = Number(toBlock - fromBlock) || 1;
  return (n) => new Date(t0Ms + (Number(n - fromBlock) / span) * (t1Ms - t0Ms));
}

export function isEvmChainIndexable(chain: EvmIndexChain): boolean {
  // Base は既定 RPC がある。それ以外は env が要る（未設定は skipped として開示）。
  return chain.chainId === 8453 || Boolean(process.env[chain.rpcEnv]?.trim());
}

/**
 * 索引の行に書く額。BNB の USD1 だけ 18 桁 → 6 桁（{@link bnbLedgerUnits}）。
 * 正でない、または 10^12 で割り切れない額は null（行にしない。丸めない）。
 * 他のチェーンはログの額をそのまま返す（Base・Arc・Celo・Arbitrum・Avalanche の USDC は既に 6 桁）。
 */
export function evmIndexLedgerAmount(chainId: number, value: bigint): bigint | null {
  if (chainId !== BNB_CHAIN_ID) return value;
  return bnbLedgerUnits(value);
}

export async function indexEvmChain(
  chain: EvmIndexChain,
  options: {
    budgetMs?: number;
    classifier?: WashClassifier;
    now?: () => number;
    /** Test seam: chain client（getBlockNumber / getBlock / getLogs）。 */
    client?: ReturnType<typeof getLogScanClient>;
    /** Test seam: getLogsChunked の差し替え。 */
    getLogs?: typeof getLogsChunked;
  } = {},
): Promise<EvmIndexSummary> {
  const db = getDb();
  if (!db) throw new Error("indexEvmChain: DATABASE_URL is not configured");
  const summary: EvmIndexSummary = { chain: chain.caip2, payees: 0, logs: 0, inserted: 0, updated: 0 };
  if (!isEvmChainIndexable(chain)) return { ...summary, skipped: `${chain.rpcEnv}_unset` };
  const { budgetMs = 120_000, now = Date.now } = options;

  const payees = rowsOf<{ pay_to: string }>(
    await db.execute(sql`
      SELECT DISTINCT lower(pay_to) AS pay_to FROM x402_endpoints
      WHERE pay_to IS NOT NULL AND pay_to LIKE '0x%' AND length(pay_to) = 42
        AND (network = ${chain.caip2} OR (${chain.caip2} = 'eip155:8453' AND network = 'base'))
    `),
  ).map((r) => r.pay_to as Address);
  summary.payees = payees.length;
  if (payees.length === 0) return { ...summary, skipped: "no_known_payees" };

  const client = options.client ?? (chain.makeClient ? chain.makeClient() : getLogScanClient(chain.chainId));
  const latest = await client.getBlockNumber();
  const safeTip = latest > chain.confirmations ? latest - chain.confirmations : 0n;
  const scope = `settlements:${chain.caip2}`;
  const checkpoint = await getIndexerCheckpoint(scope);
  const lookback = initialLookbackBlocksAt(chain, safeTip);
  const fromBlock = checkpoint !== null ? checkpoint + 1n : safeTip > lookback ? safeTip - lookback : 0n;
  if (fromBlock > safeTip) return { ...summary, skipped: "caught_up", fromBlock: String(fromBlock), toBlock: String(safeTip) };
  const toBlock = fromBlock + chain.maxBlocksPerRun - 1n < safeTip ? fromBlock + chain.maxBlocksPerRun - 1n : safeTip;
  summary.fromBlock = String(fromBlock);
  summary.toBlock = String(toBlock);

  const classifier = options.classifier ?? (await loadWashClassifier());

  // --- 事前ロード（1 件ごとの Neon 往復を無くす。2026-09-02 実測: 往復 4〜5 回で 2 秒/件） ---
  // payee → endpoints（payTo・宣言 amount/asset・resource_id）。
  let endpointReadRetries = 0;
  const epRows = await loadChainEndpoints(db, chain.caip2, ENDPOINT_PAGE_ROWS, ENDPOINT_RETRY_DELAY_MS, () => {
    endpointReadRetries += 1;
  });
  if (endpointReadRetries > 0) summary.endpointReadRetries = endpointReadRetries;
  // 読み取りは Base で 40 秒を超える。予算は getLogs の分だけを数える。
  const startedAt = now();
  const epsByPayee = new Map<string, Ep[]>();
  for (const e of epRows) {
    const list = epsByPayee.get(e.pay_to) ?? [];
    list.push(e);
    epsByPayee.set(e.pay_to, list);
  }
  // BNB のカタログ値段は 18 桁。索引の額は 6 桁なので、帰属の比較も同じ換算を通す。
  // 他のチェーンは宣言額の文字列をそのまま使う（Base・Arc・Celo は 1 バイトも変えない）。
  const declaredMatchAmount = (price: string | null): string | null => {
    if (price === null || chain.chainId !== BNB_CHAIN_ID) return price;
    try {
      const booked = evmIndexLedgerAmount(BNB_CHAIN_ID, BigInt(price));
      return booked === null ? null : booked.toString();
    } catch {
      return null;
    }
  };
  const resolveLocal = (payee: string, amount: string, blockTime: Date) => {
    const eps = epsByPayee.get(payee) ?? [];
    if (eps.length === 0) return { attribution: "unmatched" as const, resourceId: null, endpointId: null };
    if (eps.length === 1) {
      const e = eps[0];
      const a = attribute(
        { payee, amount, asset: chain.usdc, chain: chain.caip2, blockTime },
        { payTo: e.pay_to, amount: declaredMatchAmount(e.price_amount), asset: e.price_asset, network: e.network, observedAt: blockTime },
      );
      return { attribution: a === "unmatched" ? ("probable" as const) : a, resourceId: e.resource_id, endpointId: e.id };
    }
    // 複数 resource が同じ payTo: amount が宣言と一致するものがあれば confirmed でそれに帰属
    const exact = eps.find((e) => declaredMatchAmount(e.price_amount) === amount);
    if (exact) return { attribution: "confirmed" as const, resourceId: exact.resource_id, endpointId: exact.id };
    return { attribution: "probable" as const, resourceId: null, endpointId: null };
  };

  // ブロック時刻は窓の両端を実測し、間を補間する（帰属窓は 15 分・十分）。Base はブロック時間の履歴で決める
  // （evmBlockTimeOf・2026-11-07）。両端の実測は残す——読み先が答えることの確認を兼ねる。
  const [b0, b1] = await Promise.all([client.getBlock({ blockNumber: fromBlock }), client.getBlock({ blockNumber: toBlock })]);
  const blockTimeOf = evmBlockTimeOf(chain, fromBlock, Number(b0.timestamp) * 1000, toBlock, Number(b1.timestamp) * 1000);

  let cutOff = false;
  const pending: SettlementRow[] = [];
  const flush = async () => {
    if (pending.length === 0) return;
    const r = await upsertSettlementsBatch(pending.splice(0, pending.length));
    summary.inserted += r.inserted;
    summary.updated += r.updated;
  };

  // 往復（circular）の材料: この走査で読んだ (from,to) 対をメモリに持つ（区切りをまたいで貯める）
  const pairs = new Set<string>();
  const subWindow = chain.subWindowBlocks ?? chain.maxBlocksPerRun;
  const expectedSlices = Math.ceil(payees.length / 500);
  // 区切り（wFrom..wTo）ごとに全スライスを読み切ったらチェックポイントを保存する。予算切れ・getLogs の
  // deadline_exceeded は「この区切りは未完」として止まり、読み切った区切りまでの進捗は残る。
  let nextCheckpoint = fromBlock - 1n;
  for (let wFrom = fromBlock; wFrom <= toBlock; wFrom += subWindow) {
    const wTo = wFrom + subWindow - 1n < toBlock ? wFrom + subWindow - 1n : toBlock;
    const sliceProgress: bigint[] = [];
    // topics[2]（to）は最大 500 件ずつ OR で問う。
    for (let i = 0; i < payees.length; i += 500) {
      if (now() - startedAt > budgetMs) {
        cutOff = true;
        break;
      }
      const slice = payees.slice(i, i + 500);
      const getLogs = options.getLogs ?? getLogsChunked;
      type Raw = { transactionHash: string; blockNumber: bigint; args: { from: Address; to: Address; value?: bigint; amount?: bigint; memo?: string } };
      let logs: unknown[];
      let memoLogs: Raw[];
      try {
        logs = await getLogs(
          client,
          { address: chain.usdc, event: TRANSFER_EVENT, args: { to: slice }, fromBlock: wFrom, toBlock: wTo } as never,
          undefined,
          undefined,
          { deadlineMs: Math.max(5_000, budgetMs - (now() - startedAt)) },
        );
        // TIP-20（Tempo）: transferWithMemo は Transfer と TransferWithMemo の両方を出す（2026-09-17 実測）。
        // 同じ tx の 2 つのログは purchase_id（chain:tx）で 1 行に畳まれる。memo は MPP 帰属の材料。
        memoLogs = chain.memoTransfers
          ? ((await getLogs(
              client,
              { address: chain.usdc, event: TRANSFER_WITH_MEMO_EVENT, args: { to: slice }, fromBlock: wFrom, toBlock: wTo } as never,
              undefined,
              undefined,
              { deadlineMs: Math.max(5_000, budgetMs - (now() - startedAt)) },
            )) as unknown as Raw[])
          : [];
      } catch (error) {
        // 予算切れは失敗ではなく「ここまで」。この区切りは未完として扱い、前の区切りまでを保存する。
        if (!(error instanceof DeadlineExceededError)) throw error;
        cutOff = true;
        break;
      }
      const memoByTx = new Map<string, string>();
      for (const m of memoLogs) if (typeof m.args.memo === "string") memoByTx.set(m.transactionHash.toLowerCase(), m.args.memo);
      summary.logs += logs.length + memoLogs.length;
      // 同じ tx の畳み込みは memoTransfers のチェーン（Tempo）だけ——Transfer と TransferWithMemo が
      // 同じ tx から 2 本出るため。Base / Polygon / Arc の既存挙動（ログ 1 本 = 1 行の upsert）は変えない
      // （2026-09-17 レビュー #10）。
      const seenTx = new Set<string>();
      const merged: { transactionHash: string; blockNumber: bigint; args: { from: Address; to: Address; value: bigint } }[] = [];
      for (const l of [...(logs as unknown as Raw[]), ...memoLogs]) {
        if (chain.memoTransfers) {
          const key = l.transactionHash.toLowerCase();
          if (seenTx.has(key)) continue;
          seenTx.add(key);
        }
        // 額を decode できなかった log は行にしない（fail-loud）。2026-09-18: event の宣言が実物とずれると
        // viem は例外を出さず args から amount を落とすだけで、ここが `?? 0n` のままだと **額 0 の決済行**が
        // 黙って書かれる（memo を非 indexed と決めつけていた 2026-09-17 の宣言がまさにその形だった）。
        const value = l.args.value ?? l.args.amount;
        if (typeof value !== "bigint") {
          summary.undecodable = (summary.undecodable ?? 0) + 1;
          logServerErrorSafe("settlements.index_evm.undecodable_log", new Error(`${chain.caip2} ${l.transactionHash}: transfer log decoded without an amount`));
          continue;
        }
        merged.push({ transactionHash: l.transactionHash, blockNumber: l.blockNumber, args: { from: l.args.from, to: l.args.to, value } });
      }
      const sorted = merged.sort((a, b) =>
        a.blockNumber < b.blockNumber ? -1 : a.blockNumber > b.blockNumber ? 1 : 0,
      );
      let sliceLast: bigint = wFrom - 1n;
      let sliceDone = true;
      const known = await knownPurchaseIds(sorted.map((l) => toPurchaseId(chain.caip2, l.transactionHash)));
      summary.skippedKnown = (summary.skippedKnown ?? 0) + known.size;
      for (const l of sorted) pairs.add(`${l.args.from.toLowerCase()}>${l.args.to.toLowerCase()}`);
      for (const log of sorted) {
        if (now() - startedAt > budgetMs) {
          cutOff = true;
          sliceDone = false;
          break;
        }
        if (known.has(toPurchaseId(chain.caip2, log.transactionHash))) {
          if (log.blockNumber > sliceLast) sliceLast = log.blockNumber;
          continue;
        }
        const blockTime = blockTimeOf(log.blockNumber);
        const payee = log.args.to.toLowerCase();
        const payer = log.args.from.toLowerCase();
        const booked = evmIndexLedgerAmount(chain.chainId, log.args.value);
        if (booked === null) {
          summary.unbuildable = (summary.unbuildable ?? 0) + 1;
          if (log.blockNumber > sliceLast) sliceLast = log.blockNumber;
          continue;
        }
        const amount = booked.toString();
        const resolved = resolveLocal(payee, amount, blockTime);
        const payerId = toPartyId(chain.caip2, payer);
        const payeeId = toPartyId(chain.caip2, payee);
        const reverseInWindow = pairs.has(`${payee}>${payer}`);
        const washFlag = classifyWash(
          { payerId, payeeId, blockTime },
          {
            testWallets: classifier.testWallets,
            measurementPayers: classifier.measurementPayers,
            sameCluster: classifier.sameCluster,
            reverseWithinHours: () => reverseInWindow,
          },
        );
        const memo = memoByTx.get(log.transactionHash.toLowerCase()) ?? null;
        pending.push(
          buildRow(
            {
              chain: chain.caip2,
              txHash: log.transactionHash,
              asset: chain.usdc,
              amount,
              payer,
              payee,
              blockTime,
              source: "chain_index",
              raw: {
                blockNumber: String(log.blockNumber),
                blockTimeSource: "interpolated",
                // MPP の帰属 memo（keccak256("mpp")[0..3] + 0x01）を持つ転送は MPP 由来と記録する。
                // 素の Transfer は unmatched のまま（Resource への帰属は payTo × amount の規則だけ）。
                ...(memo !== null ? { memo, mppAttributed: isMppAttributionMemo(memo) } : {}),
              },
            },
            { attribution: resolved.attribution, washFlag, resourceId: resolved.resourceId, endpointId: resolved.endpointId },
          ),
        );
        if (pending.length >= 200) await flush();
        if (log.blockNumber > sliceLast) sliceLast = log.blockNumber;
      }
      await flush();
      sliceProgress.push(sliceDone ? wTo : sliceLast > wFrom ? sliceLast - 1n : wFrom - 1n);
      if (cutOff) break;
    }
    while (sliceProgress.length < expectedSlices) sliceProgress.push(wFrom - 1n);
    const windowDone = sliceProgress.reduce((m, v) => (v < m ? v : m), wTo);
    if (windowDone > nextCheckpoint) {
      nextCheckpoint = windowDone;
      await setIndexerCheckpoint(scope, nextCheckpoint, latest);
    }
    if (cutOff || windowDone < wTo) break;
  }
  // 初回（checkpoint 無し）で 1 区切りも読めなかった時も始点を固定する（次回 safeTip が進んで始点がずれ、穴が空かないように）。
  await setIndexerCheckpoint(scope, nextCheckpoint, latest);
  summary.partial = cutOff;
  summary.checkpoint = String(nextCheckpoint);
  const lag = evmIndexLag(chain, safeTip, nextCheckpoint);
  if (lag !== null) {
    // 1 日 1 回の cron で追いつけていない。partial に乗せて cron の応答に出し、ログでも鳴らす。
    summary.lagBlocks = String(lag);
    summary.partial = true;
    logServerErrorSafe("settlements.index_evm.lag", new Error(`${chain.caip2} is ${lag} blocks behind the safe tip (> 1 day of chain time)`));
  }
  return summary;
}

/**
 * 1 チェーンの走査が投げたときの `skipped` の文字列（`error:` で始まる——呼び手はこの接頭辞で失敗と数える）。
 * 2026-10-10（点検の所見）: viem の transport の誤りは本文に RPC の URL を含み、URL には鍵が入る形
 * （…/v2/<key>）がある。この文字列は cron の応答（JSON）にそのまま載るので、URL を伏せてから返す。
 * 切らない（2026-09-04: 120 字で切って原因が読めなかった）。全チェーン共通（Base・Polygon・Arc・Tempo・Celo）。
 * 2026-11-02: error.cause も後ろに足す（errorCauseSuffix）。
 */
export function indexErrorSkipped(error: unknown): string {
  const message = scrubErrorText(error instanceof Error ? error.message : String(error));
  return `error:${message}${errorCauseSuffix(error, message)}`;
}

/**
 * scripts/index-settlements.ts が最後に捕まえた誤りの文字列。本文を 500 字で切るので、長い SQL の後ろに原因を
 * 続けて切ると原因が消える。本文と原因を別々に切る。
 */
export function indexFatalErrorText(error: unknown): string {
  const message = scrubErrorText(String(error));
  return `${message.slice(0, 500)}${errorCauseSuffix(error, message).slice(0, 500)}`;
}

/** URL・秘密を伏せ、drizzle の `params:` から後ろを落とす（redact.ts: 値に署名済みの支払いが入りうる）。 */
function scrubErrorText(text: string): string {
  return redactedError(text).message;
}

/** 原因をたどる段数の上限。循環や異常に深い鎖でも文字列を伸ばし続けない。 */
const MAX_ERROR_CAUSE_DEPTH = 5;

/**
 * 2026-11-02: drizzle の "Failed query" は message に文しか入らず、本当の原因は error.cause にある。
 * Neon の根（ENOTFOUND 等）は NeonDbError の sourceError のさらに cause にあるので、数段たどる。
 * 伏せる処理は本文と別に通す（`params:` を落とす正規表現は行末まで食うので、つないでから通すと原因も消える）。
 * viem のように既に出た文は繰り返さない。Error でも文字列でもない原因で止まる（[object Object] を出さない）。
 */
function errorCauseSuffix(error: unknown, scrubbedMessage: string): string {
  let said = scrubbedMessage;
  let suffix = "";
  let current: unknown = error;
  for (let depth = 0; depth < MAX_ERROR_CAUSE_DEPTH && current instanceof Error; depth++) {
    const inner: unknown = current.cause ?? (current as { sourceError?: unknown }).sourceError;
    const text = inner instanceof Error ? inner.message : typeof inner === "string" ? inner : null;
    if (text === null) break;
    const cause = scrubErrorText(text);
    if (cause !== "" && !said.includes(cause)) {
      suffix += ` | cause: ${cause}`;
      said += `\n${cause}`;
    }
    current = inner;
  }
  return suffix;
}

/**
 * この回に索引するチェーン（2026-12-22）。exclude の CAIP-2 を表から外す。並びは表のまま。
 * 外したチェーンには予算を配らない（perChainBudgetMs に渡すのはこの戻り値）。
 */
export function evmChainsForRun(
  exclude: readonly string[] = [],
  chains: readonly EvmIndexChain[] = EVM_INDEX_CHAINS,
): EvmIndexChain[] {
  return chains.filter((chain) => !exclude.includes(chain.caip2));
}

/** 外したチェーンの要約の `skipped`。`error:` で始めない（失敗に数えない）。 */
export const EVM_INDEX_EXCLUDED_SKIP = "excluded_from_this_run";

/**
 * 要約のうち失敗に数えるもの（`skipped` が `error:` で始まる）を `<caip2>: <skipped>` で返す（2026-12-22）。
 * `${rpcEnv}_unset`・`no_known_payees`・`caught_up`・外したチェーンは正常なので数えない。
 * scripts/index-settlements.ts と /api/cron/index-settlements が同じ規則で ok:false にする。
 */
export function evmIndexFailures(summaries: readonly EvmIndexSummary[]): string[] {
  return summaries
    .filter((c) => typeof c.skipped === "string" && c.skipped.startsWith("error:"))
    .map((c) => `${c.chain}: ${c.skipped}`);
}

/**
 * excludeChains（2026-12-22）: Vercel の cron（/api/cron/index-settlements）は BNB（eip155:56）を外す。
 * BNB の Vercel の RPC は古いログを `Archive requests require a personal token` で断り、checkpoint が進まない。
 * BNB は管理リポの launchd（scripts/index-evm-chains.ts・indexEvmChain を直接呼ぶ）が 2 時間ごとに進める。
 * 外したチェーンは `skipped: excluded_from_this_run` で要約に残す（読み手が「回っていない」と分かるように）。
 */
export async function indexEvm(
  options: {
    budgetMs?: number;
    classifier?: WashClassifier;
    excludeChains?: readonly string[];
    /** Test seam: 1 本の走査（既定は indexEvmChain）。各本に渡る予算を確かめるのに使う。 */
    indexChain?: typeof indexEvmChain;
  } = {},
): Promise<EvmIndexSummary[]> {
  const out: EvmIndexSummary[] = [];
  const { excludeChains = [], indexChain = indexEvmChain, ...chainOptions } = options;
  const chains = evmChainsForRun(excludeChains);
  const perChain = perChainBudgetMs(options.budgetMs ?? 120_000, chains);
  for (const chain of EVM_INDEX_CHAINS) {
    if (!chains.includes(chain)) {
      out.push({ chain: chain.caip2, skipped: EVM_INDEX_EXCLUDED_SKIP, payees: 0, logs: 0, inserted: 0, updated: 0 });
      continue;
    }
    try {
      out.push(await indexChain(chain, { ...chainOptions, budgetMs: perChain }));
    } catch (error) {
      // 2026-09-04: 原因文字列を切らない（120 字で切って原因が読めなかった）。呼び手は
      // `skipped` が error: で始まる chain を「失敗」と数えて ok:false にする。
      out.push({ chain: chain.caip2, skipped: indexErrorSkipped(error), payees: 0, logs: 0, inserted: 0, updated: 0 });
    }
  }
  return out;
}
