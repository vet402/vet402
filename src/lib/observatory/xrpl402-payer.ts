// ============================================================
// XRPL-402 payer（2026-09-17）——XRP Ledger mainnet（`xrpl:0`）上の x402 `exact` scheme。
//
// 正本: x402-foundation/x402 `typescript/packages/mechanisms/xrpl`（npm `@x402/xrpl` 2.26.0・
// 2026-09-17 取得）。クライアントは **署名済み Payment tx の blob** を payload `{ signedTxBlob }` に
// 載せ、v2 の PAYMENT-SIGNATURE 封筒で送る。ファシリテータ（売り手側・t54）が submit する。
// 手数料は我々（payer）が払う（`areFeesSponsored: false`）。
//
// **payload は `{ signedTxBlob, invoiceId }`（2026-09-19）。** 上の正本（x402-foundation）の payload は
// `{ signedTxBlob }` だけだが、カタログの XRPL の壁が実際に使う t54 の facilitator
// （https://xrpl-facilitator-mainnet.t54.ai）は **`payload.invoiceId` が無い payload を `invalid_payload` で断る**
// （本番 2026-09-18T00:01:27Z の 402 `{"error":"payment_invalid","reason":"invalid_payload"}` の原因）。
// t54 自前の SDK（npm `x402-xrpl` 0.3.3 の `XRPLPresignedPaymentPayer.preparePayment`）は
// `payload: { signedTxBlob, invoiceId }` を送る。tx 側（InvoiceID = SHA-256・SourceTag・SendMax・Flags 0）は
// 現行のままで /verify を通る（Memo は不要）。形は xrplPaymentPayload が 1 か所で作る。
//
// カタログの実測（2026-09-17・x402_endpoints.raw_accepts）: `xrpl:0` の accept は RLUSD
// （40 桁 hex 通貨コード + Ripple の発行者）1,683・XRP 977・USDC IOU 23。受取先は 7 つだけ。
// 実物の 402（gridpulse.theaslangroupllc.com）:
//   {"scheme":"exact","network":"xrpl:0","asset":"524C555344000000000000000000000000000000",
//    "extra":{"issuer":"rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De","invoiceId":"9ACC…","sourceTag":804681468},
//    "payTo":"rMnHeutYALco8RYFVcmuU4BCgSzBpPEh32","amount":"0.01","maxTimeoutSeconds":300}
// IOU の `amount` は **単位そのものの 10 進文字列**（"0.01" = 1 セント）、XRP は drops。
//
// v1 の運用前提: **RLUSD だけ払う。** 予算台帳（x402_l1_purchases.spent_units）は USD 6 桁の
// 整数で、RLUSD は 1 単位 = $1 なので同じ目盛りに落ちる。XRP は相場があり、USDC IOU は
// 発行者の実在を確かめていないので、どちらも署名しない（拒否理由を行に残す）。
//
// この層は純関数 + 薄い JSON-RPC。ネットワーク I/O（sequence・validated ledger・残高）は
// 呼び手（l1-runner）が **予約の前** に済ませ、署名は決定的（同じ入力 → 同じ blob → 同じ hash）。
// EVM の EIP-3009 nonce・Solana の memo に当たる「その tx はこの購入のもの」の材料は、
// **署名済み blob のハッシュ**——提出前に我々だけが知り、売り手には選べない。
//
// この module は金に署名する。形が完全に一致しない accept は予約より前に断る。
// ============================================================
import { createHash } from "node:crypto";
import { Wallet, hashes, isValidClassicAddress } from "xrpl";
import { XRPL_MAINNET_CAIP2, toCaip2 } from "./chains";
import { sameAsset, sameNetwork } from "./price-at-or-below";
import {
  DEFAULT_AUTHORIZATION_WINDOW_SECONDS,
  MAX_AUTHORIZATION_WINDOW_SECONDS,
  MAX_PER_PURCHASE_UNITS,
  selectAccept,
  type ChallengeAccept,
} from "./x402-payer";
import { RLUSD_CURRENCY_HEX, RLUSD_ISSUER } from "./xrpl-constants";

