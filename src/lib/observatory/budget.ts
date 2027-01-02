// ============================================================
// vet402 Observatory — L1 purchasing budget guard (design §8).
//
// 2026-08-22: この見出しは「NO CALLER EXISTS. Real purchasing is W3」と
// 書いたまま陳腐化していた。実際には l1-runner が本番で毎日呼んでいる
// （runL1Batch の日次合計と purchaseOne の署名前ゲート）。
//
// この関数は**判定するだけ**で、数えない。当日の支出額は台帳
// （x402_l1_purchases.spent_units の UTC 日次合計）から呼び手が渡す。
// 二重防御の1段目でもある: 実際の予約は reserveSpend の単一SQL文が原子的に
// 取り直すので、ここを通っても最終的な支出は台帳の側で決まる。
//
// Fail-closed, concretely:
//   - OFF unless OBSERVATORY_L1_ENABLED is the exact string "true";
//   - denied on NaN / negative / zero amounts (malformed input is not a
//     reason to spend money);
//   - denied when spend-so-far + request would exceed the daily cap.
// The $25/day cap is the WO figure.
// ============================================================

export const DAILY_BUDGET_USD = 25;

/**
 * Solana の L1 が 1 UTC 日に使える別枠（全チェーン共有の $25 の内側・2026-09-15）。
 * 未購入を先に選ぶ並び順のせいで、Solana の掃引が Base の定期購入の枠を先に食わないようにする。
 * 公開台帳の実測（2026-09-02〜15）: Base の日次支出は平均 $13.95・最大 $22.73。
 * 環境変数 L1_SOLANA_DAILY_CAP_USD で下げられる（0 で Solana を止める）。壊れた値は既定へ倒す。
 */
export const SOLANA_DAILY_CAP_USD_DEFAULT = 2;

/**
 * Arc の別枠（2026-09-17・Arc レーン）。Solana と同じ理由・同じ $2。両方引いても Base には
 * 毎日 $21 が残る（実測最大 $22.73 を割るのは両レーンが同じ日に別枠を使い切った場合だけで、
 * その日は Arc/Solana の掃引が Base の裾野 1〜2 件ぶんを押し出す——許容する）。
 * 環境変数 L1_ARC_DAILY_CAP_USD で下げられる（0 で Arc を止める）。
 */
export const ARC_DAILY_CAP_USD_DEFAULT = 2;

/**
 * Tempo の別枠（2026-09-17・Tempo レーン・MPP）。Solana / Arc と同じ理由・同じ $2。
 * 環境変数 L1_TEMPO_DAILY_CAP_USD で下げられる（0 で Tempo を止める）。
 */
export const TEMPO_DAILY_CAP_USD_DEFAULT = 2;

/**
 * XRPL の別枠（2026-09-17・XRPL レーン）。同じ理由・同じ $2。RLUSD は 1 単位 = $1 なので台帳の units
 * （6 桁）は USDC と同じ目盛り。環境変数 L1_XRPL_DAILY_CAP_USD で下げられる（0 で XRPL を止める）。
 */
export const XRPL_DAILY_CAP_USD_DEFAULT = 2;

/**
 * Celo の別枠（2026-10-10・Celo レーン）。Solana / Arc / Tempo / XRPL と同じ理由・同じ $2（全チェーン共有の
 * $25 の内側）。環境変数 L1_CELO_DAILY_CAP_USD で変えられる（0 で Celo を止める）。レーンそのものは
 * OBSERVATORY_CELO_L1_ENABLED が正確に "true" のときだけ動く——別枠は「動いているレーンが 1 日に
 * 使える上限」であって、レーンを開けるスイッチではない。
 */
export const CELO_DAILY_CAP_USD_DEFAULT = 2;

/**
 * Stellar の別枠（2026-10-18・Stellar レーン）。他レーンと同じく共有 $25 の内側だが、既定は $0.5
 * （stellar402-payer.ts の stellarDailyCapUnits と同じ既定・同じ環境変数。片方だけ変えない）。
 * 環境変数 L1_STELLAR_DAILY_CAP_USD で変えられる（0 で Stellar を止める）。レーンそのものは
 * OBSERVATORY_STELLAR_L1_ENABLED が正確に "true" のときだけ動く。別枠はスイッチではない。
 */
