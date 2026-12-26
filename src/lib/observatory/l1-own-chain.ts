// ============================================================
// Base の掲載を Base で買い直す枠（own_chain・2026-12-26）。
// 別チェーンでは届いているが掲載のチェーン（Base）ではまだ買っていない出品を、
// 通算の固定予算の内側で買う。refresh（l1-refresh.ts）と同じ形の純関数と定数。
// ============================================================

/** 台帳の raw_response_meta.selection に残す印。 */
export const OWN_CHAIN_SELECTION = "own_chain" as const;

/** 通算の支出上限（USDC 基本単位・5.04 USDC）。 */
export const OWN_CHAIN_LIFETIME_MAX_UNITS = 5_040_000n;

/** 1 件の上限（USDC 基本単位・0.25 USDC）。掲載価格と 402 の額の両方に掛ける。 */
export const OWN_CHAIN_MAX_PRICE_UNITS = 250_000n;

/** 1 回の実行で問い合わせる候補の上限。 */
export const OWN_CHAIN_MAX_PER_RUN = 30;

/** 1 ホストあたりの候補上限（同じ回）。 */
export const OWN_CHAIN_MAX_PER_HOST = 5;

/** 別チェーンの「届いた」を数える窓（日）。 */
export const OWN_CHAIN_DELIVERY_WINDOW_DAYS = 30;

/** Base での試行を数えて締める窓（日）。 */
export const OWN_CHAIN_BASE_NETWORK_WINDOW_DAYS = 30;

/** network が空の行を数えて締める窓（日）。 */
export const OWN_CHAIN_EMPTY_NETWORK_DAYS = 6;

/** reserveSpend が通算を締める x402_l1_spend_pool_daily の固定 UTC 日（表は増やさない）。 */
export const OWN_CHAIN_SPEND_POOL_DAY = "2026-12-26";

/** 通算枠の pool 名（上の固定日の 1 行）。 */
export const OWN_CHAIN_SPEND_POOL_TOTAL = "own_chain";

/** 掲載ごとの pool 名。同じ固定日。6 日以内の再取得は listing_claim が取れない。 */
export function ownChainListingPool(endpointId: string): string {
  return `own_chain:${endpointId}`;
}

export type OwnChainUsage = { spentUnits: bigint };

/** 通算でこの枠に残っている額。負にはしない。 */
export function ownChainRemaining(usedLifetime: OwnChainUsage): bigint {
  const left = OWN_CHAIN_LIFETIME_MAX_UNITS - (usedLifetime.spentUnits > 0n ? usedLifetime.spentUnits : 0n);
  return left > 0n ? left : 0n;
}

export type OwnChainGateVerdict = "ok" | "lifetime_cap" | "price_high" | "price_unknown" | "closed";

/**
 * 候補 1 件を 402 を取りに行く前に通すか。priceUnits はカタログの宣言額（台帳の 6 桁）。
 * 実際の 402 の額は purchaseOne が ownChainMaxUnits と比べて、署名の前に断る。
 */
export function ownChainGate(input: {
  remainingLifetimeUnits: bigint;
  usedInBatchUnits: bigint;
  priceUnits: bigint | null;
  closed: boolean;
}): OwnChainGateVerdict {
  if (input.closed) return "closed";
  if (input.priceUnits === null || input.priceUnits <= 0n) return "price_unknown";
  if (input.priceUnits > OWN_CHAIN_MAX_PRICE_UNITS) return "price_high";
  if (input.usedInBatchUnits + input.priceUnits > input.remainingLifetimeUnits) return "lifetime_cap";
  return "ok";
}

/** L1_OWN_CHAIN_REBUY が "off" なら枠を使わない。未設定は使う（既定 on）。 */
export function ownChainLaneEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.L1_OWN_CHAIN_REBUY;
  if (raw === undefined) return true;
  return raw.trim().toLowerCase() !== "off";
}

/** cron の応答に載せる内訳（公開口 publicL1Summary には出さない）。枠が無効の回は summary に載せない。 */
export type L1OwnChainSummary = {
  candidates: number;
  paid: number;
  spentUnits: string;
  capSkipped: number;
  usedLifetimeUnits: string;
};