export { XRPL_MAINNET_CAIP2, RLUSD_CURRENCY_HEX, RLUSD_ISSUER };
/** 台帳の目盛り（USDC と同じ 6 桁）。 */
export const RLUSD_LEDGER_DECIMALS = 6;

/** 手数料（drops）。基本手数料 10 drops に余裕を持たせた既定値（`fee` が読めないときの値）。 */
export const XRPL_FEE_DROPS = "12";
/** ネットワークの open_ledger_fee を採用するときの上限（drops）。混雑時でも 0.001 XRP 以上は払わない（2026-09-17 レビュー #6）。 */
export const XRPL_FEE_CAP_DROPS = 1_000n;
/** アカウントの基本準備金と、オブジェクト（trust line 等）1 つあたりの追加準備金（drops・2026-09-17 実測）。 */
export const XRPL_RESERVE_BASE_DROPS = 1_000_000n;
export const XRPL_RESERVE_INC_DROPS = 200_000n;
/** ledger の close 間隔の見積もり（秒）。LastLedgerSequence の幅をこれで秒から引く。 */
export const XRPL_LEDGER_INTERVAL_SECONDS = 4;

/** 公開ノード。**運用者がローカルで打つ script だけ**がこれへ倒れる（署名器・照合器・索引は XRPL_RPC_URL 必須）。 */
export const XRPL_RPC_URL_DEFAULT = "https://s1.ripple.com:51234/";

export function isXrplL1Enabled(): boolean {
  return process.env.OBSERVATORY_XRPL_L1_ENABLED === "true";
}

/**
 * OBSERVATORY_XRPL_SEED（`s…` の family seed）から Wallet を作る。読めなければ null
 * （fail-closed: 鍵が読めない状態で XRPL 候補は選ばれない）。秘密は決して印字しない。
 */
export function loadXrplWallet(): Wallet | null {
  const raw = process.env.OBSERVATORY_XRPL_SEED?.trim() ?? "";
  if (!raw) return null;
  try {
    return Wallet.fromSeed(raw);
  } catch {
    return null;
  }
}

// ------------------------------------------------------------
// 金額。RLUSD の 10 進文字列 ⇄ 台帳の 6 桁整数 units。
// ------------------------------------------------------------
const DECIMAL_RE = /^(\d+)(?:\.(\d+))?$/;

/**
 * "0.01" → 10000n。6 桁より細かい値は **null**（台帳に正確に載らない額に署名しない）。
 * 0 以下・形が違う・指数表記も null。
 */
export function rlusdToUnits(value: string): bigint | null {
  const m = DECIMAL_RE.exec(value.trim());
  if (!m) return null;
  const frac = (m[2] ?? "").replace(/0+$/, "");
  if (frac.length > RLUSD_LEDGER_DECIMALS) return null;
  const units = BigInt(m[1]) * 10n ** BigInt(RLUSD_LEDGER_DECIMALS) + BigInt((frac + "0".repeat(RLUSD_LEDGER_DECIMALS)).slice(0, RLUSD_LEDGER_DECIMALS));
  return units > 0n ? units : null;
}

/** 残高用: 6 桁より細かい桁は切り捨てる（"1.2345678" → 1234567n）。負・不正は null。 */
export function rlusdToUnitsFloor(value: string): bigint | null {
  const m = DECIMAL_RE.exec(value.trim());
  if (!m) return null;
  const frac = (m[2] ?? "") + "0".repeat(RLUSD_LEDGER_DECIMALS);
  return BigInt(m[1]) * 10n ** BigInt(RLUSD_LEDGER_DECIMALS) + BigInt(frac.slice(0, RLUSD_LEDGER_DECIMALS));
}