export const STELLAR_DAILY_CAP_USD_DEFAULT = 0.5;

/**
 * BNB Chain の別枠（2026-10-19・BNB レーン・段B1）。共有 $25 の内側。既定は $0.5
 * （Stellar と同じ既定。USD1 は 18 桁だが台帳は 6 桁なので、この上限も USDC と同じ目盛り）。
 * 環境変数 L1_BNB_DAILY_CAP_USD で変えられる（0 で BNB を止める）。レーンそのものは
 * OBSERVATORY_BNB_L1_ENABLED が正確に "true" のときだけ動く。別枠はスイッチではない。
 * 段B1はランナーの `lanes` に BNB を足さない。この別枠は、network が eip155:56 の予約が
 * reserveSpend に届いたときに効く。
 */
export const BNB_DAILY_CAP_USD_DEFAULT = 0.5;

/**
 * Arbitrum One の別枠（2026-10-22・Arbitrum レーン）。Solana / Arc / Tempo / XRPL / Celo と同じ理由・同じ $2
 * （全チェーン共有の $25 の内側）。環境変数 L1_ARBITRUM_DAILY_CAP_USD で変えられる（0 で Arbitrum を止める）。
 * レーンそのものは OBSERVATORY_ARBITRUM_L1_ENABLED が正確に "true" のときだけ動く——別枠は「動いているレーンが
 * 1 日に使える上限」であって、レーンを開けるスイッチではない。
 */
export const ARBITRUM_DAILY_CAP_USD_DEFAULT = 2;

/**
 * Circle Gateway on Arc の別枠（2026-10-25）。共有 $25 の内側。既定は $2。
 * 環境変数 L1_ARC_GATEWAY_DAILY_CAP_USD で変えられる（0 で止める）。
 * ネイティブ Arc（eip155:5042 の EIP-3009）と同じ network なので、行の印
 * circleGatewayRail で分ける。cappedChainFor("eip155:5042") は "arc" のまま。
 * この別枠は reserveSpend の capChain で明示する。レーンのスイッチではない
 * （スイッチは OBSERVATORY_ARC_GATEWAY_L1_ENABLED が正確に "true"）。
 */
export const ARC_GATEWAY_DAILY_CAP_USD_DEFAULT = 2;

/**
 * Avalanche C-Chain の別枠（2026-10-26・Avalanche レーン）。Celo / Arbitrum と同じ理由・同じ $2
 * （全チェーン共有の $25 の内側）。環境変数 L1_AVALANCHE_DAILY_CAP_USD で変えられる（0 で Avalanche を止める）。
 * レーンそのものは OBSERVATORY_AVALANCHE_L1_ENABLED が正確に "true" かつ AVALANCHE_RPC_URL があるときだけ動く。
 * 別枠はスイッチではない。
 */
export const AVALANCHE_DAILY_CAP_USD_DEFAULT = 2;

/**
 * Hedera の別枠（2026-11-27・Hedera レーン）。共有 $25 の内側。既定は $0.05 で、環境変数で上げられない
 * （chainDailyCapUnits が既定で頭打ちにする）。HBAR はネットワークの為替で 6 桁へ
 * 切り上げて数える。HBAR の上限（1 回 0.1 HBAR・合計 5 HBAR・2026-11-27 オーナー承認）は hedera402-payer.ts が別に縛る。
 * 環境変数 L1_HEDERA_DAILY_CAP_USD で下げられる（0 で Hedera を止める）。レーンそのものは
 * OBSERVATORY_HEDERA_L1_ENABLED が正確に "true" のときだけ動く。別枠はスイッチではない。
 */
export const HEDERA_DAILY_CAP_USD_DEFAULT = 0.05;

/**
 * 1 人の売り手が 1 UTC 日に受け取れる上限（2026-09-29 監査 5 周目・高・お金）。**受取先（payTo）ごと**と
 * **ホスト（ポート無視・小文字＝census の売り手の単位）ごと**に、別々に数える。全チェーン共有の $25 の内側。
 *
 * 攻撃の形: 同じ payTo で $1 の出品を多数載せ、鍵なしの判定 API を各出品に 5 回叩くと「問い合わせ多」で
 * 最優先の枠に入る。主候補にも予約にも payTo・ホスト単位の上限が無く、1 人の売り手が日次 $25 を毎日取れた。
 * 締めるのは reserveSpend の単一 SQL 文（署名前の原子的な予約と同じ文の中で数える）。候補 SQL は当日もう
 * 届いた相手を外すだけ（402 を取りに行く無駄を省く）。
 *
 * 本番の実測（2026-08-30〜09-29 の支出行）: 受取先×日 5,183 組のうち $2 を超えたのは 4 組（超過ぶん計 $1.85）、
 * ホスト×日 5,563 組のうち 5 組（計 $1.95）。最大は 1 日 $2.70。正直な売り手の定期購入はほぼ当たらない。
 *
 * 環境変数 L1_SELLER_DAILY_CAP_USD で変えられる（0 で誰にも払わない・上限は日次 $25）。壊れた値は既定へ倒す。
 */
export const SELLER_DAILY_CAP_USD_DEFAULT = 2;

/** 売り手ごと（受取先・ホスト）の日次上限（USDC 基本単位）。壊れた値は既定へ倒し、共有の日次上限で頭打ち。 */
export function sellerDailyCapUnits(): bigint {
  const raw = process.env.L1_SELLER_DAILY_CAP_USD;
  let usd = SELLER_DAILY_CAP_USD_DEFAULT;
  if (raw !== undefined && raw.trim() !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) usd = n;
  }
  usd = Math.min(usd, DAILY_BUDGET_USD);
  return BigInt(Math.round(usd * 1_000_000));
}

/**
 * 登録ドメイン（eTLD+1・registered-domain.ts）ごとの日次上限（2026-09-29 監査 6 周目・高・お金）。受取先・ホストの
 * $2 と**並べて**（どれか 1 つでも届けば断る）reserveSpend の同じ 1 文で数える。
 *
 * 攻撃の形: 受取先ごと・ホストごとの $2 は、サブドメインを増やし payTo を分ければ回避できた
 * （a1.evil.com・a2.evil.com … に別々の payTo で $1 の出品を載せる）。共有ドメイン（workers.dev・vercel.app …）は
 * 1 つ下（kadopi.workers.dev）が持ち主の単位。
 *
 * 環境変数 L1_DOMAIN_DAILY_CAP_USD で変えられる（0 で誰にも払わない・上限は日次 $25）。壊れた値は既定へ倒す。
 */
export const DOMAIN_DAILY_CAP_USD_DEFAULT = 3;

/** 登録ドメインごとの日次上限（USDC 基本単位）。壊れた値は既定へ倒し、共有の日次上限で頭打ち。 */
export function domainDailyCapUnits(): bigint {
  const raw = process.env.L1_DOMAIN_DAILY_CAP_USD;
  let usd = DOMAIN_DAILY_CAP_USD_DEFAULT;
  if (raw !== undefined && raw.trim() !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) usd = n;
  }
  usd = Math.min(usd, DAILY_BUDGET_USD);
  return BigInt(Math.round(usd * 1_000_000));
}

/**
 * 実績のない売り手の 1 件の上限（2026-11-02 資金経路の監査 H-1）。受取先 $2・ホスト $2・登録ドメイン $3 は「1 人の持ち主」の
 * 上限だが、無料のサブドメイン（vercel.app など）は 1 つ下を別の持ち主に数えるので、名前を増やすほど枠が増える。そこで
 * 「実績のない売り手」全体に、1 件の上限とこの下の日次合計の上限を足す。既存の上限（1 件 $1・日次 $25・$2・$3）は変えない。
 *
 * 「実績」は PROVEN_MIN_DELIVERED_DAYS と PROVEN_MIN_AGE_DAYS で決める。判定は台帳の 1 文（l1-runner の seller_proven）。
 *
 * 本番の実測（2026-11-02 に読んだ直近 30 日の支出行 7,944 行・各行をその時点の実績で分けた）: 実績のない売り手への支出は
 * 2,628 行。$0.10 を超えるのは 58 行で全支出行の 0.7%（census 25・retest 14・主候補 19）。
 * 環境変数 L1_UNPROVEN_PURCHASE_CAP_USD で変えられる（0 で実績のない売り手には払わない・上限は 1 件 $1）。壊れた値は既定へ倒す。
 */