/** 10000n → "0.01"（末尾 0 と不要な小数点を落とした正規形。tx の value に使う）。 */
export function unitsToRlusdValue(units: bigint): string {
  const s = units.toString().padStart(RLUSD_LEDGER_DECIMALS + 1, "0");
  const whole = s.slice(0, -RLUSD_LEDGER_DECIMALS);
  const frac = s.slice(-RLUSD_LEDGER_DECIMALS).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

// ------------------------------------------------------------
// accept の選別。
// ------------------------------------------------------------
export type XrplAcceptSelection =
  | { accept: ChallengeAccept; reason: null; detail: null; amountUnits: bigint }
  | {
      accept: null;
      reason: "no_eligible_accept" | "price_mismatch" | "payto_mismatch" | "over_cap";
      /**
       * no_eligible_accept の内訳（行の raw_response_meta に残す。公開語彙は増やさない）:
       *   asset_not_usd     XRPL の accept はあるが XRP 建てだけ（v1 は RLUSD のみ払う）
       *   asset_unsupported RLUSD でも XRP でもない IOU（USDC IOU 等）だけ
       *   issuer_mismatch   RLUSD だが発行者が固定値と違う
       *   unbuildable       payTo / invoiceId / sourceTag / 金額の形が tx に組めない
       */
      detail: "asset_not_usd" | "asset_unsupported" | "issuer_mismatch" | "unbuildable" | null;
    };

/**
 * network は **完全一致**（Solana と同じ・2026-09-17 レビュー #1）。`xrpl` / `XRPL` / `xrpl:mainnet` と名乗る壁は
 * 選ばない——寄せて選ぶと台帳に原文が書かれ、別枠の `LIKE 'xrpl:%'` を素通りし、照合が wrong_chain で止まる。
 * 表記の寄せ（toCaip2）は L0 の表示・索引の受取先集めにだけ使う。
 */
function isXrplNetwork(a: ChallengeAccept): boolean {
  return a.network === XRPL_MAINNET_CAIP2;
}

export function isRlusdAsset(asset: string): boolean {
  return asset.toUpperCase() === RLUSD_CURRENCY_HEX || asset === "RLUSD";
}

function issuerOf(a: ChallengeAccept): string | null {
  const v = a.extra?.issuer;
  return typeof v === "string" && v.length > 0 ? v : null;
}

export function invoiceIdOf(a: ChallengeAccept): string | null {
  const v = a.extra?.invoiceId;
  return typeof v === "string" && v.length > 0 ? v : null;
}

function isUint32(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
}

/**
 * この accept で **実際に署名できる tx が組めるか**（Solana の isBuildableSolanaAccept と同じ役）。
 * 予算は署名の前に予約されるので、組めない形は予約より前にここで落とす。
 */
export function isBuildableXrplAccept(a: ChallengeAccept): boolean {
  if (!isValidClassicAddress(a.payTo)) return false;
  if (invoiceIdOf(a) === null) return false;
  if (!isUint32(a.extra?.sourceTag)) return false;
  const dt = a.extra?.destinationTag;
  if (dt !== undefined && !isUint32(dt)) return false;
  if (a.maxTimeoutSeconds !== undefined && !Number.isInteger(a.maxTimeoutSeconds)) return false;
  return rlusdToUnits(a.amount) !== null;
}

/**
 * 拒否語彙は EVM / Solana の selectAccept と同じ順序（payTo → 価格 → 上限）。
 * 通貨は RLUSD かつ発行者が固定値、network は xrpl:0、scheme は exact に限る。
 */
type XrplRefusalDetail = "asset_not_usd" | "asset_unsupported" | "issuer_mismatch" | "unbuildable" | null;

/** 署名できる XRPL の RLUSD accept（scheme・network 完全一致・RLUSD・固定発行者・組める形）と、無いときの内訳。 */
function xrplProtocolEligible(accepts: readonly unknown[]): { eligible: ChallengeAccept[]; detail: XrplRefusalDetail } {
  const onXrpl = (accepts as ChallengeAccept[])
    .filter((a) => a && typeof a === "object")
    .filter((a) => a.scheme === "exact")
    .filter((a) => typeof a.asset === "string" && typeof a.payTo === "string" && typeof a.amount === "string")
    .filter((a) => isXrplNetwork(a));
  const rlusd = onXrpl.filter((a) => isRlusdAsset(a.asset));
  const pinnedIssuer = rlusd.filter((a) => issuerOf(a) === RLUSD_ISSUER);
  const eligible = pinnedIssuer.filter((a) => isBuildableXrplAccept(a));
  if (eligible.length > 0) return { eligible, detail: null };
  const detail: XrplRefusalDetail =
    pinnedIssuer.length > 0
      ? "unbuildable"
      : rlusd.length > 0
        ? "issuer_mismatch"
        : onXrpl.some((a) => a.asset.toUpperCase() === "XRP")
          ? "asset_not_usd"
          : onXrpl.length > 0
            ? "asset_unsupported"
            : null;
  return { eligible: [], detail };
}

export function selectXrplAccept(
  accepts: readonly unknown[],
  options: {
    declaredAmount: string | null;
    declaredPayTo: string | null;
    /** 宣言網（e.network・2026-12-06）。declaredAsset と組で宣言額「以下」の規則にだけ使う。 */
    declaredNetwork?: string | null;
    /**
     * カタログの宣言資産（2026-12-06・price-at-or-below.ts）。宣言網と両方そろい accept と同じなら、
     * 0 < 壁の額 ≤ 宣言額 を一致と読み、壁の額で払う。無ければ宣言額との完全一致だけ（従来どおり）。
     */
    declaredAsset?: string | null;
  },
): XrplAcceptSelection {
  const { eligible: protocolEligible, detail: refusalDetail } = xrplProtocolEligible(accepts);
  if (protocolEligible.length === 0) {
    return { accept: null, reason: "no_eligible_accept", detail: refusalDetail };
  }

  // r アドレスは base58 で大文字小文字が同一性を担うが、L0 と同じく比較は大小を問わない
  // （カタログ側の保存形に依存しない）。tx の宛先には壁が言った原文を使う。
  const declaredPayTo = options.declaredPayTo === null ? null : options.declaredPayTo.toLowerCase();
  const eligible =
    declaredPayTo === null ? protocolEligible : protocolEligible.filter((a) => a.payTo.toLowerCase() === declaredPayTo);
  if (eligible.length === 0) return { accept: null, reason: "payto_mismatch", detail: null };

  // 価格はカタログの宣言と **units で** 比べる（"0.010" と "0.01" は同じ額）。宣言が読めなければ不一致。
  const declaredUnits = options.declaredAmount === null ? null : rlusdToUnits(options.declaredAmount);
  // 2026-12-06（price-at-or-below.ts）: 同じ資産・同じ網で 0 < 壁の額 ≤ 宣言額 も一致と読み、壁の額で払う。
  // XRPL の額は小数の文字列なので、units（6 桁）に直してから比べる（共有の述語は整数の基本単位しか読まない）。
  const atOrBelow = (a: ChallengeAccept, units: bigint): boolean =>
    declaredUnits !== null &&
    units > 0n &&
    units <= declaredUnits &&
    sameAsset(options.declaredAsset, a.asset) &&
    sameNetwork(options.declaredNetwork, a.network);
  const priceMatches = (a: ChallengeAccept, units: bigint) =>
    options.declaredAmount === null || (declaredUnits !== null && units === declaredUnits) || atOrBelow(a, units);

  for (const accept of eligible) {
    const units = rlusdToUnits(accept.amount)!;
    if (!priceMatches(accept, units)) continue;
    if (units > MAX_PER_PURCHASE_UNITS) continue;
    return { accept, reason: null, detail: null, amountUnits: units };
  }

  const allOverCap = eligible.every((a) => rlusdToUnits(a.amount)! > MAX_PER_PURCHASE_UNITS);
  if (allOverCap) return { accept: null, reason: "over_cap", detail: null };
  if (options.declaredAmount !== null && eligible.some((a) => !priceMatches(a, rlusdToUnits(a.amount)!))) {
    return { accept: null, reason: "price_mismatch", detail: null };
  }
  return { accept: null, reason: "no_eligible_accept", detail: null };
}

/**
 * **2 番目以降の accept** としての XRPL（2026-09-18）。本番の実測: XRPL を主ネットワーク（e.network = xrpl:0）に
 * する稼働中エンドポイントは 1 件だけで、約 1,600 件は Base が先頭・XRPL の RLUSD accept は raw_accepts の
 * 2 番目以降に居る。Arc の lane accept 優先（x402-payer.selectAccept・レビュー C1/C3/N1）と同じ規律を XRPL の形で置く:
 *
 *   - **レーンとして優先された候補だけ**（lanePreferred）。主候補から XRPL レールへは入れない。
 *   - payTo は **カタログの raw_accepts が宣言した XRPL の RLUSD accept の payTo**（declaredXrplPayTos）と完全一致。
 *     カタログの pay_to は Base の 0x アドレスで r アドレスとは比べられない。宣言に無い r アドレスへは払わない。
 *   - 宣言額（カタログ先頭 accept の額・基本単位の整数）の免除は、次が全部そろったときだけ:
 *       宣言 network の accept が壁にあり、それ自体が宣言どおり払える（EVM の selectAccept が通る）・
 *       カタログの pay_to が宣言されている（null では開かない）・
 *       宣言 network は XRPL ではない・宣言額が正の整数として読める・レーンとして優先された。
 *     免除された accept は min(宣言額, $1) 以下（"0.01" を 6 桁 units に直して比べる。2026-09-29 まで 3 × 宣言額）。
 *   - 免除されない accept は宣言額と **units で一致** しなければ price_mismatch（宣言額が読めなければ常に不一致）。
 *   - $1 の絶対上限は常に掛かる。
 * null を返したら呼び手は従来どおり EVM の selectAccept（Base）へ落ちる。
 */
export function selectXrplSecondaryAccept(
  accepts: readonly unknown[],
  options: {
    /** カタログの宣言額（e.price_amount）。先頭 accept（e.network）の基本単位の整数文字列。 */
    declaredAmount: string | null;
    /** カタログの宣言 network（e.network）。 */
    declaredNetwork: string | null;
    /** カタログの pay_to（宣言 network 側の受取先）。宣言 network の accept が払えるかの判定にだけ使う。 */
    declaredPayTo: string | null;
    /** カタログの raw_accepts にある XRPL（xrpl:0・RLUSD・固定発行者）accept の payTo。 */
    declaredXrplPayTos: readonly string[];
    /** レーン枠（laneHead）由来で、別枠が開いていて、この endpoint に XRPL の決済主張も非決済も無い。 */
    lanePreferred: boolean;
  },
): XrplAcceptSelection {
  if (!options.lanePreferred) return { accept: null, reason: "no_eligible_accept", detail: null };
  const { eligible: protocolEligible, detail } = xrplProtocolEligible(accepts);
  if (protocolEligible.length === 0) return { accept: null, reason: "no_eligible_accept", detail };

  // r アドレスは大文字小文字が同一性を担う。宣言との照合は完全一致（寄せない）。
  const declaredPayTos = new Set(options.declaredXrplPayTos);
  const eligible = protocolEligible.filter((a) => declaredPayTos.has(a.payTo));
  if (eligible.length === 0) return { accept: null, reason: "payto_mismatch", detail: null };

  const declaredUnits = ((): bigint | null => {
    if (options.declaredAmount === null || !/^\d+$/.test(options.declaredAmount)) return null;
    const v = BigInt(options.declaredAmount);
    return v > 0n ? v : null;
  })();
  // 宣言 network の accept が壁にあり、宣言どおり（payTo・額・ドメイン）払えること。
  const declaredLeg =
    options.declaredNetwork === null || options.declaredNetwork === XRPL_MAINNET_CAIP2
      ? null
      : selectAccept(accepts, {
          declaredAmount: options.declaredAmount,
          declaredPayTo: options.declaredPayTo,
          declaredNetwork: options.declaredNetwork,
        }).accept;
  // selectAccept は並び順で最初に通った accept を返す。それが **宣言 network のもの** でなければ、カタログが
  // 値付けした accept が壁にあるとは言えない（"base-mainnet" のような寄せられない表記も免除しない）。
  const declaredLegOnDeclaredNetwork = declaredLeg !== null && declaredLeg.network === toCaip2(options.declaredNetwork);
  // カタログの pay_to が null の行では免除を開かない（2026-09-18 レビュー W3）: selectAccept は宣言の無い payTo を
  // 何とも照合しないので、「宣言どおり払える」の証拠が額だけになる。そのときは宣言額と units の一致を要求する。
  const exempt = declaredUnits !== null && options.declaredPayTo !== null && declaredLegOnDeclaredNetwork;
  // 免除した accept の上限は宣言額そのもの（2026-09-29 監査 5 周目・低。以前は宣言額の 3 倍）。
  // 別チェーンの額は売り手が付けるので宣言額より安いのは通す。高いのは払わない。
  const relativeCap =
    declaredUnits === null ? 0n : declaredUnits < MAX_PER_PURCHASE_UNITS ? declaredUnits : MAX_PER_PURCHASE_UNITS;

  let sawOverCap = false;
  for (const accept of eligible) {
    const units = rlusdToUnits(accept.amount)!;
    if (units > MAX_PER_PURCHASE_UNITS) {
      sawOverCap = true;
      continue;
    }
    if (exempt) {
      if (units > relativeCap) {
        sawOverCap = true;
        continue;
      }
    } else if (declaredUnits === null || units !== declaredUnits) {
      continue;
    }
    return { accept, reason: null, detail: null, amountUnits: units };
  }
  return { accept: null, reason: sawOverCap ? "over_cap" : "price_mismatch", detail: null };
}

// ------------------------------------------------------------
// tx の構築と署名（純関数・決定的）。
// ------------------------------------------------------------

/** 正本 `invoiceIdToInvoiceIdField`: invoiceId（UTF-8）の SHA-256 を大文字 hex で InvoiceID に載せる。 */
export function invoiceIdField(invoiceId: string): string {
  return createHash("sha256").update(invoiceId, "utf8").digest("hex").toUpperCase();
}

/**
 * LastLedgerSequence の幅（ledger 数）。署名済み blob はこの ledger まで **生きた金** なので、
 * EVM の validBefore と同じ上限（MAX_AUTHORIZATION_WINDOW_SECONDS）で頭を打つ。
 */
export function lastLedgerOffset(maxTimeoutSeconds: number | undefined): number {
  const requested = Number.isInteger(maxTimeoutSeconds)
    ? (maxTimeoutSeconds as number)
    : DEFAULT_AUTHORIZATION_WINDOW_SECONDS;
  const window = Math.min(Math.max(requested, 60), MAX_AUTHORIZATION_WINDOW_SECONDS);
  return Math.ceil(window / XRPL_LEDGER_INTERVAL_SECONDS) + 2;
}

export type XrplIouAmount = { currency: string; issuer: string; value: string };

export type XrplPaymentTx = {
  TransactionType: "Payment";
  Account: string;
  Destination: string;
  Amount: XrplIouAmount;
  SendMax: XrplIouAmount;
  Fee: string;
  Sequence: number;
  LastLedgerSequence: number;
  InvoiceID: string;
  SourceTag: number;
  DestinationTag?: number;
  Flags: number;
};

/**
 * 署名前の Payment。sequence と validated ledger は呼び手が RPC で取って渡す。
 * NetworkID は数値 id > 1024 のときだけ要る（xrpl:0 には付けない・正本と同じ）。
 */
export function buildXrplPayment(input: {
  account: string;
  accept: ChallengeAccept;
  sequence: number;
  validatedLedgerIndex: number;
  /** drops。省略時 XRPL_FEE_DROPS。呼び手は clampFeeDrops を通した値を渡す。 */
  feeDrops?: string;
}): XrplPaymentTx {
  const { account, accept, sequence, validatedLedgerIndex } = input;
  const feeDrops = input.feeDrops ?? XRPL_FEE_DROPS;
  if (!/^\d+$/.test(feeDrops) || BigInt(feeDrops) <= 0n || BigInt(feeDrops) > XRPL_FEE_CAP_DROPS) {
    throw new Error(`xrpl402: fee ${feeDrops} drops is outside (0, ${XRPL_FEE_CAP_DROPS}]`);
  }
  if (!isRlusdAsset(accept.asset) || issuerOf(accept) !== RLUSD_ISSUER) {
    throw new Error("xrpl402: accept is not RLUSD from the pinned issuer");
  }
  const invoiceId = invoiceIdOf(accept);
  if (invoiceId === null) throw new Error("xrpl402: accept has no extra.invoiceId");
  if (!isUint32(accept.extra?.sourceTag)) throw new Error("xrpl402: accept has no uint32 extra.sourceTag");
  const units = rlusdToUnits(accept.amount);
  if (units === null) throw new Error("xrpl402: amount is not a positive RLUSD decimal within 6 places");
  const amount: XrplIouAmount = { currency: RLUSD_CURRENCY_HEX, issuer: RLUSD_ISSUER, value: unitsToRlusdValue(units) };
  const destinationTag = accept.extra?.destinationTag;
  return {
    TransactionType: "Payment",
    Account: account,
    Destination: accept.payTo,
    Amount: amount,
    SendMax: { ...amount },
    Fee: feeDrops,
    Sequence: sequence,
    LastLedgerSequence: validatedLedgerIndex + lastLedgerOffset(accept.maxTimeoutSeconds),
    InvoiceID: invoiceIdField(invoiceId),
    SourceTag: accept.extra!.sourceTag as number,
    ...(isUint32(destinationTag) ? { DestinationTag: destinationTag } : {}),
    Flags: 0,
  };
}

/** 署名（オフライン）。hash は提出前に確定し、行の auth_nonce として照合の束縛に使う。 */
export function signXrplPayment(wallet: Wallet, tx: XrplPaymentTx): { signedTxBlob: string; hash: string } {
  const signed = wallet.sign(tx as unknown as Parameters<Wallet["sign"]>[0]);
  const hash = hashes.hashSignedTx(signed.tx_blob);
  if (hash !== signed.hash) throw new Error("xrpl402: signed blob hash does not match the signer's hash");
  return { signedTxBlob: signed.tx_blob, hash };
}

/** v2 封筒の `payload`。`invoiceId` は壁の `extra.invoiceId` の原文（tx の InvoiceID に載せた SHA-256 の元）。 */
export type XrplPaymentPayload = { signedTxBlob: string; invoiceId: string };

/**
 * 封筒の payload を作る（2026-09-19）。t54 の facilitator は `payload.invoiceId` が無いと、tx の中身を見る前に
 * `invalid_payload` で断る（未入金の使い捨てウォレットで /verify を実測: 無し → `invalid_payload`、有り → `isValid:true`）。
 *
 * **壁の手掛かりで出し分けず、常に両方を載せる。** 理由:
 *   - x402-foundation の参照 facilitator（`@x402/xrpl` 2.26.0 の `getExactXrplPayload`）は `payload.signedTxBlob` が
 *     文字列であることしか見ない。余分なキーは読まれないので、載せても壊れない。
 *   - 我々が署名するのは `extra.invoiceId` と uint32 の `extra.sourceTag` がある accept だけ（isBuildableXrplAccept）。
 *     これは t54 の方言そのもので、参照実装の壁（sourceTag を要求しない）は今も予約より前に unbuildable で落ちる。
 *     `sourceTag === 804681468` で分けると、別の tag を使う t54 互換の facilitator でまた同じ 402 を踏む。
 */
export function xrplPaymentPayload(accept: ChallengeAccept, signedTxBlob: string): XrplPaymentPayload {
  const invoiceId = invoiceIdOf(accept);
  if (invoiceId === null) throw new Error("xrpl402: accept has no extra.invoiceId");
  return { signedTxBlob, invoiceId };
}

// ------------------------------------------------------------
// JSON-RPC（HTTPS）。websocket の Client は使わない（serverless で持ちにくい）。
// ------------------------------------------------------------
export type XrplRpc = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** XRPL_RPC_URL。未設定は throw（base/solana と同じく、公開 RPC へ無言で倒れない・2026-09-17 レビュー #2）。 */
export function xrplRpcUrl(): string {
  const url = process.env.XRPL_RPC_URL?.trim();
  if (!url) throw new Error("xrpl_rpc_unset: set XRPL_RPC_URL before enabling the XRPL lane");
  return url;
}

export function createXrplJsonRpc(options: { url?: string; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): XrplRpc {
  const url = options.url ?? xrplRpcUrl();
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8_000;
  return async (method, params) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method, params: [params] }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`xrpl_rpc_http_${res.status}`);
      const body = (await res.json()) as { result?: Record<string, unknown> };
      const result = body?.result;
      if (!result || typeof result !== "object") throw new Error("xrpl_rpc_malformed: no result");
      if (result.status === "error") {
        throw new Error(`xrpl_rpc_error: ${String(result.error ?? "unknown")}`);
      }
      return result;
    } finally {
      clearTimeout(timer);
    }
  };
}