export const UNPROVEN_PURCHASE_CAP_USD_DEFAULT = 0.1;

/**
 * 実績のない売り手全体の 1 UTC 日の合計の上限（2026-11-02 同上）。数えるのは reserveSpend の同じ 1 文の中の、
 * 1 行の数（x402_l1_spend_pool_daily）。台帳の合計を読むだけでは同時の 2 文が互いの INSERT を見ないので超える
 * （監査 L-3 の再現）。行の更新は行ロックのあとで最新の値を読み直すので、同時でも超えない。
 *
 * 本番の実測（同じ 30 日・1 件 $0.10 の上限を掛けたあと）: 1 日の最大は $2.50。$3 で止まる行は 0、$2 では 38 行。
 * 環境変数 L1_UNPROVEN_DAILY_CAP_USD で変えられる（0 で実績のない売り手には払わない・上限は日次 $25）。壊れた値は既定へ倒す。
 */
export const UNPROVEN_DAILY_CAP_USD_DEFAULT = 3;

/**
 * 実績の定義（2026-11-02）: 受取先または登録ドメインの単位で、delivered の行（delivery.ts の deliveredPredicate）が
 * **別々の UTC 日に PROVEN_MIN_DELIVERED_DAYS 日以上**あり、**最初の delivered から PROVEN_MIN_AGE_DAYS 日以上**たっていること。
 * 1 回の配達でも、同じ日の配達の山でも、数日の配達でも抜けられない。同じ出品の買い直しは掃引の窓（6 日）ごとなので、
 * 出品が 1 つの正直な売り手でも 14 日で 3 回に届く。
 */
export const PROVEN_MIN_DELIVERED_DAYS = 3;
export const PROVEN_MIN_AGE_DAYS = 14;

/**
 * $0.10 を超える購入全体の 1 UTC 日の上限（2026-11-02 独立レビュー）。実績のある売り手にも掛かる。上の 2 つは実績のない売り手だけを
 * 縛るので、実績を作ったあとの高い出品は $2・$3 と日次 $25 にしか当たらない。支出が大きいのはこの帯なので、ここに枠を置く。
 * 数え方は実績のない売り手の枠と同じ（x402_l1_spend_pool_daily の 1 行）。ちょうど $0.10 は数えない。
 *
 * 本番の実測（2026-11-02 に読んだ直近 30 日）: 実績のある売り手への $0.10 超は 1 日の最大が $12.72（10/07 は全体で $15.62 だが、
 * その差は実績のない売り手で、1 件の上限で止まる）。環境変数 L1_OVER_DIME_DAILY_CAP_USD で変えられる（0 で $0.10 超を買わない・
 * 上限は日次 $25）。壊れた値は既定へ倒す。
 */
export const OVER_DIME_DAILY_CAP_USD_DEFAULT = 15;
/** 上の枠に数える境目（USDC 基本単位）。環境変数では変えない: 実績のない売り手の 1 件の上限を下げても、この帯は動かさない。 */
export const OVER_DIME_THRESHOLD_UNITS = 100_000n;

/** $0.10 を超える購入全体の日次の上限（USDC 基本単位）。壊れた値は既定へ倒し、共有の日次上限で頭打ち。 */
export function overDimeDailyCapUnits(): bigint {
  const raw = process.env.L1_OVER_DIME_DAILY_CAP_USD;
  let usd = OVER_DIME_DAILY_CAP_USD_DEFAULT;
  if (raw !== undefined && raw.trim() !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) usd = n;
  }
  usd = Math.min(usd, DAILY_BUDGET_USD);
  return BigInt(Math.round(usd * 1_000_000));
}

/** 実績のない売り手の 1 件の上限（USDC 基本単位）。壊れた値は既定へ倒し、1 件 $1 で頭打ち。 */
export function unprovenPurchaseCapUnits(): bigint {
  const raw = process.env.L1_UNPROVEN_PURCHASE_CAP_USD;
  let usd = UNPROVEN_PURCHASE_CAP_USD_DEFAULT;
  if (raw !== undefined && raw.trim() !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) usd = n;
  }
  usd = Math.min(usd, 1);
  return BigInt(Math.round(usd * 1_000_000));
}

/** 実績のない売り手全体の日次の上限（USDC 基本単位）。壊れた値は既定へ倒し、共有の日次上限で頭打ち。 */
export function unprovenDailyCapUnits(): bigint {
  const raw = process.env.L1_UNPROVEN_DAILY_CAP_USD;
  let usd = UNPROVEN_DAILY_CAP_USD_DEFAULT;
  if (raw !== undefined && raw.trim() !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) usd = n;
  }
  usd = Math.min(usd, DAILY_BUDGET_USD);
  return BigInt(Math.round(usd * 1_000_000));
}

/** 別枠を持つチェーン。Base は持たない（共有 $25 だけ）。 */
export type CappedChain = "solana" | "arc" | "tempo" | "xrpl" | "celo" | "stellar" | "bnb" | "arbitrum" | "arc_gateway" | "avalanche" | "hedera";

/**
 * チェーン別の別枠の表。`networkLike` は x402_l1_purchases.network に対する SQL の LIKE
 * パターン（l1-runner の予約 CTE と候補 SQL がそのまま使う）。Arc はワイルドカード無し＝
 * 完全一致で、testnet（eip155:5042002）を巻き込まない。
 */
export const CHAIN_DAILY_CAPS: Record<CappedChain, { env: string; defaultUsd: number; networkLike: string }> = {
  solana: { env: "L1_SOLANA_DAILY_CAP_USD", defaultUsd: SOLANA_DAILY_CAP_USD_DEFAULT, networkLike: "solana:%" },
  arc: { env: "L1_ARC_DAILY_CAP_USD", defaultUsd: ARC_DAILY_CAP_USD_DEFAULT, networkLike: "eip155:5042" },
  // 完全一致（Moderato eip155:42431 を巻き込まない）。
  tempo: { env: "L1_TEMPO_DAILY_CAP_USD", defaultUsd: TEMPO_DAILY_CAP_USD_DEFAULT, networkLike: "eip155:4217" },
  // 完全一致（ワイルドカード無し）。testnet（xrpl:1 / xrpl:2）と非標準表記を巻き込まない。
  xrpl: { env: "L1_XRPL_DAILY_CAP_USD", defaultUsd: XRPL_DAILY_CAP_USD_DEFAULT, networkLike: "xrpl:0" },
  // 完全一致（ワイルドカード無し）。テストネット（Celo Sepolia eip155:11142220・Alfajores eip155:44787）を巻き込まない。
  celo: { env: "L1_CELO_DAILY_CAP_USD", defaultUsd: CELO_DAILY_CAP_USD_DEFAULT, networkLike: "eip155:42220" },
  // 完全一致（ワイルドカード無し）。testnet や `stellar` / `stellar:mainnet` を巻き込まない。
  stellar: { env: "L1_STELLAR_DAILY_CAP_USD", defaultUsd: STELLAR_DAILY_CAP_USD_DEFAULT, networkLike: "stellar:pubnet" },
  // 完全一致（ワイルドカード無し）。BSC testnet（eip155:97）や opBNB（eip155:204）を巻き込まない。
  bnb: { env: "L1_BNB_DAILY_CAP_USD", defaultUsd: BNB_DAILY_CAP_USD_DEFAULT, networkLike: "eip155:56" },
  // 完全一致（ワイルドカード無し）。Arbitrum Sepolia（eip155:421614）や Nova（eip155:42170）を巻き込まない。
  arbitrum: { env: "L1_ARBITRUM_DAILY_CAP_USD", defaultUsd: ARBITRUM_DAILY_CAP_USD_DEFAULT, networkLike: "eip155:42161" },
  // どの network にも一致しない番兵。支出の数え方は chainCapNetworkSql（印で eip155:5042 を分ける）。
  // LIKE のワイルドカードは置かない。cappedChainFor はこの名前を返さない。
  arc_gateway: { env: "L1_ARC_GATEWAY_DAILY_CAP_USD", defaultUsd: ARC_GATEWAY_DAILY_CAP_USD_DEFAULT, networkLike: "circle-gateway:5042" },
  // 完全一致（ワイルドカード無し）。Fuji（eip155:43113）を巻き込まない。
  avalanche: { env: "L1_AVALANCHE_DAILY_CAP_USD", defaultUsd: AVALANCHE_DAILY_CAP_USD_DEFAULT, networkLike: "eip155:43114" },
  // 完全一致（ワイルドカード無し）。testnet（hedera:testnet）を巻き込まない。
  hedera: { env: "L1_HEDERA_DAILY_CAP_USD", defaultUsd: HEDERA_DAILY_CAP_USD_DEFAULT, networkLike: "hedera:mainnet" },
};