function asNumber(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`xrpl_rpc_malformed: ${what}`);
  return v;
}

/**
 * `fee` の open_ledger_fee（drops）を採用する手数料に直す。純関数。
 *   - 読めない・0 → 既定 12 drops（払いすぎない側）
 *   - 12 未満 → 12（基本手数料を下回る tx は載らない）
 *   - 12〜1,000 → その値
 *   - **1,000 超 → null**（網が混んでいる。既定 12 に倒すと載らない tx を署名し続けるので、そのバッチの XRPL は
 *     署名せず・行も書かず skip する——呼び手（l1-runner）の xrpl_fee_over_cap。2026-09-17 出荷前レビュー #1）
 */
export function clampFeeDrops(raw: unknown): string | null {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return XRPL_FEE_DROPS;
  const v = BigInt(raw);
  if (v <= 0n) return XRPL_FEE_DROPS;
  if (v > XRPL_FEE_CAP_DROPS) return null;
  return v < BigInt(XRPL_FEE_DROPS) ? XRPL_FEE_DROPS : v.toString();
}

/** `fee` を 1 回読む。読めなければ既定 12 drops（throw しない）。上限超は null（署名しない）。 */
export async function getNetworkFeeDrops(rpc: XrplRpc): Promise<string | null> {
  try {
    const r = await rpc("fee", {});
    return clampFeeDrops((r.drops as { open_ledger_fee?: unknown } | undefined)?.open_ledger_fee);
  } catch {
    return XRPL_FEE_DROPS;
  }
}