/** その network が別枠を持つチェーンなら、その名前。持たなければ null。 */
export function cappedChainFor(network: string): CappedChain | null {
  if (network.startsWith("solana:")) return "solana";
  if (network === "eip155:5042") return "arc";
  if (network === "eip155:4217") return "tempo";
  if (network === "xrpl:0") return "xrpl";
  if (network === "eip155:42220") return "celo";
  if (network === "stellar:pubnet") return "stellar";
  if (network === "eip155:56") return "bnb";
  if (network === "eip155:42161") return "arbitrum";
  if (network === "eip155:43114") return "avalanche";
  if (network === "hedera:mainnet") return "hedera";
  return null;
}

/** そのチェーンの別枠（USDC 基本単位）。壊れた値は既定へ倒し、共有の日次上限で頭打ち。 */
export function chainDailyCapUnits(chain: CappedChain): bigint {
  const cap = CHAIN_DAILY_CAPS[chain];
  const raw = process.env[cap.env];
  let usd = cap.defaultUsd;
  if (raw !== undefined && raw.trim() !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) usd = n;
  }
  usd = Math.min(usd, DAILY_BUDGET_USD);
  // Hedera は既定（2026-11-27 オーナー承認の範囲）より上げない。環境変数は下げるだけ。
  if (chain === "hedera") usd = Math.min(usd, HEDERA_DAILY_CAP_USD_DEFAULT);
  return BigInt(Math.round(usd * 1_000_000));
}

/** 表の solana 行の別名（2026-09-15 からの呼び手のため）。 */
export function solanaDailyCapUnits(): bigint {
  return chainDailyCapUnits("solana");
}

/**
 * チェーンごとの候補の最低枠（per-lane floor・2026-09-17）。
 *
 * 候補 SQL は需要順（quality_payers_30d, quality_calls_30d）で 1 回 LIMIT 100 を取るが、cron が
 * 300 秒で実際に処理できるのは 20〜30 件。Solana は候補 204 件（未購入 192）あっても需要順で
 * EVM の未購入 7,898 件に負け、$2 の別枠を一度も使い切れずに 1 件/日（9/17 は 0 件）だった。
 * Arc も同じ理由で自然には選ばれない。そこで CHAIN_DAILY_CAPS の各レーンにつき、同じ WHERE で
 * `network LIKE` を足した候補を最大この件数だけ主候補の**先頭**に置く（l1-runner）。
 *
 * 上限 20 は「Base の候補を毎回 20 件以上残す」ため（cron 1 回 ≒ 20〜30 件のうち、レーン 2 本
 * × 既定 5 = 10 件が上限側で先に走る）。デッドライン・別枠・残高・原子的予約は従来の経路のまま。
 * 環境変数 L1_LANE_FLOOR_PER_RUN（0 で枠なし）。壊れた値は既定へ倒す。
 */
export const LANE_FLOOR_PER_RUN_DEFAULT = 5;
export const LANE_FLOOR_PER_RUN_MAX = 20;

/**
 * レーン枠の中で、同じホストが 1 回のバッチに占めてよい件数（2026-09-18）。
 *
 * 本番実測（9/18 00:2x JST・Tempo）: 枠 5 件の先頭が stableenrich.dev の endpoint で埋まり、
 * どれも challenge に feePayer が無く `fee_payer_absent` で拒否（支出 0）——同じホストの 8 件で
 * 2 バッチを消費した。Tempo は 76 ホスト・265 候補あるので、1 ホスト 2 件までにすれば 1 バッチで
 * 3 ホスト以上を測れる。拒否された行は従来どおり掃引の窓（6 日）のあいだ再選択されない。
 */
export const LANE_FLOOR_MAX_PER_HOST = 2;
/** ホスト上限で間引いても枠を埋められ、後ろのホストも順番に入るよう、レーンのクエリは枠の何倍を取るか（上限 200 行）。 */
export const LANE_FLOOR_OVERSAMPLE = 40;
export const LANE_FLOOR_FETCH_MAX = 200;

/** 1 回の runL1Batch で、別枠を持つレーン 1 本あたり先頭に置く候補の件数。 */
export function laneFloorPerRun(): number {
  const raw = process.env.L1_LANE_FLOOR_PER_RUN;
  if (raw === undefined) return LANE_FLOOR_PER_RUN_DEFAULT;
  const trimmed = raw.trim();
  // 非負の整数の十進表記だけを受け付ける（"2.5"・"1e1"・"0x10"・"-1" は既定へ）。
  if (!/^\d+$/.test(trimmed)) return LANE_FLOOR_PER_RUN_DEFAULT;
  return Math.min(Number(trimmed), LANE_FLOOR_PER_RUN_MAX);
}

/**
 * レーン枠が 1 回の実行の持ち時間に占めてよい割合（2026-10-27）。
 *
 * 本番の実測（2026-10-27・読み取り）: レーン枠の合計は 10/20 の 27 件から 45 件に増え（Arbitrum・Celo の
 * ホスト分散・Avalanche）、遅いレーン（Stellar 10〜12 秒/件、BNB・XRPL・Avalanche ~12 秒/件）が先頭で
 * 持ち時間 210 秒を使い切る。Base の試行は 1 日 170〜250 件から 10/26 は 55 件に落ち、10/26 02:00 と
 * 17:30 UTC の実行では Base が 0 件だった。そこで、使った時間がこの割合を超えたあとのレーン候補
 * （candidate.laneChain !== null）は買わずに飛ばし、残りを Base の主候補に回す（l1-runner）。並びは変えない。
 *
 * 環境変数 L1_LANE_TIME_SHARE（0〜1 の十進表記）。空・範囲外・数字でない値は既定へ倒す。
 */
export const LANE_TIME_SHARE_DEFAULT = 0.5;

export function laneTimeShare(): number {
  const raw = process.env.L1_LANE_TIME_SHARE;
  if (raw === undefined) return LANE_TIME_SHARE_DEFAULT;
  const trimmed = raw.trim();
  // 十進表記だけを受け付ける（"1e-1"・"0x1"・"-0.1"・"50%" は既定へ）。
  if (!/^(\d+(\.\d+)?|\.\d+)$/.test(trimmed)) return LANE_TIME_SHARE_DEFAULT;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 1) return LANE_TIME_SHARE_DEFAULT;
  return n;
}

/**
 * 売り手の census（全員 1 回ずつ）レーン（2026-09-28）。
 *
 * Base の公開カタログの売り手（ホスト）のうち、L1 の購入行がまだ 1 件も無いホストを、そのホストの
 * いちばん安い出品（1 回 $1 以下）で 1 回ずつ、通常の候補より先に買う。目的は全売り手に公開台帳の
 * 1 行を置くこと（Algorand 側で「全売り手を 1 回ずつ買って公開 → 売り手が自分の行を見に来て自分で
 * 直した」が起きた）。上限は何も足さない・何も外さない: 1 回 $1・日次 $25・チェーン別の別枠・初回購入の
 * 日次枠・reserveSpend の原子的予約・停止スイッチ・購入元残高の関門は、主候補と同じ経路でそのまま効く。
 *
 * 環境変数 OBSERVATORY_L1_CENSUS が正確に "on" のときだけ有効（既定 OFF）。
 */
export const CENSUS_PER_RUN = 40;

export function isCensusEnabled(): boolean {
  return process.env.OBSERVATORY_L1_CENSUS === "on";
}