/** account_info（validated）の Sequence。ticket は使わない（正本の "sequence" 方式）。 */
export async function getAccountSequence(address: string, rpc: XrplRpc): Promise<number> {
  const r = await rpc("account_info", { account: address, ledger_index: "validated" });
  const data = r.account_data as { Sequence?: unknown } | undefined;
  return asNumber(data?.Sequence, "account_data.Sequence");
}

export async function getValidatedLedgerIndex(rpc: XrplRpc): Promise<number> {
  const r = await rpc("ledger", { ledger_index: "validated" });
  return asNumber(r.ledger_index, "ledger_index");
}

/** account_lines を RLUSD 発行者に絞って読む。trust line が無ければ 0n。 */
export async function getRlusdBalanceUnits(address: string, rpc: XrplRpc): Promise<bigint> {
  const r = await rpc("account_lines", { account: address, peer: RLUSD_ISSUER, ledger_index: "validated" });
  const lines = Array.isArray(r.lines) ? (r.lines as { currency?: unknown; balance?: unknown }[]) : [];
  const line = lines.find((l) => typeof l.currency === "string" && isRlusdAsset(l.currency));
  if (!line) return 0n;
  if (typeof line.balance !== "string") throw new Error("xrpl_rpc_malformed: lines[].balance");
  const units = rlusdToUnitsFloor(line.balance);
  if (units === null) throw new Error(`xrpl_rpc_malformed: balance ${line.balance}`);
  return units;
}

/** XRP 残高から準備金（基本 + OwnerCount × 追加）を引いた、手数料に使える drops。負にもなる。 */
export async function getXrpSpendableDrops(address: string, rpc: XrplRpc): Promise<bigint> {
  const r = await rpc("account_info", { account: address, ledger_index: "validated" });
  const data = r.account_data as { Balance?: unknown; OwnerCount?: unknown } | undefined;
  if (typeof data?.Balance !== "string" || !/^\d+$/.test(data.Balance)) throw new Error("xrpl_rpc_malformed: account_data.Balance");
  const ownerCount = BigInt(asNumber(data.OwnerCount ?? 0, "account_data.OwnerCount"));
  return BigInt(data.Balance) - (XRPL_RESERVE_BASE_DROPS + XRPL_RESERVE_INC_DROPS * ownerCount);
}