/**
 * census の最低枠（2026-09-29）。CENSUS_PER_RUN（40）のうち、census のために先に取っておく件数。
 *
 * 本番の実測（2026-09-28〜29 の 6 回）: retest が毎回 35〜40 件を先に取り、census は 0 件だった
 * （census の枠は CENSUS_PER_RUN − retest の件数）。未購入の Base の売り手 629 ホスト（うち今買える 425）を
 * 10/6 の告知までに一巡させるため、retest が残っていても 1 回にこの件数は census に回す。census がこの件数に
 * 満たないときは、余りを retest に戻す（枠を捨てない）。
 *
 * 環境変数 OBSERVATORY_L1_CENSUS_MIN_PER_RUN（非負の整数の十進表記・CENSUS_PER_RUN で頭打ち）。
 * 未設定・壊れた値は 0＝従来どおり（retest が先に全部取れる）。上限は何も変えない（1 件 $1・日次 $25・
 * チェーン別・受取先／ホスト別・原子的予約はそのまま）。
 */
export function censusMinPerRun(): number {
  const raw = process.env.OBSERVATORY_L1_CENSUS_MIN_PER_RUN;
  if (raw === undefined) return 0;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return 0;
  return Math.min(Number(trimmed), CENSUS_PER_RUN);
}

/** census の初回購入の日次枠の上限（env の打ち間違いで枠を開けすぎない。支出は日次 $25 が別に縛る）。 */
export const CENSUS_FIRST_PURCHASE_QUOTA_MAX = 500;

/**
 * census（selection = "census"）の初回購入にだけ掛ける、初回購入の日次枠（2026-09-29）。
 *
 * 初回購入の日次枠（l1-runner FIRST_PURCHASE_DAILY_QUOTA = 120）は、その UTC 日に「購入行の無かった
 * エンドポイント」を買った件数の上限で、census の買いは定義上すべて初回購入（ホストに行が 1 件も無い）。
 * 120 のままだと未購入 630 ホストに 5 日以上かかり、しかも主候補・レーンの初回購入と同じ 120 を取り合う。
 *
 * 数え方は変えない（当日の初回購入の総数・census か否かを問わない）。census の候補だけ、その総数が
 * この値に届くまで買える。census でない初回購入は従来どおり 120 で止まる。
 * 環境変数 OBSERVATORY_L1_CENSUS_FIRST_PURCHASE_QUOTA（非負の整数の十進表記）。未設定・壊れた値・
 * `defaultQuota` 未満は `defaultQuota`（＝従来どおり・広げるだけで狭めない）。上限は CENSUS_FIRST_PURCHASE_QUOTA_MAX。
 */
export function censusFirstPurchaseQuota(defaultQuota: number): number {
  const raw = process.env.OBSERVATORY_L1_CENSUS_FIRST_PURCHASE_QUOTA;
  if (raw === undefined) return defaultQuota;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return defaultQuota;
  const n = Number(trimmed);
  if (n <= defaultQuota) return defaultQuota;
  return Math.min(n, Math.max(defaultQuota, CENSUS_FIRST_PURCHASE_QUOTA_MAX));
}

/** 表の tempo 行の別名（mpp-payer のテストと同じ名前）。 */
export function tempoDailyCapUnits(): bigint {
  return chainDailyCapUnits("tempo");
}

/** 表の xrpl 行の別名（tests/xrpl-chain-identity.test.ts）。 */
export function xrplDailyCapUnits(): bigint {
  return chainDailyCapUnits("xrpl");
}

export function isL1Enabled(): boolean {
  return process.env.OBSERVATORY_L1_ENABLED === "true";
}

export type BudgetDecision =
  | { allowed: true }
  | { allowed: false; reason: "l1_disabled" | "invalid_amount" | "daily_budget_exceeded" };

export function checkL1Budget(input: {
  /** USD already spent today (caller-supplied from x402_l1_purchases, UTC day). */
  spentTodayUsd: number;
  /** USD this purchase would cost. */
  requestUsd: number;
}): BudgetDecision {
  if (!isL1Enabled()) return { allowed: false, reason: "l1_disabled" };

  const { spentTodayUsd, requestUsd } = input;
  if (!Number.isFinite(spentTodayUsd) || spentTodayUsd < 0) {
    return { allowed: false, reason: "invalid_amount" };
  }
  if (!Number.isFinite(requestUsd) || requestUsd <= 0) {
    return { allowed: false, reason: "invalid_amount" };
  }
  if (spentTodayUsd + requestUsd > DAILY_BUDGET_USD) {
    return { allowed: false, reason: "daily_budget_exceeded" };
  }
  return { allowed: true };
}
