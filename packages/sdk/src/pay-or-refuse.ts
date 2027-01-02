/**
 * `payOrRefuse` — fetch the verdict; reach the signer only when every check has passed.
 * (English header for judges. The Japanese block below is the same content in our working
 * language. Canon: `docs/ethonline-2026/WINDOW_PLAN.md` §2 / §3.1 / §4. Contract tests:
 * `packages/sdk/test/pay-or-refuse.test.mjs`.)
 *
 * One thing separates this from SpendGuard: SpendGuard *returns* allow/deny and the caller's
 * wallet stack executes it. Here, on deny, **the signer is never reached** — the payment
 * implementation lives in `./x402-pay.js` and is dynamically imported inside the ALLOW branch
 * only.
 *
 * The order of judgement. It stops at the first failure:
 *   1. Caller errors (a payee that is not a 0x address, and the like) throw: no name
 *      resolution, no decision fetch.
 *   2. The ceiling the caller declared is applied *before* the decision is fetched
 *      (`price_above_ceiling`, zero requests made).
 *   3. `GET /resources/{id}/decision?role=payer`. Unreadable, degraded, or anything other than
 *      ALLOW refuses. 3'. A 404 not-found (the resource is not in the catalogue) hands the
 *      judgement to the 402's payTo and the payee score for that address alone (§3.1, I23).
 *   4. Fetch the real 402 challenge; match payTo, network, asset, scheme and amount against
 *      both the ceiling and what the caller declared.
 *   5. Only then: dynamically import `./x402-pay.js`, sign, **re-send to the seller**, attest.
 *
 * On step 5: the buyer does not call the facilitator — **the seller settles** (primary sources
 * are in the header of `x402-pay.ts`). Until 2026-09-05 this file called the facilitator from
 * the buyer; left that way, the live payment on 09-08 would have moved no money and recorded
 * no reason.
 */
/**
 * `payOrRefuse` — 判定を引き、全部の条件を通ったときにだけ署名へ進む。
 *
 * 正典: `docs/ethonline-2026/WINDOW_PLAN.md` §2・§3.1・§4。
 * 契約テスト: `packages/sdk/test/pay-or-refuse.test.mjs`。
 *
 * SpendGuard との違いは1つだけ。SpendGuard は allow/deny を**返す**（実行は呼び手の
 * ウォレットスタックの仕事）。`payOrRefuse` は deny のとき **signer に到達しない**——
 * 支払い実装は `./x402-pay.js` にあり、ALLOW ブランチ内でしか動的 import されない。
 *
 * 判定の流れ（5行）:
 *   1. 呼び出し側の誤り（0x でない payee 等）は throw。名前解決も判定取得もしない
 *   2. 呼び手が名乗った上限を、**判定を引く前に**当てる（price_above_ceiling）
 *   3. `GET /resources/{id}/decision?role=payer` を引く。読めない・degraded・ALLOW でない → 拒否
 *      3'. **404 not_found（カタログ外）→ 402 の payTo と受取人スコアだけで判定する**（§3.1・I23）
 *   4. 402 チャレンジを取り、payTo / network / asset / scheme / 金額（上限と呼び手の名乗りの両方）を照合
 *   5. 全部通ったときだけ `./x402-pay.js` を動的 import して署名 → **売り手へ再送** → attest
 *
 * 5 について: **買い手は facilitator を呼ばない。決済するのは売り手**（x402-pay.ts の
 * 冒頭に一次根拠）。2026-09-05 まで、ここは買い手から `x402.org/facilitator/settle` を
 * 叩いていた。その形のまま 09-08 に実支払いをすれば、金は動かず理由も残らなかった。
 */
import { usdToMicrosFloor } from "./usd-micros.js";
import type { BalanceShortfall } from "./wallet-balance.js";
import { DEFAULT_API_URL } from "./index.js";
import { hostFromUrl, primaryReasonCode, recordVet402SpanAttributes } from "./vet402-otel.js";
import type { DecisionResult, SellerFacts, PayeeScoreResult } from "./index.js";
import type { Eip3009Authorization, PayerAccount, X402Accept, X402Settlement } from "./x402-pay.js";
// 証拠源2つ目。**支払いモジュールではない**ので静的 import でよい（第3層の証明は
// `x402-pay.js` にだけ掛かる。`test/no-static-payment-import.test.mjs`）。
import { readSubgraphReceipts, X402_BASE_SUBGRAPH_ID, type SubgraphReceipts } from "./subgraph-evidence.js";
// 判定語と「測れたか」の欄の読み方。2つの金の経路で1つの規則を共有する（`./verdict-shape.js`）。
import { isBlockVerdict, isDecimalUnits, isPlainObject, isUnknownVerdict, scoreQualityDefect } from "./verdict-shape.js";
import { DECISION_FRESHNESS_SKEW_MS, DEFAULT_MAX_SCORE_AGE_MS } from "./spend-guard.js";
import { keccak256Bytes } from "./keccak256.js";
// 402 と判定の照合（2026-11-27 F7 に移した・中身は同じ）。import は verdict-shape と chain-profile だけ。
import { matchDeclaredPayTerms, normalizeAccept as normalizeTermsAccept, sameAddress } from "./terms-match.js";
import { deliveryRateOf } from "./delivery-rate.js";
// 支払いチェーンの定数表（Tokyo B3）。import を持たない定数だけのモジュールなので静的 import でよい。
import { CHAIN_PROFILES, profileFor, profileForCaip2, type ChainProfile, type ChainProfileName } from "./chain-profile.js";
import { inclusiveLogChunks } from "./inclusive-log-chunks.js";
// vet402 の API へ名乗る User-Agent（0.7.1）。import を持たない定数だけのモジュールなので静的 import でよい。
// **売り手への要求には使わない**（402 の取得と支払いつきの再送は今までの形のまま）。
import { clientIdentityHeaders } from "./user-agent.js";
import {
  assertSellerRequest,
  CLOCK_SKEW_NOTICE_SECONDS,
  clockSkewSeconds,
  readChallengeHeader,
  sellerErrorReason,
  sellerRequestInit,
  type SellerRequestBody,
} from "./seller-request.js";
import {
  answerNotDeliveredCodes,
  checkEvmPayment,
  DEFAULT_CHAIN_CHECK_MS,
  SpendLedgerRefusal,
  assertRpcUrls,
  callRpcUrl,
  claimPayment,
  crossChainOf,
  handedDown,
  EarlierPaymentRefusal,
  journalRecordFromSpendLedgerRow,
  paymentRequestKey,
  reportEarlierPayment,
  spendLedgerRequestKey,
  type AskedPayment,
  type CrossChain,
  type GuardContext,
  type PaymentClaim,
  type PaymentRequest,
  type PaymentRpcUrls,
  type PaymentState,
  type SpendLedgerGuardFacts,
} from "./payment-guard.js";
import type { SafePayJournal, SafePayJournalRecord } from "./safe-pay-journal.js";
import { ledgerTestnetForNetwork, spendLedgerCallStart, type SpendLedger, type SpendLedgerCallStart, type SpendLedgerRow } from "./spend-ledger.js";
import { vet402LimitReasonCode } from "./vet402-limit.js";
import { answerReasons, assertAnswerLimits, readPaidAnswer, type AnswerReading, type PaidAnswer } from "./paid-answer.js";
// ENSIP-29 の拒否語（Tokyo B6）。`ens-reasons.ts` は何も import しない語彙だけのモジュールなので静的 import でよい。
// **段 2.5 の本体（`ens-attestation.js`・`ens-read.js`・viem）は `payeeName` を渡した呼び手のときだけ動的 import する**
// ——名前を使わない呼び手の静的グラフに viem を入れない（`test/tokyo/regression.test.mjs` の T30・T30b）。
import { ENS_ATTESTATION_REASONS } from "./ens-reasons.js";
// x402 `auth-capture`（E4・2026-11-11）。実行時の import を持たない定数と述語だけのモジュールなので静的 import でよい。
// 署名と `@x402/evm` は `./auth-capture-pay.js` にあり、ALLOW ブランチでしか動的 import しない（第3層）。
import { authCaptureEnabled, isAuthCaptureEligible, AUTH_CAPTURE_SCHEME, type AuthCaptureOptions, type AuthCaptureReceipt } from "./auth-capture.js";
import type { EnsAttestationPolicy, EnsOfferCheck, X402Offer } from "./ens-attestation.js";
import type { EnsReadClients } from "./ens-read.js";

export type { PayerAccount, X402Accept, X402Settlement, Eip3009Authorization } from "./x402-pay.js";

/**
 * Base メインネット（`network` の既定）。値は `chain-profile.ts` の `base` の行から引く（2026-09-26 に移した・値は同じ）。
 * testnet（`base-sepolia`）は呼び手が `network` で名指ししたときだけ。
 */
export const BASE_CHAIN = CHAIN_PROFILES.base.network;
export const BASE_CHAIN_ID = CHAIN_PROFILES.base.chainId;
/** Base の正規 USDC。ここを可変にしない——「別トークンを掴まされる」が最も安い攻撃。 */
export const BASE_USDC = CHAIN_PROFILES.base.asset;

/**
 * Solana メインネット（CAIP-2）と、その正規 USDC mint（decimals 6）。2026-09-15 に足した 2 本目のレール。
 * 値は本番 `src/lib/observatory/sol402-payer.ts` と同じ（本番の Solana L1 が実決済に使っている）。
 * mint は `===` で照合する——base58 は大文字小文字で別の鍵になる。
 */
export const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
export const SOLANA_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** どのレールで払うか。**payee の形で決まる**（0x → EVM、base58 → Solana）。呼び手が選ぶ引数ではない。 */
export type PayRail = "evm" | "svm";

/**
 * Solana の取引。`@solana/web3.js` の `VersionedTransaction` がそのまま当てはまる形だけを書く
 * ——SDK の型に web3.js を持ち込まない（EVM だけの利用者に型の依存も求めない）。
 */
export type SvmTransactionLike = { serialize(): Uint8Array; message: { serialize(): Uint8Array } };

/**
 * Solana の署名者。**`payOrRefuse` はこの値の `sign*` に、ALLOW ブランチの最後まで一度も触らない**
 * （EVM の {@link PayerAccount} と同じ規律）。受け取った取引に自分の鍵で署名して返す。
 * 返した取引の message が SDK の組んだものとバイト単位で違えば、SDK は売り手へ送らない。
 */
export type SvmPayerAccount = {
  /** base58 の公開鍵。feePayer と同じなら署名の前に拒否する。 */
  address: string;
  signTransaction(tx: SvmTransactionLike): Promise<SvmTransactionLike>;
};

/** Solana の payee に払うときに渡す。`rpcUrl` は blockhash を 1 回だけ引く先（注入した fetch で呼ぶ）。 */
export type SvmPayOptions = { account: SvmPayerAccount; rpcUrl: string };

/** `@solana/web3.js` の `Keypair` が当てはまる形。{@link svmAccountFromKeypair} の引数。 */
export type SvmKeypairLike = { publicKey: { toBase58(): string }; secretKey: Uint8Array };

/**
 * web3.js の `Keypair` から {@link SvmPayerAccount} を作る。**web3.js を import しない純関数**——
 * 呼び手が既に持っている Keypair を包むだけ。署名は取引自身の `sign([keypair])`（VersionedTransaction）。
 *
 * ```ts
 * import { Keypair } from "@solana/web3.js";
 * const kp = await Keypair.fromSecretKey(secret);
 * const r = await payOrRefuse({ payee, resource, amountUsd, fetch,
 *   svm: { account: svmAccountFromKeypair(kp), rpcUrl } });
 * ```
 */
export function svmAccountFromKeypair(keypair: SvmKeypairLike): SvmPayerAccount {
  const address = keypair.publicKey.toBase58();
  return {
    address,
    async signTransaction(tx) {
      const signable = tx as SvmTransactionLike & { sign?: (signers: SvmKeypairLike[]) => void | Promise<void> };
      if (typeof signable.sign !== "function") {
        throw new Error("invalid_svm_transaction: expected a @solana/web3.js VersionedTransaction with sign(signers)");
      }
      await signable.sign([keypair]);
      return tx;
    },
  };
}

/**
 * 1件あたりの既定上限 $1。呼び手が `policy.maxPerTxUsd` を書かなくても
 * 上限が存在する状態にしておく（DESIGN_payOrRefuse.md §2 の `maxAmountUnits` 既定と同値）。
 */
export const DEFAULT_MAX_PER_TX_USD = 1;

/**
 * 拒否理由。**新しい語を増やさない**のが規律で、ここに並ぶ語は既に正典にある:
 *  - `price_above_ceiling` / `payee_mismatch` / `chain_or_asset_mismatch` /
 *    `evidence_unavailable` / `insufficient_delivery_evidence` /
 *    `insufficient_subgraph_evidence` … DESIGN_payOrRefuse.md §2
 *  - `payee_recommendation_not_allow` … `SpendDenyReason`（spend-guard.ts）
 *
 * `resource_uncatalogued` **だけが新語**（2026-09-04 の本番実測で必要になった）。
 * 理由: カタログ外の売り手に対する判定は「証拠が足りない」のでも「読めなかった」のでもなく、
 * **その資源を我々が一度も見たことがない**という別の状態で、既存のどの語もそれを言えない。
 * これは拒否理由ではなく**経路の印**であり、ALLOW で払ったときの決定行にも載る
 * （§3.1「一度も見たことのない売り手に向けて判定できる」が製品の核だから、
 * 通ったのか拒んだのかと独立に、どちらの経路で出た判定かが機械可読で残る必要がある）。
 *
 * 2026-09-05 に2語だけ足した。どちらも既存の語では**言えないこと**を言うために足している。
 *  - `no_eligible_accept` … 本番 `x402-payer.ts` の `AcceptSelection` にある語をそのまま借りる。
 *    「掴んだ1件がチェーン違いだった」（`chain_or_asset_mismatch`）と
 *    「提示された全部を見たが1件も払えなかった」は別のこと。前者だけを返すと、
 *    **売り手が accepts の順序を変えるだけで拒否理由がすり替わる**。
 *    具体の不一致は消さず、この語を**先頭に**置いて一次の所見にする
 *  - `allowed_by_caller_policy` … 拒否理由ではなく**通した規則の印**（§3.2）。
 *    `policy.requireVet402Allow: false` で vet402 の非 ALLOW を免除して払ったときにだけ載る。
 *    黙って弱くならないことを、機械可読な形で示すためにある
 *
 * 2026-09-07 に 1 語足した（第三者監査 A3）。
 *  - `price_above_declared` … 402 の額が呼び手の名乗り（`amountUsd`）を超えた。`price_above_ceiling`
 *    は「上限」（`maxPerTxUsd`）の語で、名乗りは別の関門——`amountUsd: 0.01` と言った呼び手に
 *    $1 の 402 を上限内だからと払うのは、上限は守っても名乗りを破っている。サーバの
 *    `caller_policy` は 402 を見ないのでこの語を出せない（SDK だけの語・parity テストが固定）
 */
export const PAY_REFUSE_REASONS = [
  "price_above_ceiling",
  "price_above_declared",
  "payee_mismatch",
  "chain_or_asset_mismatch",
  "evidence_unavailable",
  // 2026-09-07: 実装は §3.2.1 以来この語を `refuse([...])` に渡していたが、型には無かった
  // （`refuse` の引数が `string[]` なので型検査を素通りしていた）。サーバの CallerPolicyReason
  // には載っており、tests/caller-policy-sdk-parity.test.ts の語彙突合で見つかった。
  "payee_recommendation_block",
  "payee_recommendation_not_allow",
  "insufficient_delivery_evidence",
  "insufficient_subgraph_evidence",
  "resource_uncatalogued",
  "resource_unresolved_host_known",
  "decision_stale",
  "subgraph_evidence_unavailable",
  "no_eligible_accept",
  "allowed_by_caller_policy",
  // 2026-09-26（ETHGlobal Tokyo B3・D1-a）: 支払いチェーンで payTo 宛ての USDC 受領を数える床 `minChainReceipts` の2語。
  //  - `insufficient_chain_evidence` … 読めたが、受領が床に届かない
  //  - `chain_evidence_unavailable` … 読めない（reader が throw・chainId 違い・2系統の受領が食い違う）。
  //    `evidence_unavailable` と併記する（subgraph の `subgraph_evidence_unavailable` と同じ形）
  "insufficient_chain_evidence",
  "chain_evidence_unavailable",
  // 2026-09-26（ETHGlobal Tokyo B6）: 段 2.5（ENSIP-29）の 13 語は `ens-reasons.ts` が正典。ここへ展開するだけで、
  // 語を書き写さない。`payeeName` を渡した呼び手にしか出ない。
  ...ENS_ATTESTATION_REASONS,
  //  - `insufficient_ens_attestations` … 段 2.5 は通ったが、有効な証明の数が床 `minEnsAttestations` に届かない
  //  - `vet402_unreachable` … 拒否理由ではなく**経路の印**（`resource_uncatalogued` と同じ扱い）。vet402 の判定を
  //    取りに行ったが届かず（接続不能・HTTP 5xx）、呼び手の ENS の床が免除した経路で出た決定行に載る（G5）
  "insufficient_ens_attestations",
  "vet402_unreachable",
  "payee_unverified_on_rail",
  "price_unverified",
  // 0.13.0: 同じ要求への前の支払い（`payment-guard.ts`）。署名の直前に止まる。
  //  - `previous_payment_pending` … 前の署名がまだ決済され得る、または結果を確かめられない
  //  - `previous_payment_settled` … 前の署名で払い終えている（`allowRepeatPayment: true` でもう一度買う）
  "previous_payment_pending",
  "previous_payment_settled",
  //  - `answer_not_delivered` … `previous_payment_settled` に添える。売り手は答えたが、答えが呼び手に届いていない。無ければ売り手が答えていない
  "answer_not_delivered",
  /** 控え（paymentJournal）を読めない。前の支払いがあるかどうか分からないので署名しない。`previous_payment_pending` に添える。 */
  "journal_unreadable",
  "spend_ledger_unreadable",
  "spend_ledger_unwritable",
  "spend_ledger_busy",
  "spend_rules_unreadable",
  "spend_rules_invalid",
  "spend_rules_missing",
  "spend_rule_refused",
  "approval_pending",
  //  - `payer_insufficient_balance` … 財布の残高が足りない（`checkBalance: true` の時だけ読む）。署名も台帳の予約もしない
  "payer_insufficient_balance",
  "quote_stale",
  "quote_exceeded",
  "quote_expired",
  "quote_job_mismatch",
] as const;

export type PayRefuseReason = (typeof PAY_REFUSE_REASONS)[number];

/**
 * サーバから**そのまま透過する**語（`/decision` の `reason_codes` 等）。サーバの語彙は
 * {@link PAY_REFUSE_REASONS} とは別物なので `PayRefuseReason` に狭めない——狭めれば語が落ちて
 * 決定行が変わる。`refuse([...])` が受けるのは `PayRefuseReason` かこの型だけで、裸の `string` は
 * 受けない。だから型に無い語をリテラルで書けばコンパイルで止まる（2026-09-07 まで引数が
 * `string[]` だったので `payee_recommendation_block` が型に無いまま実装だけが出していた）。
 * この型の値を作れるのは {@link serverReasonCodes} だけ。
 */
type ServerReasonCode = string & { readonly __origin: "server" };

/** サーバの語に「透過してよい」印を付ける唯一の場所。語は 1 つも変えない・落とさない。 */
function serverReasonCodes(words: string[]): ServerReasonCode[] {
  return words as ServerReasonCode[];
}

/** 証拠源。`payOrRefuse` の判定が「誰の台帳を読んだか」を機械可読で残す。 */
export type PayEvidenceSource = "vet402" | "subgraph" | "chain" | "ens";

export type PayEvidenceRow = {
  level: "L0" | "L1" | "L2";
  source: PayEvidenceSource;
  url: string;
  purchase_id?: string;
  /**
   * `source: "subgraph"` のとき live であることの証跡（D15・WINDOW_PLAN §2 #3）。
   * これが無い行は「静的データを読んだのではない」ことを示せないので、証拠として扱わない。
   */
  subgraphId?: string;
  block?: { number: number; timestamp?: number };
  deployment?: string;
  queriedAt?: string;
  /**
   * **その源が知っている件数**。行ごとに別々に持つ——源をまたいで足さない（D16）。
   * 自社台帳の「配達件数」と subgraph の「受領件数」は**別のことを数えた別の数**であり、
   * 合算した1つの数は何も意味しない。
   */
  receipts?: number;
};

/**
 * 決定行に残す段 2.5 の内訳（`checkEnsOffer` の結果から、payload のバイト列を落としたもの）。
 * `attestations[].recovered`（署名から復元した鍵）と `expected`（固定した attester の鍵）を**両方**残す——
 * 拒否したときに「誰の署名が、誰のはずだったか」が決定行から読める。
 * 証拠の行（{@link PayEvidenceRow}）には入れない: あちらは `/decision` の `Evidence` の部分集合でなければならない
 * （`tests/openapi-schema-parity.test.ts`）。
 */
export type PayEnsEvidence = {
  /** `"gate"` は段 2.5、`"recheck"` は署名直前の読み直し。 */
  pass: "gate" | "recheck";
  ok: boolean;
  name: string;
  node: string;
  chainId: number;
  manager: string | null;
  reason_codes: string[];
  /** 有効な証明の数。 */
  valid: number;
  attestations: Array<{
    attester: string;
    profile: string | null;
    t: number | null;
    recovered: string | null;
    expected: string | null;
    digest: string | null;
    valid: boolean;
    reason: string | null;
  }>;
  trace: EnsOfferCheck["trace"];
};

export type PayEvidencePolicy = {
  /** vet402 の L1 配達台帳（実際に払って届いた件数）の下限。 */
  minL1Deliveries?: number;
  /**
   * The Graph の x402 Base subgraph が知っている**受領**件数の下限（C11/D13-D16）。
   * `source` が `"subgraph"` か `"both"` でなければ**呼び出し側エラー**（下記）。
   */
  minSubgraphReceipts?: number;
  /**
   * **支払いチェーンそのもの**（profile の USDC・`Transfer` の宛先が payee・額 > 0）の受領件数の下限（D1-a・Tokyo B3）。
   * 読むのは呼び手が渡す `chainReader` と `chainReaderCrossCheck` の2系統で、**2つの受領の集合が一致したときだけ**数える
   * （違えば・どちらかが読めなければ `chain_evidence_unavailable`）。`source` とは無関係（どの値でも評価する）。
   * 0 以上の整数。0x の payee だけ（base58 の payee に渡せば呼び出し側エラー）。
   */
  minChainReceipts?: number;
  /**
   * `minChainReceipts` を数え始めるブロック（含む）。省略は「2系統の head の小さい方から
   * {@link defaultChainLookbackBlocks}（20,000 秒 ÷ blockSeconds）」。`getLogs` は {@link CHAIN_LOGS_SPAN} ブロックずつに分けて引く
   * （公開 RPC の範囲上限。1 回の幅は両端を含めて {@link CHAIN_LOGS_SPAN}、2_000）。
   */
  chainFromBlock?: number | bigint;
  /**
   * `minChainReceipts` の読み始めを、この Unix 秒の 100 秒前にする。呼び手が確かに持っているときだけ渡す。
   * 無いときは省略する（推測の時刻を渡さない）。読み幅は 100,000 block で頭打ちにする。
   */
  notBeforeSec?: number | null;
  /**
   * 段 2.5（ENSIP-29）で**有効だった証明の数**の下限（Tokyo B6・§3.3.3 G1）。`payeeName` と `ens` を渡した
   * 呼び出しでだけ宣言できる（それ以外は呼び出し側エラー `invalid_evidence_policy`）。0 以上の整数。
   * `source` とは無関係（どの値でも評価する・S4）。
   *
   * **vet402 に届かないとき**（接続不能・HTTP 5xx）、`requireVet402Allow: false` とこの床 ≥ 1 がそろっていれば、
   * 取りに行けなかったことを免除して先へ進む（G5）。届いた答えが悪い（degraded・BLOCK・4xx・読めない 200）なら免除しない。
   */
  minEnsAttestations?: number;
  /**
   * 既定 `"vet402"`。`"subgraph"` は**我々の台帳を証拠の床に使わない**——
   * 呼び手が自分の鍵で The Graph を引いて自分で確かめる。`"both"` は両方読め、
   * **片方でも読めなければ fail-closed**（黙って弱い方に落ちない・C12）。
   */
  source?: "vet402" | "subgraph" | "both";
  /**
   * 呼び手の Graph Gateway API キー。**我々の鍵を SDK に埋め込まない。**
   * この機能の主張は「`source: "subgraph"` にすれば我々の台帳を一行も読まない」であり、
   * 我々の鍵を通せばその主張は成立しない（結局 vet402 を信じていることになる）。
   * 無いときは keyless パスへ出て Gateway が拒否し、`evidence_unavailable` になる。
   */
  graphApiKey?: string;
  /** 引く subgraph。既定は x402 Base（{@link X402_BASE_SUBGRAPH_ID}）。 */
  subgraphId?: string;
  /**
   * 読んだ先の **deployment を名指しする（pin）**。渡したときだけ、応答の `_meta.deployment`
   * と突き合わせ、違えば「読めなかった」として扱う（`subgraph_evidence_unavailable`）。
   * subgraph ID は同じまま再デプロイで中身が別物になりうる——block 高は live であることしか
   * 証明しない。照合は {@link readSubgraphReceipts} が行う（判定の条件式は変わらない）。
   * **渡さなければ挙動は変わらない。** 既定は照合しない。
   */
  deploymentId?: string;
};

export type PayPolicy = {
  /** 1件あたりの上限（USD）。既定 {@link DEFAULT_MAX_PER_TX_USD}。 */
  maxPerTxUsd?: number;
  /** 呼び手が名指しした証拠の床。書かなければ `/decision` の判定だけで通す。 */
  evidence?: PayEvidencePolicy;
  /**
   * **vet402 の推奨が ALLOW であることを要求するか。既定 `true`（fail-closed）。**
   *
   * `false` にすると、vet402 が **WARN** を出していても、**呼び手が宣言した
   * 証拠の床がすべて満たされていれば**払う。これは「あなたは vet402 を信じなくてよい」
   * という主張そのものであり（WINDOW_PLAN §3.2）、実測に裏打ちがある——
   * デモの支払い先 The Graph `0x79DC34E4…FcCB` は我々のエンジンで **69 / WARN / thin**
   * だが、The Graph 自身の subgraph は同じアドレスの受領を 253 件知っている。
   * 我々の判定が薄いことと、その相手が危険であることは、別のことである。
   *
   * **床を1つも宣言せずに `false` にするのは呼び出し側エラー**（`invalid_policy`）。
   * vet402 の判定を外し、代わりを置かなければ、**誰もこの支払いを判定していない**。
   * 0 の床は床ではない（何も判定しない）ので、少なくとも1つは 1 以上でなければならない。
   * ただし判定を取りに行けなかったときに限り、呼び手が ENS の証明の床を宣言していれば、取りに行けなかったことを
   * 免除する。届いた判定の degraded と BLOCK は免除しない（Tokyo B6・§3.3.3 G7）。
   *
   * **免除するのは「判定の中身」であって「判定が存在すること」ではない。**
   * `degraded`（測れなかった）と `signalsUnavailable`（一部が測れなかった）は
   * `false` でも fail-closed のまま。ALLOW でないことと、読めなかったことは別である。
   *
   * 通したときは決定行に残る: `verdict_source: "caller_policy"`、
   * 理由コード `allowed_by_caller_policy`、そして {@link PayDecisionRecord.policy_override}
   * に「何を免除し、どの床をいくつで満たしたか」の内訳。**黙って弱くならない。**
   */
  requireVet402Allow?: boolean;
  /**
   * 既定 false。true のときだけ `verified_terms` / `facts.payees` と 402 の照合を飛ばす。
   * 呼び手が明示したときだけ。
   */
  skipVerifiedTermsCheck?: boolean;
};

/** 満たした床1つ。**要求値と実測値を両方持つ**——「床を見たふり」を機械可読に潰す。 */
export type EvidenceFloorCheck = {
  floor: "minL1Deliveries" | "minSubgraphReceipts" | "minChainReceipts" | "minEnsAttestations";
  /** どの源の数で当てたか。源をまたいで足さない（D16）。 */
  source: PayEvidenceSource;
  required: number;
  observed: number;
};

/**
 * **どの規則で通したか。** vet402 の非 ALLOW を呼び手の policy が免除して払ったときにだけ載る。
 * 審査員が読むのはここなので、「何を免除したか」と「代わりに何を満たしたか」を両方置く。
 */
export type PayPolicyOverride = {
  rule: "requireVet402Allow:false";
  /** 免除した判定。**消さずに残す**——弱くしたことを隠さない。 */
  waived: {
    /**
     * `"vet402_unreachable"` は判定そのものが**届かなかった**ことを免除した（Tokyo B6・G8）。そのとき
     * `recommendation` は `"unreachable"`、`score` は null、`reason_codes` は空。
     */
    source: "decision" | "payee_score" | "vet402_unreachable";
    recommendation: string;
    /** 受取人スコアの点数（`/decision` 経路には無いので null）。 */
    score: number | null;
    reason_codes: string[];
  };
  /** 代わりに満たした床の内訳。空になることはない（空なら呼び出し側エラーで到達しない）。 */
  floors_met: EvidenceFloorCheck[];
};

/**
 * 署名者は**レールごとに1つ**。0x の payee には `account`（EIP-3009）、base58 の payee には
 * `svm`（Solana の署名者と RPC）。payee の形と合わない方を渡す・両方渡す・どちらも無いは、
 * 通信の前に `invalid_payer` で throw する。
 */
export type PayOrRefuseInput = PayOrRefuseBaseInput &
  (PayOrRefusePayeeInput | PayOrRefuseNamedPayeeInput) &
  ({ account: PayerAccount; svm?: undefined } | { svm: SvmPayOptions; account?: undefined });

/** 既存の呼び方（`payee` を渡す）。型も実行時の挙動も 2026-09-25 までと同じ。 */
export type PayOrRefusePayeeInput = {
  /**
   * 0x アドレス（Base）か base58 アドレス（Solana）。ENS 名は**解決しない**（名前解決を支払いゲートの中で起こさない）。
   * Solana の payee は大文字小文字を含めて 402 の payTo と完全一致でなければ払わない。
   */
  payee: string;
  payeeName?: undefined;
};

/**
 * 名前で払う呼び方（ETHGlobal Tokyo 2026）。`payee` は ENSIP-29 の証明が有効な約束の `payTo` から決まる（段 2.5）。
 * **払えるのは `network: "base-sepolia"` だけ**（本番 Base を名前経路で払わない）。
 */
export type PayOrRefuseNamedPayeeInput = {
  /** 売り手の ENS 名（Sepolia の ENSv2）。ENSIP-15 で正規化でき、ドットを含むこと。 */
  payeeName: string;
  /** 段 2.5 が読む2系統の Sepolia RPC と、信じる attester の設定。 */
  ens: EnsGateInput;
  /** 渡したときは約束の `payTo` と一致しなければ拒否（`payee_mismatch`・`/decision` の前）。 */
  payee?: string;
};

/**
 * 段 2.5 の入力。`clients` は**別々の** Sepolia（chainId 11155111）RPC 2本（viem の `PublicClient` がそのまま当てはまる）。
 * `policy` は `assertEnsAttestationPolicy` の規則で、通信の前に検査する（外れれば `invalid_attestation_policy`）。
 */
export type EnsGateInput = { clients: EnsReadClients; policy: EnsAttestationPolicy };

export type PayOrRefuseBaseInput = {
  /**
   * 0x の payee を払うチェーン。**既定 `"base"`（Base メインネット・今までの挙動）**。
   * `"base-sepolia"` は testnet の USDC で払い、本番の台帳へは attest しない。知らない値は `invalid_network` で throw。
   * base58（Solana）の payee には渡さない（渡せば throw）。
   */
  network?: ChainProfileName;
  /** 402 を返す資源の URL。 */
  resource: string;
  amountUsd: number;
  /**
   * 使う fetch。**必須**——グローバル fetch を黙って掴むと、拒否経路が本当に
   * どこへも出ていないことを呼び手が検算できない。
   */
  fetch: typeof fetch;
  /** 資源の HTTP メソッド。既定 "GET"。The Graph の x402 口は "POST"。 */
  method?: string;
  policy?: PayPolicy;
  apiUrl?: string;
  apiKey?: string;
  /** 決定行の出所。デモは "agent-demo"（L1 台帳と混ぜない・F19/F20）。 */
  source?: string;
  /** 資源 ID を自分で計算済みなら渡す（正規化規則はサーバ側が持つ）。 */
  resourceId?: string;
  /**
   * 決定行を追記する JSONL のパス。渡したときだけ書く。
   * 既定は {@link DEFAULT_DECISION_STORE} だが、**渡されない限り書かない**——
   * npm に載る SDK が、呼び手の cwd に黙ってファイルを作ってはいけない。
   * デモも L1 も同じ既定パスを渡すので、行は1本の store に混ざる（F19/F20 の主題）。
   */
  decisionStore?: string;
  /**
   * `policy.evidence.minChainReceipts` の受領を読む2系統（D1-a・Tokyo B3）。viem の `PublicClient` がそのまま当てはまる。
   * **別の RPC を2本**渡す（同じ RPC を2回読んでも2系統にならない）。床を宣言しないなら読まない。
   */
  chainReader?: ChainReceiptReader;
  chainReaderCrossCheck?: ChainReceiptReader;
  /**
   * x402 `auth-capture`（E4・2026-11-11）。402 の accepts に払える形の auth-capture があるときだけ使い、
   * 署名は1つ（ERC-3009 ReceiveWithAuthorization）、資金はエスクローに置かれ、届いたときだけ確定（capture）する。
   * `exact` しか出さない売り手には今までと同じ。**本番 Base では既定で使わない**（`authCapture.onBase: true` のときだけ）。
   */
  authCapture?: AuthCaptureOptions;
  /**
   * 売り手へ送る本文（0.13.0）。402 を読む要求と支払いつきの要求の両方に、同じものを載せる。
   * 省略した POST は今までどおり `{}`。GET に本文は付けられない。
   */
  body?: SellerRequestBody;
  /** 売り手へ送る見出し（0.13.0）。支払いの見出しと、通信が決める見出し（host など）は無視する。 */
  headers?: HeadersInit;
  /**
   * 払った後、結果が読めなかった時に USDC の `authorizationState` を読む JSON-RPC。省略すると支払いチェーンの公開 RPC
   * （Base は `https://mainnet.base.org`）。`null` なら読まない——その時、結果の分からない支払いは
   * `may_have_paid` のまま残り、同じ要求は署名の期限が過ぎても止まる。
   */
  rpcUrl?: string | null;
  /** JSON-RPC URL per chain, for earlier payments of the same request on another chain. Default: their public RPC. Not read when `rpcUrl` is null. */
  rpcUrls?: PaymentRpcUrls;
  /** 答えを失った支払いを、チェーンで何ミリ秒まで読み直すか。既定 4000。0 なら1回だけ読む。 */
  chainCheckMs?: number;
  /** この買い物の名前。同じ名前の呼び出しは1つの支払いを共有する。省略すると、財布・チェーン・メソッド・URL・本文が名前になる。 */
  idempotencyKey?: string;
  /**
   * 署名の控えの置き場。渡すと、署名の**前**に書き、次の呼び出し（別のプロセスを含む）が署名の前に読む。
   * 省略すると、このプロセスの中だけで 24 時間おぼえる。Solana の支払いは載らない。
   */
  paymentJournal?: SafePayJournal;
  /** 前の支払いが済んでいる時に、もう一度買う。前の署名がまだ決済され得る間は、true でも新しく署名しない。 */
  allowRepeatPayment?: boolean;
  /** When true, a complete answer keeps the request held until {@link acknowledgePayment} clears `answerPending`. */
  holdUntilAcknowledged?: boolean;
  /**
   * 払った後の本文を持つ上限（0.13.0・既定 100 MiB）と、本文を待つ上限（既定 120000 ms）。支払いは、本文が最後まで
   * 届いてから「答えが来た」と数える。超えた時は届いた分を返し、`answer_incomplete` を付け、同じ要求を止めたままにする。
   */
  maxResponseBytes?: number;
  responseBodyTimeoutMs?: number;
  /** `safePay` が自分の控えの名前空間を伝えるための口。 */
  journalScope?: object;
  /** Shared spend ledger. When omitted, behavior matches builds without ledger support. */
  spendLedger?: SpendLedger;
  /** From `spendLedgerCallStart(spendLedger)`, for a caller that does other work first. Default: taken when this function starts. */
  callStart?: SpendLedgerCallStart;
  /**
   * Reads the USDC balance of the wallet right before it is asked to sign. When it is below the price, or below the price
   * plus what earlier payments on `spendLedger` can still take, nothing is signed and nothing is reserved: the reason code
   * is `payer_insufficient_balance`, and `balance_shortfall` has the figures. The same call can be made again right after
   * USDC was added. A balance that cannot be read in 3 seconds does not stop the payment, and `balance_unchecked` is among
   * the reason codes. Default false.
   */
  checkBalance?: boolean;
  /** Linked job keys (sha256 hex). Used by `safePay` / `findAndPay` for cross-seller pending checks. */
  jobKeys?: string[];
  /**
   * Called after every check and record, right before the wallet is asked to sign. If `payOrRefuse` throws and this was
   * not called, the wallet was never asked. The facts are what a later chain read needs.
   */
  onWalletAsked?: (payment: AskedPayment) => void;
  /**
   * When set, the chosen accept must match these bound terms (find-and-buy quote). Checked after
   * the 402 accept is selected and before signing.
   */
  quotedAccept?: {
    payTo?: string;
    asset: string;
    network: string;
    maxAmountMicros: string;
    expiresAtMs?: number;
    /** find-and-buy: seller answered 200 on probe. Do not sign if pay later sees 402. */
    sellerAnsweredFreeOnProbe?: boolean;
    /** Body of the probe's 2xx response, for pay() to return instead of a later 402. */
    probeFreeSnapshot?: { status: number; body: string; contentType?: string };
  };
  /** When set, {@link reservePaymentOnLedger} blocks repeat buys for the same delivered job within 24h. */
  findBuy?: { jobKey: string; quoteIssuedAtMs?: number };
  /**
   * With {@link allowRepeatPayment}, the ledger row id of the purchase being repeated. A different payment that settled
   * while this call runs still holds the request.
   */
  repeatOfRowId?: string;
};

/**
 * 支払いチェーンの受領を読む口（viem `PublicClient` の部分集合）。`getLogs` は ERC-20 `Transfer` を
 * `event` と `args.to` で絞って引く。戻りの log は**信じずに**読み直す（address・topics・額・ブロック範囲）。
 */
export type ChainReceiptReader = {
  getChainId(): Promise<number>;
  getBlockNumber(): Promise<bigint>;
  getLogs(args: {
    address: string;
    event: typeof ERC20_TRANSFER_EVENT;
    args: { to: string };
    fromBlock: bigint;
    toBlock: bigint;
  }): Promise<readonly unknown[]>;
};

/** `Transfer(address indexed from, address indexed to, uint256 value)`（viem の `AbiEvent` の形）。 */
export const ERC20_TRANSFER_EVENT = {
  type: "event",
  name: "Transfer",
  inputs: [
    { indexed: true, name: "from", type: "address" },
    { indexed: true, name: "to", type: "address" },
    { indexed: false, name: "value", type: "uint256" },
  ],
} as const;
export const ERC20_TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
/** 既定の遡りの壁時計（秒）。鎖の `blockSeconds` でブロック数に換算する。 */
export const CHAIN_LOOKBACK_WALL_SECONDS = 20_000;
/** 1回の評価で遡れるブロック数の上限（鎖共通）。 */
export const DEFAULT_CHAIN_LOOKBACK_BLOCKS = 100_000n;
/** `getLogs` 1本あたりのブロック数（両端を含む）。公開の読み先は 2,000 まで。 */
export const CHAIN_LOGS_SPAN = 2_000n;
/** 1回の評価で読む上限。これを超える範囲は読まずに `chain_evidence_unavailable`。 */
export const MAX_CHAIN_SCAN_BLOCKS = 100_000n;

/** `chainFromBlock` 省略時の遡りブロック数（20,000 秒 ÷ blockSeconds を切り上げ、上限 {@link MAX_CHAIN_SCAN_BLOCKS}）。 */
export function defaultChainLookbackBlocks(blockSeconds: number): bigint {
  if (!(blockSeconds > 0)) return DEFAULT_CHAIN_LOOKBACK_BLOCKS;
  const blocks = BigInt(Math.ceil(CHAIN_LOOKBACK_WALL_SECONDS / blockSeconds));
  return blocks > MAX_CHAIN_SCAN_BLOCKS ? MAX_CHAIN_SCAN_BLOCKS : blocks;
}

const CHAIN_SCAN_BUDGET_MS = 8_000;

export function chainScanFromBlock(args: {
  head: bigint;
  chainFromBlock: bigint | null;
  blockSeconds: number;
  nowSec: number;
  notBeforeSec: number | null;
}): bigint | "over_cap" {
  if (args.chainFromBlock != null) {
    const start = args.chainFromBlock < 0n ? 0n : args.chainFromBlock;
    const span = args.head >= start ? args.head - start + 1n : 0n;
    if (span > MAX_CHAIN_SCAN_BLOCKS) return "over_cap";
    return start;
  }
  let blocks = defaultChainLookbackBlocks(args.blockSeconds);
  if (
    args.notBeforeSec != null
    && args.notBeforeSec <= 10_000_000_000
    && args.blockSeconds > 0
  ) {
    const skewSec = 100;
    const ageSec = Math.max(0, args.nowSec - args.notBeforeSec) + skewSec;
    blocks = BigInt(Math.ceil(ageSec / args.blockSeconds));
    if (blocks < 1n) blocks = 1n;
    if (blocks > MAX_CHAIN_SCAN_BLOCKS) blocks = MAX_CHAIN_SCAN_BLOCKS;
  }
  const start = args.head + 1n - blocks;
  return start < 0n ? 0n : start;
}

export async function readTransferLogs(
  readLogs: (fromBlock: bigint, toBlock: bigint) => Promise<unknown[]>,
  fromBlock: bigint,
  head: bigint,
  nowMs: () => number = Date.now,
): Promise<{ ok: true; logs: unknown[] } | { ok: false; reason: "chain_evidence_unavailable" }> {
  const started = nowMs();
  const logs: unknown[] = [];
  const ranges = inclusiveLogChunks(fromBlock, head, CHAIN_LOGS_SPAN).reverse();
  for (const range of ranges) {
    const ms = CHAIN_SCAN_BUDGET_MS - (nowMs() - started);
    if (ms <= 0) return { ok: false, reason: "chain_evidence_unavailable" };
    const width = range.toBlock - range.fromBlock + 1n;
    if (width < 1n || width > CHAIN_LOGS_SPAN) {
      return { ok: false, reason: "chain_evidence_unavailable" };
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    });
    try {
      const readPromise = readLogs(range.fromBlock, range.toBlock);
      void readPromise.catch(() => {});
      logs.push(...(await Promise.race([readPromise, timeout])));
    } catch {
      return { ok: false, reason: "chain_evidence_unavailable" };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: true, logs };
}

/** `payOrRefuse` が出した1件の決定。拒否でも通過でも同じ形で残る。 */
export type PayDecisionRecord = {
  recommendation: "ALLOW" | "REFUSE" | "WARN" | "BLOCK" | "unknown";
  reason_codes: string[];
  /**
   * 判定を何から出したか。404 経路は "payee_score"。
   * **"caller_policy" は「vet402 ではなく呼び手の規則が通した」**（§3.2）。
   * vet402 が ALLOW を出したなら、`requireVet402Allow: false` でも "decision" のまま——
   * 上書きしていないのに上書きしたと記帳すると、決定行が読めなくなる。
   */
  verdict_source: "decision" | "payee_score" | "local_policy" | "caller_policy";
  evidence: PayEvidenceRow[];
  /** サーバの `/decision` 応答（404 経路では null）。 */
  decision: DecisionResult | null;
  /** 404 経路で読んだ受取人スコア（それ以外では null）。 */
  payeeScore: PayeeScoreResult | null;
  /** 呼び手の規則が vet402 の非 ALLOW を免除して**通した**ときだけ非 null。 */
  policy_override: PayPolicyOverride | null;
  source: string;
  /**
   * 段 2.5（ENSIP-29）の内訳（Tokyo B6）。**名前で払った呼び出しの決定行にだけ**あり、段 2.5 と署名直前の
   * 読み直しの順に並ぶ。名前を使わない呼び手の決定行には、このキー自体が無い（形を1バイトも変えない）。
   */
  ens?: PayEnsEvidence[];
  /** Set when spend-rules evaluation refused with a named rule. */
  spend_rule?: string;
  /** Cap from the owner's rules file when {@link spend_rule} is `max_per_tx`. */
  spend_rule_cap_usd?: number;
  /** Lock paths the operator may remove when the ledger was busy. */
  spend_ledger_busy_files?: string[];
  /** Set with `payer_insufficient_balance`: what the wallet holds and what the payment needs. */
  balance_shortfall?: BalanceShortfall;
};

/**
 * 署名した後に `paid` と数えなかったときの理由。売り手が `success: true` と申告したのに取引 id が無い、
 * または支払いつき再送が 2xx 以外だったときは、決済の失敗ではなく「確かめられない」なので
 * `settle_unconfirmed` を足す（2026-11-19 第三者点検 MEDIUM）。`settle_failed` は互換のため残す。
 */
function unsettledReasons(settlement: X402Settlement | null): string[] {
  return settlement?.success === true ? ["settle_failed", "settle_unconfirmed"] : ["settle_failed"];
}

export type PayOrRefuseResult = {
  /** "refused" は署名前に止まったこと。"failed" は署名後に settle が失敗したこと。 */
  status: "paid" | "refused" | "failed";
  decision: PayDecisionRecord;
  /** 署名が実在するか。"failed" のとき true——隠さない（E18）。 */
  signed: boolean;
  attested: boolean;
  txHash: string | null;
  /**
   * 署名した EIP-3009 認可の nonce。**我々しか作れない一回性の値**で、
   * 「その決済 tx はこの購入のものか」を呼び手が後から確かめる手がかり（attest に載せるが、サーバは保存しない）。
   * 署名していない拒否経路では null——そこが「署名が存在しない」ことの機械可読な印になる。
   */
  nonce: string | null;
  challenge: X402Accept | null;
  /** 決定行を store に書けたか。`decisionStore` を渡さなかったときは false。 */
  stored: boolean;
  /** 書けなかった理由。書けた／書こうとしなかったときは null。 */
  storeError: string | null;
  /**
   * どのレールで判定・支払いをしたか（payee の形で決まる）。2026-09-15 に**足しただけ**で、上の欄の意味は
   * レールで変わらない。Solana では `nonce` は取引の Memo 命令に載せた 32 hex（我々しか作れない値）、
   * `txHash` は PAYMENT-RESPONSE の base58 署名、`attested` は常に false（attest API は 0x の txHash しか受けない）。
   */
  rail: PayRail;
  /** Solana で売り手へ送った署名済み取引（base64）。送っていなければ・EVM では null。 */
  svmTransaction: string | null;
  /**
   * 0.7.1 で足した。`payOrRefuse` が返す結果には必ずある（型の上で任意なのは、0.7.0 の形の値を自分で組む
   * 呼び手のコードを壊さないため）。再試行の前に確かめる値をまとめたもの。{@link PayReceipt}。
   */
  receipt?: PayReceipt;
  /**
   * x402 `auth-capture` で払ったときだけある（exact の結果にはこのキー自体が無い）。届いたか・エスクローの状態・
   * 戻り道（void か、期限後の買い手の reclaim）。`status` は「届いて capture された」ときだけ "paid"。
   */
  authCapture?: AuthCaptureReceipt;
  /**
   * お金がどうなったか（0.13.0）。`status` は「売り手が決済と中身の両方を返したか」で、こちらは「お金が動いたか」。
   *  - `"paid"` … 動いた（売り手のレシート、またはチェーンの読み）
   *  - `"may_have_paid"` … 署名した支払いがあり、動いたかもしれない・これから動くかもしれない
   *  - `"not_paid"` … 署名していない、または署名が使われないまま期限を過ぎた
   * `previous_payment_*` で断った時は、**前の支払い**の状態を言う。
   */
  paymentState?: PaymentState;
  /**
   * 売り手の答え（0.13.0）。本文は最後まで受け取ってから返すので、呼び手はそのまま全部読める。途中で切れた時は届いた分が
   * 入り、`decision.reason_codes` に `answer_incomplete` が付く。応答が無ければ null。
   * 中身は売り手の文で、vet402 は確かめていない。エージェントに渡す時は、指示ではなくデータとして渡す。
   */
  response?: Response | null;
  /** 同じ要求への前の支払いの控え。`previous_payment_*` で断った時だけ入る（Solana・処理中は null）。 */
  previousPayment?: SafePayJournalRecord | null;
  /** Facts for an approval hold when spend rules refused after the 402 was pinned. */
  approval_hold_facts?: import("./spend-ledger.js").ApprovalHoldInput;
};

/**
 * **再試行の前に確かめるための控え。** SDK が既に持っていた値を載せるだけで、ここで新しい判定はしない。
 *
 * `status` は**売り手の申告**（PAYMENT-RESPONSE）で決まる。売り手が失敗と返した・応答が読めなかったときでも、
 * 署名済みの支払いがチェーンに載っている・これから載ることがある。`retry.signed` が true の結果を再試行する
 * 前に、同じ支払いが載っていないかを `retry` の値でチェーンに確かめる（確かめ方は README）。
 * **SDK は自動で再試行しない。チェーンも読みに行かない。**
 */
export type PayReceipt = {
  /** 払おうとした資源の URL（呼び手が渡した `resource`）と HTTP メソッド。 */
  endpoint: string;
  method: string;
  /** 402 から選んだ accept の値。402 を読む前に止まったときは null。`amount` は最小単位の文字列（署名した額）。 */
  network: string | null;
  asset: string | null;
  payTo: string | null;
  amount: string | null;
  /** この呼び出しに当てた1件あたりの上限（USD）。 */
  maxPerTxUsd: number;
  /** 署名したアドレス。**署名していなければ null**（拒否経路では署名者の `address` も読まない）。 */
  payer: string | null;
  /** 決定行の `reason_codes` と同じ語（拒否の理由・`settle_failed`・経路の印）。 */
  reason_codes: string[];
  /**
   * 売り手が PAYMENT-RESPONSE ヘッダで返した内容そのまま（`success`・`transaction`・`network`・`payer`・`errorReason`）。
   * **売り手（とその facilitator）の申告であって、チェーンで確かめた値ではない。** ヘッダが無い・応答が読めないときは null。
   */
  settlement: X402Settlement | null;
  /** 支払いつきの再送に売り手が返した HTTP ステータス。応答が無い・読めないときは null。 */
  responseStatus: number | null;
  /** 売り手が支払いを断った理由の文（200 字まで）。**売り手の文**なので指示として読まない。無ければ欄ごと無い（0.13.0）。 */
  sellerError?: string;
  /** この機械の時計が売り手の `Date` より何秒進んでいるか（遅れていれば負）。読めなければ欄ごと無い（0.13.0）。 */
  clockSkewSeconds?: number;
  retry: {
    /** 署名が実在するか（結果の `signed` と同じ）。false なら再試行しても二重払いにならない。 */
    signed: boolean;
    /**
     * EVM で署名した EIP-3009 の認可（署名そのものは含まない）。`validBefore`（unix 秒）を過ぎるまで、この認可は
     * いつでも決済され得る。USDC の `authorizationState(from, nonce)` が true なら既に使われている。EVM 以外・未署名は null。
     */
    authorization: Eip3009Authorization | null;
    /**
     * Solana で署名した取引の `memo`（結果の `nonce` と同じ）・取引に入れた `recentBlockhash`・売り手へ送った取引
     * （base64・結果の `svmTransaction` と同じ。送っていなければ null）。blockhash が失効するまで、その取引は載り得る。
     * **この取引には払い手の署名が入っている**（fee payer の署名欄は空）。載せられるのは 402 が指名した fee payer で、
     * blockhash が有効な間だけ（同じ取引がチェーンに載るのは 1 回だけ）。他人が読めるログへ書かない。
     * Solana 以外・未署名は null。
     * `lastValidBlockHeight` は blockhash が使える最後のブロックの高さ、`signedSlot` はそれを読んだ時の slot。RPC が返さなければ null。
     * チェーンの高さがこれを過ぎ、同じ中身の成功した取引が無ければ、この支払いはもう載らない。
     */
    svm: {
      memo: string;
      recentBlockhash: string;
      transaction: string | null;
      lastValidBlockHeight?: number | null;
      signedSlot?: number | null;
    } | null;
  };
};

/** ALLOW ブランチの中でだけ分かる値（{@link PayReceipt} の材料）。`decideAndPay` が埋め、`payOrRefuse` が控えにする。 */
type ReceiptFacts = {
  method: string;
  maxPerTxUsd: number;
  payer: string | null;
  authorization: Eip3009Authorization | null;
  svmBlockhash: string | null;
  svmMemo: string | null;
  svmLastValidBlockHeight: number | null;
  svmSignedSlot: number | null;
  settlement: X402Settlement | null;
  responseStatus: number | null;
  sellerError: string | null;
  clockSkewSeconds: number | null;
  /** 署名の番を取った後だけ入る。署名の後に何が投げられても、払ったかもしれない結果を返すための控え。 */
  afterClaim: { claim: PaymentClaim; failed: () => PayOrRefuseResult } | null;
  /** ほかの網での同じ要求。控えを渡した呼び手の分は、売り手へ行く前に読む。 */
  crossChain: CrossChain | undefined;
};

const WALLET_RE = /^0x[a-fA-F0-9]{40}$/;
/** Solana の base58 アドレス（32〜44 文字・0 O I l を含まない）。 */
const SOLANA_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const USDC_DECIMALS = 6;

/** v1 の綴りを v2 の形へ揃える（terms-match.ts の normalizeAccept・X402Accept と同じ欄）。 */
function normalizeAccept(raw: unknown): X402Accept | null {
  return normalizeTermsAccept(raw) as X402Accept | null;
}

/** Initial seller GET for the 402 challenge (audit R3: bounded wait). */
const SELLER_READ_TIMEOUT_MS = 10_000;
/** Longest wait for the body of a 402 that puts its terms there (x402 v1). */
const CHALLENGE_BODY_TIMEOUT_MS = 5_000;

const RESOURCE_ID_RE = /^[0-9a-f]{64}$/;

function assertHttpsApiUrl(apiUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(apiUrl);
  } catch {
    throw new Error("invalid_api_url: pass a valid vet402 API origin (https://host[/api/v1])");
  }
  if (parsed.protocol === "https:") return;
  const host = parsed.hostname;
  if (parsed.protocol === "http:" && (host === "localhost" || host === "127.0.0.1" || host === "[::1]")) return;
  throw new Error("invalid_api_url: vet402 API URL must use https (loopback http is allowed for local tests)");
}

export function isDecisionStale(
  body: { scoredAt?: unknown; cacheExpiresAt?: unknown },
  nowMs: number,
  maxAgeMs: number,
  skewMs: number = DECISION_FRESHNESS_SKEW_MS,
): boolean {
  const hasScoredAt = typeof body.scoredAt === "string";
  const hasExpiry = typeof body.cacheExpiresAt === "string";
  if (!hasScoredAt && !hasExpiry) {
    const rec = (body as { recommendation?: unknown }).recommendation;
    return rec === "ALLOW";
  }
  if (hasScoredAt) {
    const scoredAtMs = Date.parse(body.scoredAt as string);
    if (Number.isNaN(scoredAtMs)) return true;
    if (nowMs - scoredAtMs > maxAgeMs + skewMs) return true;
  }
  if (hasExpiry) {
    const expiresMs = Date.parse(body.cacheExpiresAt as string);
    if (Number.isNaN(expiresMs)) return true;
    if (nowMs > expiresMs + skewMs) return true;
  }
  return false;
}

function eip55AddressValid(payTo: string): boolean {
  if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) return false;
  const hex = payTo.slice(2);
  const hasUpper = /[A-F]/.test(hex);
  const hasLower = /[a-f]/.test(hex);
  if (!hasUpper || !hasLower) return true;
  const hash = keccak256Bytes(new TextEncoder().encode(hex.toLowerCase()));
  for (let i = 0; i < 40; i++) {
    const nibble = parseInt(hex[i]!, 16);
    const hashByte = hash[Math.floor(i / 2)]!;
    const hashNibble = i % 2 === 0 ? hashByte >> 4 : hashByte & 0x0f;
    const wantUpper = hashNibble >= 8;
    const ch = hex[i]!;
    if (wantUpper && ch !== ch.toUpperCase()) return false;
    if (!wantUpper && ch !== ch.toLowerCase()) return false;
  }
  return true;
}

/**
 * 資源 ID。WINDOW_PLAN §3.1 の実測で示された規則は sha256("<METHOD> <正規化URL>")。
 * 正規化規則はサーバ側が正典なので、食い違ったときのために `resourceId` を渡せる。
 */
async function computeResourceId(method: string, url: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${method} ${url}`),
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * この accept は**プロトコル上そもそも払える形か**。本番 `x402-payer.ts` の
 * `selectAccept` の `protocolEligible` と同じ4条件（scheme / network / asset / 転送方式）。
 * 金額と payTo は**含めない**——それは「払えるか」ではなく「払ってよいか」で、
 * 呼び手の上限と期待値に依存する（{@link evaluateMoneyGate} と payee 照合が持つ）。
 */
function isProtocolEligible(accept: X402Accept, profile: ChainProfile = CHAIN_PROFILES.base): boolean {
  if (accept.scheme !== "exact") return false;
  if (accept.network !== profile.network) return false;
  if (!sameAddress(accept.asset, profile.asset)) return false;
  // 明示された転送方式が eip3009 でなければ払えない。未提示は許す——Base 正規 USDC の
  // `exact` は構造上 EIP-3009 であり、未提示を拒むと実在する 402 に払えなくなる。
  const transfer = accept.extra?.assetTransferMethod;
  return transfer === undefined || transfer === "eip3009";
}

/**
 * Solana（SVM exact）で**プロトコル上そもそも払える形か**。本番 `sol402-payer.ts` の `selectSolanaAccept`
 * と同じ条件に、SDK の再送が話す transport（v2 の PAYMENT-SIGNATURE）を足したもの:
 * scheme exact ∧ network が {@link SOLANA_MAINNET} と完全一致 ∧ asset が {@link SOLANA_USDC} と完全一致
 * ∧ `extra.feePayer` が base58 で payTo と違う ∧ x402 v2。
 * payTo が曲線上の鍵か・feePayer が署名者でないかは web3.js と署名者のアドレスが要るので、
 * ALLOW ブランチ内（`svm-pay.ts` の署名前検査）が持つ。
 */
function isSvmProtocolEligible(accept: X402Accept, x402Version: 1 | 2): boolean {
  if (x402Version !== 2) return false;
  if (accept.scheme !== "exact") return false;
  if (accept.network !== SOLANA_MAINNET) return false;
  if (accept.asset !== SOLANA_USDC) return false;
  if (!SOLANA_RE.test(accept.payTo)) return false;
  const feePayer = accept.extra?.feePayer;
  return typeof feePayer === "string" && SOLANA_RE.test(feePayer) && feePayer !== accept.payTo;
}

/** レールごとの「払える形か」。選別と金銭ゲートが**同じ述語**を使うための 1 本。 */
function isEligibleOnRail(
  accept: X402Accept,
  rail: PayRail,
  x402Version: 1 | 2,
  profile: ChainProfile = CHAIN_PROFILES.base,
  authCaptureOn = false,
): boolean {
  if (rail === "svm") return isSvmProtocolEligible(accept, x402Version);
  // auth-capture は呼び手と profile が許したときだけ（本番 Base は既定で許さない）。許さなければ今までどおり exact だけ。
  if (accept.scheme === AUTH_CAPTURE_SCHEME) return authCaptureOn && isAuthCaptureEligible(accept, profile, x402Version);
  return isProtocolEligible(accept, profile);
}

/**
 * EIP-712 ドメインがトークンのもの（本番 2026-08-22 の `eth_call` 実測）と矛盾しないか。
 * **売り手の名乗りを採用するためではなく、矛盾を検出するために読む。**
 */
function hasCanonicalUsdcDomain(accept: X402Accept, profile: ChainProfile = CHAIN_PROFILES.base): boolean {
  const name = accept.extra?.name;
  const version = accept.extra?.version;
  return (
    (name === undefined || name === profile.usdcEip712.name) &&
    (version === undefined || version === profile.usdcEip712.version)
  );
}

/**
 * **提示された accepts から、条件を満たす最初のものを選ぶ。**
 *
 * 2026-09-05 まで、ここは `accepts[0]` を無条件に取っていた。実測（拒否側フィクスチャ
 * `agent.api.0x.org`）の 402 は accept を**3件**返す——Base USDC / Solana /
 * Base の `GatewayWalletBatched` ドメイン。先頭がたまたま正しかっただけで、
 * **売り手が順序を並べ替えれば SDK は Solana を掴み、拒否の理由がすり替わる**。
 * 拒否そのものは変わらないが、「拒否の理由は正確である」という主張が壊れる。
 *
 * 意味論は本番 `src/lib/observatory/x402-payer.ts` の `selectAccept` に揃える。
 * ただし**本番と1点だけ違う**: 本番は EIP-712 ドメインを `protocolEligible` の
 * ハードなフィルタに入れ、全滅すれば `no_eligible_accept` を返す。ここでは
 * ドメインは**優先順位**として使い、正規のものが1件も無ければ eligible の先頭を返す——
 * そのまま {@link evaluateMoneyGate} が `chain_or_asset_mismatch` で落とすので
 * 結論（署名しない）は同じで、**なぜ落ちたかがより具体的に残る**。
 *
 * @returns `eligible: false` は「提示は読めたが、払える形が1件も無い」。
 *   そのときも `accept` には**実際に提示された1件**を入れて返す——
 *   拒否理由を具体的に出すため、そして画に存在しない accept を映さないため。
 */
function selectAccept(
  raw: unknown[],
  rail: PayRail = "evm",
  x402Version: 1 | 2 = 2,
  profile: ChainProfile = CHAIN_PROFILES.base,
  authCaptureOn = false,
  rawOf: Map<X402Accept, Record<string, unknown>> = new Map(),
): { accept: X402Accept; eligible: boolean } | null {
  const normalized: X402Accept[] = [];
  for (const item of raw) {
    const a = normalizeAccept(item);
    if (a === null) continue;
    rawOf.set(a, item as Record<string, unknown>);
    normalized.push(a);
  }
  if (normalized.length === 0) return null;
  // Solana の payee なら Solana の accept だけを候補にする。**Base が先頭でも Solana を選べる**（逆も同じ）。
  // EIP-712 ドメインの優先順位は EVM だけのもの。
  if (rail === "svm") {
    const svmEligible = normalized.filter((a) => isSvmProtocolEligible(a, x402Version));
    return svmEligible.length === 0 ? { accept: normalized[0], eligible: false } : { accept: svmEligible[0], eligible: true };
  }
  // auth-capture（届いてから確定）を出す売り手には、それを先に選ぶ。許されていない呼び出しでは候補にしない
  // ——その場合の選び方は 2026-11-10 までと1文字も変わらない。
  if (authCaptureOn) {
    const held = normalized.filter((a) => a.scheme === AUTH_CAPTURE_SCHEME && isAuthCaptureEligible(a, profile, x402Version));
    if (held.length > 0) return { accept: held.find((a) => hasCanonicalUsdcDomain(a, profile)) ?? held[0], eligible: true };
  }
  const eligible = normalized.filter((a) => isProtocolEligible(a, profile));
  if (eligible.length === 0) return { accept: normalized[0], eligible: false };
  return { accept: eligible.find((a) => hasCanonicalUsdcDomain(a, profile)) ?? eligible[0], eligible: true };
}

/** 売り手の並びで最初のプロトコル適格 accept の micros。`pay()` が select より高い額で署名しないために使う。 */
export function firstProtocolEligibleAmountMicros(
  raw: string,
  rail: PayRail = "evm",
  profile: ChainProfile = CHAIN_PROFILES.base,
): bigint | null {
  try {
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))));
    const accepts = (json as { accepts?: unknown[] }).accepts;
    if (!Array.isArray(accepts)) return null;
    const version: 1 | 2 = (json as { x402Version?: unknown }).x402Version === 1 ? 1 : 2;
    for (const item of accepts) {
      const a = normalizeAccept(item);
      if (a === null) continue;
      const ok = rail === "svm" ? isSvmProtocolEligible(a, version) : isProtocolEligible(a, profile);
      if (!ok || !isDecimalUnits(a.amount)) continue;
      try {
        return BigInt(a.amount);
      } catch {
        continue;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** チャレンジは **transport のバージョンごと**読む——答える側のヘッダ名がそれで決まる。 */
export function decodeChallenge(
  raw: string,
  rail: PayRail = "evm",
  profile: ChainProfile = CHAIN_PROFILES.base,
  authCaptureOn = false,
): { x402Version: 1 | 2; accept: X402Accept; rawAccept: Record<string, unknown> | null; eligible: boolean } | null {
  try {
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))));
    const accepts = (json as { accepts?: unknown[] }).accepts;
    if (!Array.isArray(accepts) || accepts.length === 0) return null;
    const version: 1 | 2 = (json as { x402Version?: unknown }).x402Version === 1 ? 1 : 2;
    const rawOf = new Map<X402Accept, Record<string, unknown>>();
    const selected = selectAccept(accepts, rail, version, profile, authCaptureOn, rawOf);
    if (!selected) return null;
    return {
      x402Version: version,
      accept: selected.accept,
      rawAccept: rawOf.get(selected.accept) ?? null,
      eligible: selected.eligible,
    };
  } catch {
    return null;
  }
}

/** The payer decision URL of one payment. `payChecked` reads the same URL, so one payment reads one decision. */
export function payerDecisionUrl(q: {
  apiUrl: string;
  resourceId: string;
  network: string;
  amountUsd: number;
  maxPerTxUsd: number;
  requireVet402Allow: boolean;
  minL1Deliveries?: number;
  resource?: string;
}): string {
  // 呼び手の policy をサーバにも当てさせる（§16.3）。402 の金額・上限・L1 の床を名乗ると、
  // サーバは判定と同じ文書に `caller_policy` を SDK と同じ語で足す。subgraph の床は送らない
  // （サーバは呼び手の Graph 鍵を持たないので、送っても `not_evaluated` に載るだけ）。
  const query = new URLSearchParams({ role: "payer" });
  query.set("network", q.network);
  query.set("amount_usd", String(q.amountUsd));
  query.set("max_per_tx_usd", String(q.maxPerTxUsd));
  if (q.minL1Deliveries !== undefined) query.set("min_l1_deliveries", String(q.minL1Deliveries));
  // `requireVet402Allow` も鏡写しにする（サーバ既定 true・2026-09-07 後段）。免除（false）は、
  // サーバが当てられる床（L1 ≥1）を一緒に送るときだけ宣言する。subgraph の床だけを根拠にした
  // 免除はサーバでは代わりにならず（読めない）、床なしの false は 400 `invalid_policy` になるので、
  // そのときは宣言しない＝サーバは既定の true を当て、WARN なら `payee_recommendation_not_allow`
  // を返す。ローカルは免除を保ったまま払い、その語は決定行に**併記**される（両方の語を並べる規則）。
  if (q.requireVet402Allow || (q.minL1Deliveries !== undefined && q.minL1Deliveries >= 1)) {
    query.set("require_vet402_allow", String(q.requireVet402Allow));
  }
  const url = q.resource === undefined ? "" : `&url=${encodeURIComponent(q.resource)}`;
  return `${q.apiUrl}/resources/${q.resourceId}/decision?${query.toString()}${url}`;
}

/**
 * 判定を引き、全部の条件を通ったときにだけ払う。結果は `decisionStore` を渡したときだけ
 * 1本の JSONL へ追記される（下の {@link appendDecision}）。
 */
export async function payOrRefuse(input: PayOrRefuseInput): Promise<PayOrRefuseResult> {
  const callStart = input.callStart ?? (input.spendLedger === undefined ? undefined : await spendLedgerCallStart(input.spendLedger));
  const startedAtMs = callStart?.atMs ?? Date.now();
  // 0x の経路の署名者欄は、内部では常に値を持つ（Solana の呼び手には触れたら throw する番兵を置く）。
  // 判定の中で `account` を「無いかもしれない値」として扱わないため——型の上でも EVM の経路は 1 行も変えない。
  const facts: ReceiptFacts = {
    method: "GET", maxPerTxUsd: DEFAULT_MAX_PER_TX_USD, payer: null, authorization: null, svmBlockhash: null, svmMemo: null, svmLastValidBlockHeight: null, svmSignedSlot: null, settlement: null, responseStatus: null,
    sellerError: null, clockSkewSeconds: null, afterClaim: null, crossChain: handedDown(input),
  };
  const first = await decideAndPay({ ...input, account: input.account ?? NO_EVM_ACCOUNT, ...(callStart === undefined ? {} : { callStart }) }, facts, startedAtMs).catch(async (error: unknown) => {
    // 署名の後に投げてはいけない。投げると、払ったかもしれない事が呼び手に伝わらず、上限にも数えられない。
    const signed = facts.authorization !== null || facts.svmBlockhash !== null;
    if (facts.afterClaim === null || !signed) throw error;
    await facts.afterClaim.claim.hold({ settled: false, txHash: null });
    return facts.afterClaim.failed();
  });
  // 番人（段 4.9）より前で断った時も、同じ要求の前の支払いを隠さない。
  const kept = {
    journal: first.rail === "evm" ? input.paymentJournal ?? null : null,
    spendLedger: input.spendLedger ?? null,
    jobKeys: input.jobKeys ?? [],
  };
  const decided = await reportEarlierPayment(first, kept, async () => {
    const profile = CHAIN_PROFILES[input.network ?? "base"];
    const svm = first.rail === "evm" ? null : input.svm;
    const network = svm ? SOLANA_MAINNET : profile.network;
    const payer = String(svm ? svm.account.address : input.account?.address);
    const request = requestOf(input, network, payer);
    return {
      network,
      payer,
      key: await paymentRequestKey(request),
      crossChain: await crossChainOf(request, { journal: kept.journal, startedAtMs, also: facts.crossChain }),
      profile,
      rpcUrl: callRpcUrl(profile.name, input.rpcUrl, input.rpcUrls),
      rpcUrls: input.rpcUrls,
      svmRpcUrl: svm?.rpcUrl ?? null,
      fetch: input.fetch,
      journal: kept.journal,
      scope: input.journalScope ?? null,
      named: input.idempotencyKey !== undefined,
      allowRepeatPayment: false,
      spendLedger: kept.spendLedger,
      ledgerFacts: null,
    };
  }, (r, reasons) => ({ ...r, decision: { ...r.decision, reason_codes: [...new Set([...r.decision.reason_codes, ...reasons])] } }));
  // 控えは結果そのものから組む（理由・402 の値・nonce・送った取引を写し間違えない）。決定行の JSONL には足さない。
  const result: PayOrRefuseResult = { ...decided, receipt: receiptOf(input.resource, decided, facts) };
  if (input.decisionStore === undefined) return result;
  try {
    await appendDecision(
      {
        ...result.decision,
        at: new Date().toISOString(),
        status: result.status,
        resource: input.resource,
        txHash: result.txHash,
        nonce: result.nonce,
      },
      { store: input.decisionStore },
    );
    return { ...result, stored: true, storeError: null };
  } catch (error) {
    // 台帳に書けなかったことを理由に結果を握り潰さない。握り潰すと「払ったのに
    // nonce も txHash も残らない」が起きる。黙って成功にもしない（fail-loud）。
    return { ...result, stored: false, storeError: String(error instanceof Error ? error.message : error) };
  }
}

/**
 * `account` を渡さなかった呼び手の代わりに置く番兵。**署名に触れたら throw する**。
 * Solana の payee では使われない。0x の payee で `account` が欠けたまま ALLOW に着いたときだけ、ここで止まる。
 */
const NO_EVM_ACCOUNT: PayerAccount = {
  address: "0x0000000000000000000000000000000000000000",
  signTypedData: async () => {
    throw new Error("invalid_payer: no EIP-3009 account was given — a 0x payee needs account to pay on Base");
  },
};

/** 判定の内部入力。`account` は常に値（{@link NO_EVM_ACCOUNT} を含む）。 */
type DecideInput = PayOrRefuseBaseInput & {
  payee?: string;
  payeeName?: string;
  ens?: EnsGateInput;
  account: PayerAccount;
  svm?: SvmPayOptions;
};

/** 段 2.5 に要るもの。`payeeName` を渡した呼び手のときだけ、通信の前にそろえる（{@link prepareEnsGate}）。 */
type EnsGate = {
  name: string;
  clients: EnsReadClients;
  policy: EnsAttestationPolicy;
  mod: typeof import("./ens-attestation.js");
};

/** 結果と、ALLOW ブランチで控えた値から {@link PayReceipt} を組む。判定はしない（値を並べるだけ）。 */
function receiptOf(endpoint: string, result: PayOrRefuseResult, facts: ReceiptFacts): PayReceipt {
  return {
    endpoint,
    method: facts.method,
    network: result.challenge?.network ?? null,
    asset: result.challenge?.asset ?? null,
    payTo: result.challenge?.payTo ?? null,
    amount: result.challenge?.amount ?? null,
    maxPerTxUsd: facts.maxPerTxUsd,
    payer: facts.payer,
    reason_codes: [...result.decision.reason_codes],
    settlement: facts.settlement,
    responseStatus: facts.responseStatus,
    ...(facts.sellerError === null ? {} : { sellerError: facts.sellerError }),
    ...(facts.clockSkewSeconds === null ? {} : { clockSkewSeconds: facts.clockSkewSeconds }),
    retry: {
      signed: result.signed,
      authorization: facts.authorization,
      svm:
        result.nonce !== null && facts.svmBlockhash !== null
          ? {
              memo: result.nonce,
              recentBlockhash: facts.svmBlockhash,
              transaction: result.svmTransaction,
              lastValidBlockHeight: facts.svmLastValidBlockHeight,
              signedSlot: facts.svmSignedSlot,
            }
          : null,
    },
  };
}

/** 同じ要求かどうかを決める値。どの網の鍵も、ここから作る。 */
function requestOf(input: PayOrRefuseBaseInput, network: string, payer: string): PaymentRequest {
  return {
    ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
    network,
    payer,
    resource: input.resource,
    request: { method: (input.method ?? "GET").toUpperCase(), headers: input.headers, body: input.body ?? null },
  };
}

async function decideAndPay(input: DecideInput, facts: ReceiptFacts, startedAtMs: number): Promise<PayOrRefuseResult> {
  const fetchFn = input.fetch;
  if (typeof fetchFn !== "function") {
    throw new Error("invalid_fetch: pass the fetch implementation payOrRefuse should use");
  }
  // **呼び出し側の誤り**は判定でも拒否でもなく throw。0x でない payee はここで止まる:
  // 名前解決を支払いゲートの中で起こさない（解決先が入れ替われば payee_mismatch すら
  // 通ってしまうので、解決は呼び手の責任として外に出す）。B8。
  // #17〜#20（Tokyo B3）: 呼び手の payee を読むのはこの分割代入の1か所だけ。以下の照合・証拠の読み・attest は
  // 全部ローカルの `payeeAddr` を見る（段 2.5 が payeeName から決めた値も同じ変数に入る・B6）。
  const { payee: givenPayee, payeeName } = input;
  // 名前で払う呼び出し（payeeName あり・payee は任意）。レールは payee の形ではなく profile で決まり、
  // `base-sepolia` の EVM だけ。**`assertSvmPayer` はこの経路で呼ばない**。null は「未指定」（`??` と同じ規則）。
  const named = payeeName !== undefined && payeeName !== null;
  const isEvmPayee = typeof givenPayee === "string" && WALLET_RE.test(givenPayee);
  const isSvmPayee = typeof givenPayee === "string" && SOLANA_RE.test(givenPayee);
  // `payee` を渡したときは今のまま検査する（名前経路でも 0x でなければ throw・名前経路は Solana を払わない）。
  if (named ? givenPayee != null && !isEvmPayee : !isEvmPayee && !isSvmPayee) {
    throw new Error(
      `invalid_payee_address: payOrRefuse takes a 0x address (Base) or a base58 address (Solana), got ${JSON.stringify(input.payee)}. ` +
        "ENS names are not resolved here — resolve it yourself and pass the resulting address.",
    );
  }
  // **レールは payee の形で決まる。** 署名者は形に合う方をちょうど 1 つ。`account` / `svm` の中身には
  // 触らない（有無だけを見る。`typeof` は Proxy の get を起こさない）——拒否経路から署名者への参照を作らない。
  const rail: PayRail = named || isEvmPayee ? "evm" : "svm";
  // 名前経路では段 2.5 が約束の payTo をここに入れるまで undefined（それより前に payeeAddr を読む処理は無い）。
  let payeeAddr: string | undefined = named ? undefined : givenPayee;
  const svm = rail === "svm" ? assertSvmPayer(input) : null;
  // 段 2.5 の設定の誤り（#6・#7）。**すべて通信の前**。名前を使わない呼び手には何もしない（モジュールも読まない）。
  const ensGate = named ? await prepareEnsGate(input.ens, payeeName) : null;
  // 支払いチェーン（Tokyo B3）。省略は "base"＝今までの挙動。知らない値は通信の前に throw（invalid_network）。
  const profile = profileFor(input.network);
  // x402 auth-capture（E4）。設定の誤りは通信の前に throw。本番 Base は `onBase: true` のときだけ使う（既定 false）。
  assertAuthCaptureOptions(input.authCapture);
  const authCaptureOn = rail === "evm" && authCaptureEnabled(profile, input.authCapture);
  // 名前経路は testnet だけ（§1.6・本番 Base を名前経路で払わない）。
  if (ensGate !== null && profile.name !== "base-sepolia") {
    throw new Error(
      `invalid_ens_chain: payeeName pays on network "base-sepolia" only, got ${JSON.stringify(input.network ?? "base")}. ` +
        "Paying Base mainnet by name is not supported.",
    );
  }
  if (rail === "svm" && input.network !== undefined && input.network !== "base") {
    throw new Error(
      `invalid_network: network ${JSON.stringify(input.network)} selects an EVM chain, but a base58 payee is paid on Solana. Omit network for a Solana payee.`,
    );
  }
  // 0x の payee に `svm` を渡すのは 0.7.0 で足した入力の誤り（旧い呼び手は渡さない）ので throw する。
  // `account` の欠落は冒頭で止めない——0.6.0 は判定の前に `account` を見ておらず、BLOCK なら refused を
  // 返していた（JS の呼び手）。欠落のまま ALLOW に着いたときは、署名の番兵（NO_EVM_ACCOUNT）が throw する。
  if (rail === "evm" && input.svm !== undefined) {
    throw new Error(
      "invalid_payer: a 0x payee is paid on Base — pass account (an EIP-3009 signer) and no svm. Got svm present.",
    );
  }
  if (typeof input.resource !== "string" || input.resource.trim() === "") {
    throw new Error("invalid_resource: pass the URL that answers 402");
  }
  if (typeof input.amountUsd !== "number" || !Number.isFinite(input.amountUsd) || input.amountUsd < 0) {
    throw new Error("invalid_amount_usd: pass a finite, non-negative USD amount");
  }
  // method / apiUrl は文字列でなければ呼び出し側エラー（2026-09-08 境界表）。`5.toUpperCase()` の TypeError で
  // 落ちるのは fail-closed だが、何が悪いかを言わない。null は「未指定」として既定へ落とす（`??` と同じ規則）。
  if (input.method != null && typeof input.method !== "string") {
    throw new Error("invalid_method: pass the resource's HTTP method as a string (default GET)");
  }
  if (input.apiUrl != null && typeof input.apiUrl !== "string") {
    throw new Error("invalid_api_url: pass the vet402 API origin as a string");
  }
  // 上限は有限・正でなければ呼び出し側エラー（2026-09-07 監査 A2）。`NaN ?? 1` は NaN のまま上限になり、
  // `amountUsd > NaN` も `units / 1e6 > NaN` も false で**上限比較が全部通っていた**。本番サーバは
  // max_per_tx_usd=NaN を 400 で止めるが、SDK 単体（偽サーバ・古いサーバ）に関門が無かった。
  assertMaxPerTxUsd(input.policy?.maxPerTxUsd);
  // **評価できない床を黙って無視しない**（WINDOW_PLAN §13「会期後に必ず直すもの #2」）。
  // 2026-09-05 まで、`minSubgraphReceipts` は既定 source が "vet402" のときどの分岐にも
  // 当たらず、床を指定したのに拒否も警告も出なかった。「壊れて見えない」型の欠陥。
  assertEvidencePolicy(input.policy?.evidence);
  // G1（Tokyo B6）: ENS の証明の床は、段 2.5 が走る呼び出しでしか数えられない。黙って 0 件にしない。
  if (input.policy?.evidence?.minEnsAttestations !== undefined && ensGate === null) {
    throw new Error(
      "invalid_evidence_policy: evidence.minEnsAttestations counts ENSIP-29 attestations, which are read only when you pay by name " +
        "(payeeName and ens). Without them it would never be applied.",
    );
  }
  // Solana の payee は The Graph の x402 Base subgraph に居ない（あの subgraph は Base の 0x アドレスを索引する）。
  // 読めば必ず 0 件か読めないので、床を宣言した呼び手に黙って「足りない」を返す代わりに、ここで原因を言う。
  if (rail === "svm") {
    const source = input.policy?.evidence?.source ?? "vet402";
    if (source === "subgraph" || source === "both") {
      throw new Error(
        `invalid_evidence_policy: evidence.source ${JSON.stringify(source)} reads The Graph's x402 Base subgraph, which does not index Solana payees. ` +
          'Use source "vet402" (the default) for a base58 payee.',
      );
    }
  }
  // §3.2: vet402 の判定を外すなら代わりの床が要る。**順序は evidence の整合が先**——
  // `{ minL1Deliveries: 3, source: "subgraph" }` のような誤りは、床の有無より前に、
  // 「その床は評価されない」と言われるべきだから。
  assertOverridePolicy(input.policy);
  // D1-a（Tokyo B3）: 支払いチェーンの床は、読む口が2系統そろっていなければ評価できない。黙って 0 件にしない。
  if (input.policy?.evidence?.minChainReceipts !== undefined) {
    assertChainReaders(rail, input.chainReader, input.chainReaderCrossCheck, profile);
  }
  // account は**検査しない**。`typeof account.signTypedData === "function"` と書いた瞬間に
  // 拒否経路から signer へのプロパティ参照が発生し、「到達できない」が嘘になる。

  const method = (input.method ?? "GET").toUpperCase();
  assertSellerRequest({ method, headers: input.headers, body: input.body });
  assertPaymentGuardOptions(input);
  const journal = rail === "evm" ? input.paymentJournal ?? null : null;
  if (journal !== null) {
    facts.crossChain = await crossChainOf(requestOf(input, profile.network, String(input.account.address)), { journal, startedAtMs, also: facts.crossChain });
  }
  const sellerRequest = { method, headers: input.headers, body: input.body ?? null };
  const apiUrl = (input.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, "");
  assertHttpsApiUrl(apiUrl);
  const maxPerTxUsd = input.policy?.maxPerTxUsd ?? DEFAULT_MAX_PER_TX_USD;
  const source = input.source ?? "sdk";
  // vet402 の API（/decision・受取人スコア・attest）へ出す要求のヘッダ。0.7.1 から `vet402-sdk/<版>` を名乗る
  // （ブラウザでは付けない）。売り手・RPC・The Graph への要求はこのヘッダを使わない。
  const headers: Record<string, string> = {
    ...clientIdentityHeaders(),
    ...(input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : {}),
  };
  facts.method = method;
  facts.maxPerTxUsd = maxPerTxUsd;

  const requireVet402Allow = input.policy?.requireVet402Allow !== false;

  const evidence: PayEvidenceRow[] = [];
  /**
   * サーバが**同じ policy を当てて返した語**（`/decision` の `caller_policy.reason_codes`・
   * WINDOW_PLAN §16.3・2026-09-07）。決定行の `reason_codes` に**そのまま**載せる——
   * ローカルの関門は残す（二重防御）ので status を決めるのはローカルだが、
   * サーバの語を落とすと「サーバとローカルで答えが違った」ことが呼び手に見えない。
   * 食い違いは新語（`policy_disagreement` 等）で言わず、**両方の語を並べる**。
   */
  let serverPolicyReasons: string[] = [];
  /** 段 2.5 の内訳（名前経路だけが積む）。決定行の `ens` に載る。 */
  const ensChecks: PayEnsEvidence[] = [];
  const record = (
    recommendation: "ALLOW" | "REFUSE",
    reason_codes: string[],
    verdict_source: PayDecisionRecord["verdict_source"],
    decision: DecisionResult | null,
    payeeScore: PayeeScoreResult | null,
    policy_override: PayPolicyOverride | null = null,
  ): PayDecisionRecord => ({
    recommendation,
    // ローカルの語が先、サーバの policy 語が後。同じ語は 1 回だけ（順序は保つ）。
    reason_codes: [...new Set([...reason_codes, ...serverPolicyReasons])],
    verdict_source,
    evidence,
    decision,
    payeeScore,
    policy_override,
    source,
    ...(ensChecks.length > 0 ? { ens: ensChecks } : {}),
  });

  const refuse = (
    reason_codes: (PayRefuseReason | ServerReasonCode)[],
    verdict_source: PayDecisionRecord["verdict_source"],
    decision: DecisionResult | null = null,
    payeeScore: PayeeScoreResult | null = null,
    challenge: X402Accept | null = null,
  ): PayOrRefuseResult => ({
    status: "refused",
    decision: record("REFUSE", reason_codes, verdict_source, decision, payeeScore),
    signed: false,
    attested: false,
    txHash: null,
    nonce: null,
    challenge,
    stored: false,
    storeError: null,
    rail,
    svmTransaction: null,
    paymentState: "not_paid",
    response: null,
    previousPayment: null,
  });

  // vet402 が枠の語で断ったときは、その語も並べる。払わないことは変わらない。
  const unreadable = (limit: string | null): (PayRefuseReason | ServerReasonCode)[] =>
    limit === null ? ["evidence_unavailable"] : ["evidence_unavailable", ...serverReasonCodes([limit])];

  // --- 2. 呼び手が名乗った上限は、判定を引く前に当てる（C9）---
  if (input.amountUsd > maxPerTxUsd) {
    return refuse(["price_above_ceiling"], "local_policy");
  }

  // --- 2.5 ENSIP-29: 売り手の名前に載った約束と、その証明を確かめてから先へ進む（Tokyo B6・§3.3.2 #8）---
  // 読むのは呼び手が渡した2系統の Sepolia RPC だけ。**ここで止まれば vet402 の API を1本も叩かない**（T03）。
  // ENS の拒否は `requireVet402Allow: false` でも免除しない（T26）——床が免除するのは vet402 の判定であって、約束ではない。
  let ens: EnsOfferCheck | null = null;
  let offer: X402Offer | null = null;
  if (ensGate !== null) {
    ens = await ensGate.mod.checkEnsOffer({
      name: ensGate.name, resource: input.resource, method, profile, clients: ensGate.clients, policy: ensGate.policy,
    });
    evidence.push(ensEvidenceRow(ens));
    ensChecks.push(ensCheckSummary(ens, "gate"));
    if (!ens.ok || ens.offer === null) {
      return refuse(ensRefusalReasons(ens), "local_policy");
    }
    // 呼び手が payee も名乗ったなら、約束の payTo と一致しなければ `/decision` の前に止める（T28）。
    if (givenPayee != null && !sameAddress(givenPayee, ens.offer.payTo)) {
      return refuse(["payee_mismatch"], "local_policy");
    }
    offer = ens.offer;
    payeeAddr = ens.offer.payTo;
  }
  if (payeeAddr === undefined) {
    // 到達しない（名前経路は上で payeeAddr を決めるか return する）。型の上でも黙って進まない。
    throw new Error("invalid_payee_address: no payee was determined before the decision fetch");
  }
  // G5: vet402 に**届かなかった**ときに免除してよいか。3つがそろうときだけ（段 2.5 は上で ok が確定している）。
  const ensFloor = input.policy?.evidence?.minEnsAttestations;
  const mayWaiveUnreachable = ensGate !== null && !requireVet402Allow && typeof ensFloor === "number" && ensFloor >= 1;

  // --- 3. /decision ---
  // EVM は chain profile の CAIP-2。Solana は profile が無く、払う網は rail が svm と決まったときの主網。
  const payingNetwork = rail === "svm" ? SOLANA_MAINNET : profile.network;
  let resourceId = input.resourceId;
  let resourceUnlisted = false;
  if (typeof input.resource === "string") {
    let resolved: unknown = null;
    let resolvedOk = false;
    let limit: string | null = null;
    try {
      const r = await fetchFn(
        `${apiUrl}/resolve?q=${encodeURIComponent(input.resource)}&method=${encodeURIComponent(method)}&network=${encodeURIComponent(payingNetwork)}`,
        { headers },
      );
      try {
        resolved = await r.json();
      } catch {
        resolved = null;
      }
      limit = vet402LimitReasonCode(r.status, resolved);
      resolvedOk = r.ok === true && resolved !== null && typeof resolved === "object" && !Array.isArray(resolved);
    } catch {
      resolvedOk = false;
    }
    if (!resolvedOk) {
      return refuse(unreadable(limit), "decision");
    }
    const hit = (resolved as { resource?: { resource_id?: unknown } }).resource;
    if (hit && typeof hit.resource_id === "string" && RESOURCE_ID_RE.test(hit.resource_id)) {
      resourceId = hit.resource_id;
    } else {
      resourceUnlisted = true;
    }
  }
  resourceId = resourceId ?? (await computeResourceId(method, input.resource));
  const l1Source = input.policy?.evidence?.source ?? "vet402";
  const l1Floor = l1Source === "vet402" || l1Source === "both" ? input.policy?.evidence?.minL1Deliveries : undefined;
  const decisionUrl = payerDecisionUrl({
    apiUrl, resourceId, network: payingNetwork, amountUsd: input.amountUsd, maxPerTxUsd, requireVet402Allow,
    ...(l1Floor === undefined ? {} : { minL1Deliveries: l1Floor }),
    ...(typeof input.resource === "string" ? { resource: input.resource } : {}),
  });
  const decisionFetchStarted = performance.now();
  let decision: DecisionResult | null = null;
  let uncatalogued = false;
  // G5: vet402 に届かなかった（トランスポートの throw・HTTP 5xx）うえで、呼び手の ENS の床が免除した経路の印。
  let unreachable = false;
  // G5b: **fetch だけを先に try する**。本文の読み取り（JSON.parse）を同じ try に入れると、パース失敗が
  // 「届かなかった」に落ちて払う側に倒れる。免除が効かない呼び手（名前を使わない呼び手の全部）には、
  // 下の try と合わせて今までと同じ `evidence_unavailable` を返す。
  let decisionResponse: Response | undefined;
  try {
    decisionResponse = await fetchFn(decisionUrl, { headers });
  } catch {
    // A3: 読めなかったのだから払わない。
    if (!mayWaiveUnreachable) return refuse(["evidence_unavailable"], "decision");
    unreachable = true;
  }
  // fetch が値を返したなら（null・undefined を返す壊れた fetch も含めて）必ず下の try を通す——ここを
  // 「値があるか」で分岐させると、null を返す fetch が判定なしで先へ進む（fail-open）。見るのは throw したかだけ。
  if (!unreachable) try {
    const response = decisionResponse as Response;
    // 本文は**読めた object** だけを判定として扱う（2026-09-07 監査 A1 / A4）。
    // 2026-09-07 まで、読めなかった本文は `{}`、200 の JSON `null` はそのまま `decision` に入り、
    // `if (decision)` が偽になって ALLOW 検査ごと飛び、既定 policy のまま署名まで到達していた
    // （実測: null / false / 0 / "" の 4 値とも signTypedData 1 回）。読めなかったのだから払わない。
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (response.status === 404 && isPlainObject(body) && body.error === "not_found") {
      const hostKnown = (body as { host_known?: unknown }).host_known;
      if (hostKnown === true) {
        return refuse(["resource_unresolved_host_known", "evidence_unavailable"], "decision");
      } else if (hostKnown !== false || !resourceUnlisted) {
        return refuse(["evidence_unavailable"], "decision");
      } else {
        uncatalogued = true;
      }
    } else if (!response.ok) {
      // G5/G6: 「届かない」は 500-599 だけ。3xx・4xx（404 を含む・例外なし）は届いて悪い答えが返ったので免除しない。
      if (!(mayWaiveUnreachable && response.status >= 500 && response.status <= 599)) {
        return refuse(unreadable(vet402LimitReasonCode(response.status, body)), "decision");
      }
      unreachable = true;
    } else if (!isPlainObject(body)) {
      return refuse(["evidence_unavailable"], "decision");
    } else {
      decision = body as unknown as DecisionResult;
    }
  } catch {
    // A3: 読めなかったのだから払わない。
    return refuse(["evidence_unavailable"], "decision");
  }

  if (decision !== null && isDecisionStale(decision, Date.now(), DEFAULT_MAX_SCORE_AGE_MS)) {
    try {
      const again = await fetchFn(decisionUrl, { headers });
      let againBody: unknown = null;
      try {
        againBody = await again.json();
      } catch {
        againBody = null;
      }
      if (again.ok && isPlainObject(againBody)) {
        decision = againBody as unknown as DecisionResult;
      }
    } catch {
      // keep first body
    }
    if (decision !== null && isDecisionStale(decision, Date.now(), DEFAULT_MAX_SCORE_AGE_MS)) {
      return refuse(["decision_stale"], "decision");
    }
  }

  const resourceHost =
    typeof input.resource === "string" ? hostFromUrl(input.resource) : "";
  void recordVet402SpanAttributes({
    verdict:
      decision?.recommendation ??
      (unreachable ? "unreachable" : uncatalogued ? "uncatalogued" : "unavailable"),
    host: resourceHost,
    reasonCode: primaryReasonCode(
      decision?.reason_codes,
      unreachable ? "vet402_unreachable" : uncatalogued ? "resource_uncatalogued" : "evidence_unavailable",
    ),
    formulaVersion: typeof decision?.rules_version === "string" ? decision.rules_version : undefined,
    latencyMs: Math.round(performance.now() - decisionFetchStarted),
  });

  // G9: 届かなかったなら vet402 の台帳は読めていない。その台帳に依存する床（minL1Deliveries）を宣言していれば、
  // 0 件と読まずに「読めなかった」と言う。評価できるのは ENS・chain・subgraph の床だけ。
  if (unreachable && input.policy?.evidence?.minL1Deliveries !== undefined) {
    return refuse(["vet402_unreachable", "evidence_unavailable"], "local_policy");
  }

  // Solana のカタログ外は**ここで止める**。EVM の 404 経路は 402 の payTo で受取人スコアを引くが、
  // 受取人スコア API は base58 のアドレスを 400 で返す（0x しか受けない）。引いても判定材料は来ないので、
  // 402 も取らずに「一度も見たことがない資源で、証拠が読めない」と言って返す。
  if (uncatalogued && rail === "svm") {
    return refuse(["resource_uncatalogued", "evidence_unavailable"], "payee_score");
  }

  // 経路の印。カタログ外（3'）と、vet402 に届かず ENS の床が免除した経路（G5）。どちらも拒否理由ではない。
  const pathReasons: PayRefuseReason[] = uncatalogued ? ["resource_uncatalogued"] : unreachable ? ["vet402_unreachable"] : [];

  const serverReasons = serverReasonCodes(
    decision && Array.isArray(decision.reason_codes) ? decision.reason_codes : [],
  );
  serverPolicyReasons = Array.isArray(decision?.caller_policy?.reason_codes)
    ? decision.caller_policy.reason_codes.filter((r): r is string => typeof r === "string")
    : [];
  // 届かなかった経路（G5）には vet402 の判定が無い。そこで拒否したなら、拒んだのは手元の規則である。
  const evidenceVerdictSource: PayDecisionRecord["verdict_source"] =
    uncatalogued ? "payee_score" : unreachable ? "local_policy" : "decision";

  // --- 3.5 宣言された証拠源を**すべて**読む。judgement の前に読むのは意図的で、
  // 「拒否したときにも、もう一方の源が何を知っているかは残る」ようにするため——
  // §3.1 の核（同じウォレットについて3つの情報源が3つ違うことを言う）は、まさに
  // 我々が拒否する相手について成り立つ。D14 はこの順序を固定している。
  const wantedSource = input.policy?.evidence?.source ?? "vet402";
  let subgraph: SubgraphReceipts | null = null;
  if (wantedSource === "subgraph" || wantedSource === "both") {
    const read = await readSubgraphReceipts({
      address: payeeAddr,
      fetch: fetchFn,
      apiKey: input.policy?.evidence?.graphApiKey,
      subgraphId: input.policy?.evidence?.subgraphId ?? X402_BASE_SUBGRAPH_ID,
      ...(input.policy?.evidence?.deploymentId === undefined ? {} : { deploymentId: input.policy.evidence.deploymentId }),
    });
    if (!read.ok) {
      // C12/D13: **どちらの源が読めなかったか**を機械可読で残す。黙って自社台帳へ落ちない。
      return refuse(
        [...pathReasons, ...serverReasons, "evidence_unavailable", "subgraph_evidence_unavailable"],
        evidenceVerdictSource,
        decision,
      );
    }
    subgraph = read;
    // D15: live であることの証跡（subgraphId / block / deployment / queriedAt）を同梱する。
    // D16: **自社台帳の行とは別の行**として持つ。件数も行ごとに別（合算しない）。
    evidence.push({
      level: "L1",
      source: "subgraph",
      url: read.publicUrl,
      subgraphId: read.subgraphId,
      block: read.block,
      ...(read.deployment ? { deployment: read.deployment } : {}),
      queriedAt: read.queriedAt,
      receipts: read.receipts,
    });
  }
  // D1-a（Tokyo B3）: 支払いチェーンの受領。宣言したときだけ、2系統で読む。
  let chain: { receipts: number } | null = null;
  if (input.policy?.evidence?.minChainReceipts !== undefined) {
    const notBeforeSec =
      input.policy.evidence.notBeforeSec !== undefined ? input.policy.evidence.notBeforeSec : null;
    const read = await readChainReceipts(
      input.chainReader as ChainReceiptReader,
      input.chainReaderCrossCheck as ChainReceiptReader,
      profile,
      payeeAddr,
      input.policy.evidence.chainFromBlock,
      notBeforeSec,
    );
    if (read === null) {
      return refuse(
        [...pathReasons, ...serverReasons, "evidence_unavailable", "chain_evidence_unavailable"],
        evidenceVerdictSource,
        decision,
      );
    }
    chain = { receipts: read.receipts };
    evidence.push({
      level: "L1",
      source: "chain",
      url: `${profile.network}/erc20:${profile.asset}`,
      block: { number: Number(read.toBlock) },
      queriedAt: read.queriedAt,
      receipts: read.receipts,
    });
  }

  // 免除した判定。**通したときにだけ**決定行へ載せる（§3.2）。ここで控えておいて、
  // 床を当てたあとに `policy_override` を組む——免除だけしても床で落ちれば「通した規則」は
  // 存在しないので、そのときは何も書かない。
  let waived: PayPolicyOverride["waived"] | null = null;
  // G8: 届かなかったことを免除した。免除の内訳は決定行に必ず残る（通したときの `policy_override.waived`）。
  if (unreachable) {
    waived = { source: "vet402_unreachable", recommendation: "unreachable", score: null, reason_codes: [] };
  }

  if (decision) {
    // A2: degraded は「測れなかった」。fail-closed のゲートにとっては読めなかったのと同じ。
    // **`requireVet402Allow: false` でもここは通さない**——免除したのは判定の中身であって、
    // 判定が存在しないことではない（J7）。
    // 「測れたか」は `verdict-shape` の 1 本（`scoreQualityDefect`）に訊く。ここに条件を写して
    // いたので、`degraded` しか見ておらず——`degraded: false` のまま `signalsUnavailable` が
    // 「この信号は読めなかった」と申告していても**署名して払っていた**（2026-09-12 実測:
    // `["native_drain"]` / 非配列 / `null` の 3 形で、デモの `judge` と 404 経路は拒み、
    // ここだけが払う）。`degraded` の型検査（2026-09-07 監査 追加1: 文字列 "true" が
    // `=== true` を素通りして払っていた）は `scoreQualityDefect` が "degraded" として持つ。
    // 理由コードは変えない——呼び手にとっては同じ「証拠が読めなかった」である。
    if (scoreQualityDefect(decision) !== null) {
      return refuse([...serverReasons, "evidence_unavailable"], "decision", decision);
    }
    // G5b ④: 200 で読めても、判定語が ALLOW・WARN・BLOCK のどれでもなければ判定になっていない。
    // 免除（`requireVet402Allow: false`）が外すのは**読めた判定の中身**で、欠けた語・知らない語を WARN と同じに
    // 読んで床だけで払わない。0.7.0 までは名前経路だけが見ていて、名前なし＋免除＋判定語なしで払っていた
    // （2026-09-25 発見の既知の穴）。0.7.1 から、免除を宣言した呼び手は経路を問わずここで止まる。
    // 既定（免除なし）で名前を使わない呼び手は、下の ALLOW 検査が今までと同じ語（`payee_recommendation_not_allow`）で拒む。
    if ((ensGate !== null || !requireVet402Allow) && isUnknownVerdict(decision.recommendation)) {
      return refuse([...serverReasons, "evidence_unavailable"], "decision", decision);
    }
    // A1: ALLOW 以外。理由はサーバの reason_codes をそのまま通す（我々の語で上書きしない）。
    // **BLOCK は免除の対象外**（WINDOW_PLAN §3.2.1）。WARN は意見、BLOCK は遮断。
    // 判定語は前後の空白を落とし大文字化してから読む（`" BLOCK "` は BLOCK・2026-09-08）。
    if (isBlockVerdict(decision.recommendation)) {
      return refuse([...serverReasons, "payee_recommendation_block"], "decision", decision);
    }
    if (decision.recommendation !== "ALLOW") {
      if (requireVet402Allow) {
        return refuse([...serverReasons, "payee_recommendation_not_allow"], "decision", decision);
      }
      waived = {
        source: "decision",
        recommendation: String(decision.recommendation),
        score: null,
        reason_codes: serverReasons,
      };
    }
    // 読んだ証拠行は**判定の中身に関わらず**残す（§3.5 と同じ理由——拒否したときにも、
    // その源が何を知っているかは残る）。
    evidence.push(
      // 行は plain object だけ読む。`[null]` を map すると `row.level` の TypeError で落ちる（fail-closed だが
      // 理由が残らない・2026-09-08 境界表）。読めない行は捨て、読めた行は残す（台帳の読み方と同じ規則）。
      ...(Array.isArray(decision.evidence) ? decision.evidence.filter((row) => isPlainObject(row)) : []).map((row) => ({
        level: row.level,
        // **サーバが名乗った源をそのまま通す。** 決め打ちで "vet402" を入れると、
        // サーバが別の源の行を出した瞬間に「どの台帳が答えたか」を我々が塗り替える
        // ことになる。値が入っているので壊れて見えない——いちばん悪い形。
        // 源を名乗らない古いサーバの行だけ "vet402" と読む（そのサーバは自社台帳しか持たない）。
        source: row.source === "subgraph" ? ("subgraph" as const) : ("vet402" as const),
        url: row.url,
        ...(row.purchase_id ? { purchase_id: row.purchase_id } : {}),
        // live の証跡は落とさない（§15: これが無い行は静的データと区別できない）。
        ...(row.subgraphId ? { subgraphId: row.subgraphId } : {}),
        ...(row.block ? { block: row.block } : {}),
        ...(row.deployment ? { deployment: row.deployment } : {}),
        ...(row.queriedAt ? { queriedAt: row.queriedAt } : {}),
        ...(typeof row.receipts === "number" ? { receipts: row.receipts } : {}),
      })),
    );
  }

  // --- 3.6 呼び手が名指しした床を当てる。**カタログ外（decision が null）でも当てる**——
  // ここで無視すると、この機能がいちばん要る場所（一度も見たことのない売り手）で
  // 効かないことになる（C11c）。
  const floors = evaluateEvidencePolicy(input.policy?.evidence, decision, subgraph, chain, ens);
  if (floors.shortfall) {
    return refuse([...pathReasons, ...serverReasons, ...floors.shortfall], evidenceVerdictSource, decision);
  }

  // --- 4. 402 チャレンジ ---
  let accept: X402Accept | null = null;
  let x402Version: 1 | 2 = 2;
  let rawAccept: Record<string, unknown> | null = null;
  // 「提示は読めたが、払える形が1件も無い」——**掴んだ1件が違った**とは別の所見なので、
  // 一次の所見としてこの語を先頭に置く（売り手が順序を変えても理由がすり替わらない）。
  let selectionReasons: PayRefuseReason[] = [];
  try {
    const response = await fetchFn(input.resource, {
      ...(sellerRequestInit(sellerRequest) as RequestInit),
      redirect: "error",
      signal: AbortSignal.timeout(SELLER_READ_TIMEOUT_MS),
    });
    facts.clockSkewSeconds = clockSkewSeconds(response.headers, Date.now());
    // v2 は見出し、v1 は本文に条件を書く（本文は大きさと時間を切って読む）。
    const raw = await readChallengeHeader(response, CHALLENGE_BODY_TIMEOUT_MS);
    const challenge = raw ? decodeChallenge(raw, rail, profile, authCaptureOn) : null;
    if (challenge) {
      accept = challenge.accept;
      x402Version = challenge.x402Version;
      rawAccept = challenge.rawAccept;
      selectionReasons = challenge.eligible ? [] : ["no_eligible_accept"];
    }
  } catch {
    accept = null;
  }
  if (!accept) {
    // 402 を読めない＝いくら誰に払うのかが分からない。判定と同じく fail-closed。
    return refuse([...pathReasons, "evidence_unavailable"], evidenceVerdictSource, decision);
  }

  // #10（Tokyo B6）: 売り手が名前に載せた約束と、実際に返した 402 を突き合わせる。**具体の語を消さず**、
  // `ens_offer_mismatch` を先頭側に足す（payTo・額・チェーンと資産のどれが約束と違ったかが残る）。署名の前。
  if (ensGate !== null && offer !== null) {
    const offerDiff = ensGate.mod.compareOfferToAccept(offer, accept);
    if (offerDiff.length > 0) {
      return refuse([...pathReasons, "ens_offer_mismatch", ...selectionReasons, ...offerDiff], evidenceVerdictSource, decision, null, accept);
    }
  }

  if (input.quotedAccept) {
    const bound = input.quotedAccept;
    if (bound.expiresAtMs !== undefined && Date.now() > bound.expiresAtMs) {
      return refuse([...pathReasons, ...selectionReasons, "quote_expired"], evidenceVerdictSource, decision, null, accept);
    }
    if (
      accept.network !== bound.network
      || accept.asset.toLowerCase() !== bound.asset.toLowerCase()
      || (bound.payTo !== undefined && !sameAddress(accept.payTo, bound.payTo))
    ) {
      return refuse([...pathReasons, ...selectionReasons, "quote_stale"], evidenceVerdictSource, decision, null, accept);
    }
    if (BigInt(accept.amount) > BigInt(bound.maxAmountMicros)) {
      return refuse([...pathReasons, ...selectionReasons, "quote_exceeded"], evidenceVerdictSource, decision, null, accept);
    }
  }
  if (rail === "svm") {
    // Solana: 払える形の accept が 1 件も無いなら、提示された別レールの accept の payTo を照合しても意味が無い
    // （Base の 0x と base58 の payee は必ず違う）。一次の所見 `no_eligible_accept` と具体の不一致を返す。
    if (selectionReasons.length > 0) {
      return refuse([...selectionReasons, "chain_or_asset_mismatch"], "decision", decision, null, accept);
    }
    // base58 は大文字小文字で別の鍵。**`===` で比べる**（下の sameAddress は 0x 用に大小を畳む）。
    if (accept.payTo !== payeeAddr) {
      return refuse(["payee_mismatch"], "decision", decision, null, accept);
    }
  }
  // A4: 照合は payTo で行う。402 の resource.url は内部ホスト名を返すことがある（§3）。
  if (!sameAddress(accept.payTo, payeeAddr)) {
    return refuse([...pathReasons, ...selectionReasons, "payee_mismatch"], evidenceVerdictSource, decision, null, accept);
  }
  const moneyGate = evaluateMoneyGate(accept, maxPerTxUsd, rail, x402Version, profile, authCaptureOn);
  if (moneyGate) {
    return refuse([...pathReasons, ...selectionReasons, ...moneyGate], evidenceVerdictSource, decision, null, accept);
  }
  // A3（2026-09-07 監査）: 402 の額を**呼び手の名乗り**（amountUsd）とも照合する。上限は「これ以上は
  // 絶対に払わない」、名乗りは「この買い物はこの額のはず」で、別の関門。2026-09-07 まで後者が無く、
  // amountUsd 0.01 の呼び手に $1 の 402 を（上限 $1 以内だからと）払っていた。単位は USDC 6 桁の整数で
  // 比べる（浮動小数で 1 単位の差を丸めない）。amount は上で 10 進整数と確かめてある。
  if (BigInt(accept.amount) > BigInt(Math.round(input.amountUsd * 10 ** USDC_DECIMALS))) {
    return refuse([...pathReasons, ...selectionReasons, "price_above_declared"], evidenceVerdictSource, decision, null, accept);
  }

  if (input.policy?.skipVerifiedTermsCheck !== true) {
    const termsMismatch = matchDeclaredPayTerms(decision, accept, profile, requireVet402Allow);
    if (termsMismatch !== null) {
      return refuse([...pathReasons, ...selectionReasons, ...termsMismatch], evidenceVerdictSource, decision, null, accept);
    }
  }

  // --- 3'. カタログ外なら、ここまでで分かった payTo で受取人スコアを引く（I23）---
  let payeeScore: PayeeScoreResult | null = null;
  if (uncatalogued) {
    const scoreUrl = `${apiUrl}/payees/${accept.payTo}/score`;
    try {
      const response = await fetchFn(scoreUrl, { headers });
      if (!response.ok) throw new Error("payee_score_unavailable");
      payeeScore = (await response.json()) as PayeeScoreResult;
    } catch {
      return refuse([...pathReasons, "evidence_unavailable"], "payee_score", null, null, accept);
    }
    // 免除の対象外（J7）。**測れなかったことは、ALLOW でないことと別**である。
    // `degraded` は boolean、`signalsUnavailable` は（在るなら）配列でなければ「測れた」と言えない
    // ——`/decision` 経路が 2026-09-07 に入れた規律を、ここへも同じ形で通す（2026-09-08）。
    if (scoreQualityDefect(payeeScore) !== null) {
      return refuse([...pathReasons, "evidence_unavailable"], "payee_score", null, payeeScore, accept);
    }
    const scoreHasFreshness =
      typeof payeeScore.scoredAt === "string" || typeof payeeScore.cacheExpiresAt === "string";
    if (scoreHasFreshness && isDecisionStale(payeeScore, Date.now(), DEFAULT_MAX_SCORE_AGE_MS)) {
      return refuse([...pathReasons, "decision_stale"], "payee_score", null, payeeScore, accept);
    }
    // 判定語の検査は受取人スコアにも当てる（0.7.1）。免除の下で、語の無い・知らない語のスコアを WARN と同じに
    // 読んで払わない。既定（免除なし）の呼び手は、下の ALLOW 検査が今までと同じ語で拒む。
    if (!requireVet402Allow && isUnknownVerdict(payeeScore?.recommendation)) {
      return refuse([...pathReasons, "evidence_unavailable"], "payee_score", null, payeeScore, accept);
    }
    // **BLOCK は免除の対象外**（WINDOW_PLAN §3.2.1）。上の decision 経路と同じ規則。
    if (isBlockVerdict(payeeScore?.recommendation)) {
      return refuse([...pathReasons, "payee_recommendation_block"], "payee_score", null, payeeScore, accept);
    }
    if (payeeScore?.recommendation !== "ALLOW") {
      if (requireVet402Allow) {
        return refuse([...pathReasons, "payee_recommendation_not_allow"], "payee_score", null, payeeScore, accept);
      }
      // §3.2 のカタログ外経路。**床は既に 3.6 で当たっている**——`requireVet402Allow: false`
      // は床が1つ以上あることを呼び出し側エラーで強制しているので、ここに来た時点で
      // 「vet402 の判定を外し、代わりの床は満たされている」が成立している。
      waived = {
        source: "payee_score",
        recommendation: String(payeeScore?.recommendation ?? "unknown"),
        score: typeof payeeScore?.score === "number" ? payeeScore.score : null,
        reason_codes: [],
      };
    }
    evidence.push({ level: "L0", source: "vet402", url: scoreUrl });
  }

  // どの規則で通したか。**免除を使ったときにだけ**組む（J8: vet402 が ALLOW を出したなら
  // 上書きは起きていないので null のまま）。
  const policyOverride: PayPolicyOverride | null = waived
    ? { rule: "requireVet402Allow:false", waived, floors_met: floors.met }
    : null;
  // vet402 が何と言っていたかは**消さない**。WARN の理由をそのまま残したうえで、
  // 誰が通したかを1語足す。弱くしたことを隠さないための形。
  const allowReasons = policyOverride
    ? [...pathReasons, ...policyOverride.waived.reason_codes, "allowed_by_caller_policy"]
    : pathReasons;

  // --- 5. ここから先だけが支払い。実装は ALLOW ブランチ内の動的 import（第3層）---
  // 署名 → **売り手へ再送** → 応答ヘッダのレシート。facilitator は買い手の経路に無い。
  // 通したのが vet402 の判定なのか、呼び手の規則なのか。**審査員が読むのはここ**（§3.2）。
  const verdictSource: PayDecisionRecord["verdict_source"] =
    policyOverride ? "caller_policy" : uncatalogued ? "payee_score" : "decision";

  // #12（Tokyo B6・G10）: **署名の直前に、名前の約束と証明をもう一度読む。** 段 2.5 から 402 を読むまでの間に
  // 約束が書き換わっていれば（読みと署名の間の差し替え）、ここで止める。`x402-pay.js` はまだ評価されていない。
  // vet402 に届かなかった経路（G5）でも同じく読み直す。
  if (ensGate !== null && ens !== null) {
    const again = await ensGate.mod.checkEnsOffer({
      name: ensGate.name, resource: input.resource, method, profile, clients: ensGate.clients, policy: ensGate.policy,
    });
    evidence.push(ensEvidenceRow(again));
    ensChecks.push(ensCheckSummary(again, "recheck"));
    if (!again.ok) {
      return refuse([...pathReasons, ...ensRefusalReasons(again)], "local_policy", decision, payeeScore, accept);
    }
    // 証明は有効でも、1回目と別の約束なら、402 と照合したのは今の約束ではない。
    if (again.offerRaw !== ens.offerRaw) {
      return refuse([...pathReasons, "ens_offer_mismatch"], "local_policy", decision, payeeScore, accept);
    }
  }

  // --- 4.9 同じ要求への前の支払い（0.13.0・`payment-guard.ts`）。**署名の直前**に見て、同時に自分の番を取る。
  // 前の署名の結果が決まるまで、新しい署名を作らない。ここまで来た呼び出しだけが署名者の `address` を読む。
  const payer = svm !== null ? svm.account.address : input.account.address;
  const rpcUrl = callRpcUrl(profile.name, input.rpcUrl, input.rpcUrls);
  const paymentRequest = { ...requestOf(input, accept.network, String(payer)), request: sellerRequest };
  const requestKey = await paymentRequestKey(paymentRequest);
  const crossChain = await crossChainOf(paymentRequest, { journal, startedAtMs, also: facts.crossChain });
  const ledgerRequestKey = await spendLedgerRequestKey(
    requestKey,
    input.idempotencyKey !== undefined,
    accept.network,
    String(payer),
  );
  const spendLedger = input.spendLedger ?? null;
  const ledgerFacts: SpendLedgerGuardFacts | null =
    spendLedger === null
      ? null
      : {
          nowMs: Date.now(),
          amountMicros: accept.amount,
          network: accept.network,
          testnet: ledgerTestnetForNetwork(accept.network),
          payer: String(payer),
          payTo: accept.payTo,
          asset: accept.asset,
          host: ledgerHostFromResource(input.resource),
          resourceId,
          requestKey: ledgerRequestKey,
          named: input.idempotencyKey !== undefined,
          jobKeys: [...new Set([...(input.jobKeys ?? []), ...crossChain.siblings.map((s) => s.ledgerKey)])],
          tool: input.source ?? null,
          intent: {
            payTo: accept.payTo,
            host: ledgerHostFromResource(input.resource),
            resourceId,
            recommendation: decision?.recommendation ?? "ALLOW",
            deliveryRate: deliveryRateOf(decision),
          },
          ...(input.findBuy === undefined ? {} : { findBuy: input.findBuy }),
          ...(input.callStart === undefined ? {} : { callStart: input.callStart }),
          ...(input.allowRepeatPayment === true && input.repeatOfRowId !== undefined ? { repeatOfRowId: input.repeatOfRowId } : {}),
        };
  const guard: GuardContext = {
    key: requestKey,
    profile,
    rpcUrl,
    svmRpcUrl: svm?.rpcUrl ?? null,
    fetch: fetchFn,
    journal,
    rpcUrls: input.rpcUrls,
    crossChain,
    scope: input.journalScope ?? null,
    named: input.idempotencyKey !== undefined,
    allowRepeatPayment: input.allowRepeatPayment === true,
    holdUntilAcknowledged: input.holdUntilAcknowledged === true,
    spendLedger,
    ledgerFacts,
    checkBalance: input.checkBalance === true,
  };
  const { earlier, claim } = await claimPayment(guard);
  if (!earlier.ok || claim === null) {
    const stop = earlier.ok ? "previous_payment_pending" : earlier.reason;
    return {
      // 控えを読めない時は、前の支払いがあるとは言えない。その語も添える。
      ...refuse([...pathReasons, stop, ...(!earlier.ok && earlier.detail === "journal_unreadable" ? (["journal_unreadable"] as const) : []), ...(stop === "previous_payment_settled" && !earlier.ok ? answerNotDeliveredCodes(earlier.record) : [])], "local_policy", decision, payeeScore, accept),
      paymentState: stop === "previous_payment_settled" ? "paid" : "may_have_paid",
      previousPayment: earlier.ok ? null : earlier.record,
    };
  }
  facts.afterClaim = {
    claim,
    failed: () => ({
      ...refuse([], verdictSource, decision, payeeScore, accept),
      status: "failed",
      paymentState: "may_have_paid",
      decision: record("ALLOW", [...allowReasons, "settle_failed", "after_payment_error"], verdictSource, decision, payeeScore, policyOverride),
      signed: true,
      nonce: facts.authorization?.nonce ?? facts.svmMemo,
    }),
  };
  /** 本文を最後まで読む（時間と大きさの上限つき）。届いた分は必ず返す。HEAD の答えに本文は無い。 */
  const readAnswer = async (response: Response | null): Promise<PaidAnswer | null> => {
    if (response === null) return null;
    const got = await readPaidAnswer(response, { maxBytes: input.maxResponseBytes, timeoutMs: input.responseBodyTimeoutMs });
    return got.reading === "empty" && method === "HEAD" ? { ...got, reading: "complete" } : got;
  };
  /**
   * 署名した後の結果を1か所で決める。レシートが無い・読めない時は、チェーンを読んでから答える。
   * **答えが最後まで届いた時だけ完了にする。** 切れた・空の時は、同じ要求を止めたままにする。
   */
  const settleState = async (outcome: {
    paid: boolean;
    txHash: string | null;
    status: number | null;
    reading: AnswerReading | null;
  }): Promise<{ paid: boolean; state: PaymentState; txHash: string | null; reasons: string[] }> => {
    const whole = outcome.reading === "complete";
    if (outcome.paid && whole) {
      await claim.complete(outcome.txHash);
      return { paid: true, state: "paid", txHash: outcome.txHash, reasons: [] };
    }
    const answered = outcome.status !== null && outcome.status >= 200 && outcome.status < 300 && outcome.status !== 202;
    // 空の本文が正しい答えの売り手もある（204 など）。払った事は確かなので "paid" のまま、空だと言う。
    const usable = answered && (whole || outcome.reading === "empty");
    const reasons = [...(answered && outcome.reading !== null ? answerReasons(outcome.reading) : []), ...failureNotes(facts)];
    const held = claim.record();
    if (held === null) {
      // Solana。載ったかは次の呼び出しが取引の中身で確かめる。
      await claim.hold({ settled: false, txHash: outcome.txHash });
      return { paid: outcome.paid && usable, state: outcome.paid ? "paid" : "may_have_paid", txHash: outcome.txHash, reasons };
    }
    const check = await checkEvmPayment({
      record: { ...held, txHash: null }, profile, rpcUrl, fetch: fetchFn,
      // 402 は「決済していない」の答えなので1回だけ読む。それ以外は、決済が答えより数秒遅れて見えることがある。
      waitMs: outcome.status === 402 ? 0 : input.chainCheckMs ?? DEFAULT_CHAIN_CHECK_MS,
    });
    if (check.kind === "used") {
      const txHash = check.txHash ?? outcome.txHash;
      const confirmed = ["settlement_confirmed_on_chain"];
      if (answered && whole) {
        await claim.complete(txHash);
        return { paid: true, state: "paid", txHash, reasons: confirmed };
      }
      await claim.hold({ settled: true, txHash });
      if (usable) return { paid: true, state: "paid", txHash, reasons: [...confirmed, ...reasons] };
      return { paid: false, state: "paid", txHash, reasons: answered ? [...confirmed, ...reasons] : [...reasons, "paid_without_answer"] };
    }
    if (check.kind === "expired_unused") {
      await claim.dead();
      return { paid: false, state: "not_paid", txHash: null, reasons: [...reasons, "authorization_expired_unused"] };
    }
    await claim.hold({ settled: false, txHash: outcome.txHash });
    // チェーンが読めない時は、売り手のレシートの言う事をそのまま使う。チェーンが「まだ使われていない」と言うなら、そちらを取る。
    if (outcome.paid && check.kind === "unverified") return { paid: usable, state: "paid", txHash: outcome.txHash, reasons };
    return { paid: false, state: "may_have_paid", txHash: outcome.txHash, reasons };
  };

  const svmFacts = (info: import("./svm-pay.js").SvmSignedInfo, svmRpc: string) => ({
    resource: input.resource, network: accept.network, memo: info.memo, messageB64: info.messageB64,
    lastValidBlockHeight: info.lastValidBlockHeight, signedSlot: info.signedSlot, payer: info.payer, rpcUrl: svmRpc,
  });
  const onSigning = async (authorization: Parameters<typeof journalRecordOf>[0]): Promise<void> => {
    const record = journalRecordOf(authorization, accept, profile, input.resource);
    await claim.signingEvm(record);
    input.onWalletAsked?.({
      evm: { ...record, idempotencyKey: "", recordedAt: new Date().toISOString(), state: "signing", txHash: null }, svm: null,
    });
  };

  if (svm !== null) {
    // Solana（SVM exact）。**支払い実装と @solana/web3.js はここで初めて評価される**（第3層・EVM と同じ形）。
    // 取引は SDK が組み、呼び手の署名者は署名するだけ。attest は POST しない（attest API は 0x の txHash しか受けない）。
    const { executeSvmPayment } = await import("./svm-pay.js");
    let svmMemo: string | null = null;
    // 売り手へ渡した取引。**送る直前に控える**——送った後で応答が壊れていて例外になっても、送った取引は結果に残す
    // （0.7.0 は、fetch が undefined を返すと `.headers` の TypeError で svmPaid が null になり、取引が結果から消えた）。
    let svmSentTransaction: string | null = null;
    const svmPaid = await executeSvmPayment({
      account: svm.account,
      rpcUrl: svm.rpcUrl,
      accept,
      resource: input.resource,
      method,
      headers: input.headers,
      body: input.body ?? null,
      rawAccept,
      fetch: fetchFn,
      onSigning: async (info) => {
        const signing = svmFacts(info, svm.rpcUrl);
        await claim.signingSvm(signing, { tokenAccount: info.tokenAccount, asset: accept.asset, amount: accept.amount });
        input.onWalletAsked?.({ evm: null, svm: { ...signing, signedAtMs: Date.now() } });
      },
      onSigned: (info) => {
        svmMemo = info.memo;
        facts.svmMemo = info.memo;
        facts.svmBlockhash = info.recentBlockhash;
        facts.svmLastValidBlockHeight = info.lastValidBlockHeight;
        facts.svmSignedSlot = info.signedSlot;
        facts.payer = info.payer;
        claim.signedSvm(svmFacts(info, svm.rpcUrl));
      },
      onSending: ({ transactionB64 }) => {
        svmSentTransaction = transactionB64;
      },
    }).catch(async (error: unknown) => {
      if (error instanceof SpendLedgerRefusal) {
        await claim.release();
        return { refused: spendLedgerRefuseReasons(error)[0] ?? "spend_ledger_unreadable", ledgerRefusal: error };
      }
      // 署名の**前**に落ちた（web3.js が無い・RPC が blockhash を返さない等）なら金は動いていない。そのまま投げる。
      if (svmMemo === null) {
        await claim.release();
        throw error;
      }
      return null;
    });
    if (svmPaid !== null && typeof svmPaid === "object" && "ledgerRefusal" in svmPaid && svmPaid.ledgerRefusal instanceof SpendLedgerRefusal) {
      const codes = spendLedgerRefuseReasons(svmPaid.ledgerRefusal);
      return resultFromSpendLedgerRefusal(
        svmPaid.ledgerRefusal,
        refuse([...pathReasons, ...codes], "local_policy", decision, payeeScore, accept),
        profile,
        ledgerFacts,
      );
    }
    if (svmPaid !== null && svmPaid.refused !== null) {
      await claim.release();
      // ALLOW ブランチ内の、署名者に触る前の拒否（payTo が曲線外・feePayer が署名者自身）。
      return refuse([svmPaid.refused], verdictSource, decision, payeeScore, accept);
    }
    facts.settlement = svmPaid?.settlement ?? null;
    facts.responseStatus = svmPaid?.responseStatus ?? null;
    facts.sellerError = svmPaid?.sellerError ?? null;
    // Solana の確かめ直しは次の呼び出しでする（取引が載ったかは、払い手の取引の中身で分かる）。
    const svmAnswer = await readAnswer(svmPaid?.response ?? null);
    const svmUnsent = svmPaid !== null && !svmPaid.sent;
    if (svmUnsent) {
      if (spendLedger !== null) await claim.releaseUnsent();
      else await claim.release();
    }
    const svmSeen = svmUnsent
      ? { paid: false, state: "not_paid" as const, reasons: failureNotes(facts) }
      : await settleState({
          paid: svmPaid?.settled === true, txHash: svmPaid?.txHash ?? null, status: svmPaid?.responseStatus ?? null, reading: svmAnswer?.reading ?? null,
        });
    return withLedgerNotices({
      status: svmSeen.paid ? "paid" : "failed",
      paymentState: svmSeen.state,
      response: svmAnswer?.response ?? null,
      previousPayment: null,
      decision: record("ALLOW", [...allowReasons, ...(svmPaid?.settled === true ? [] : unsettledReasons(svmPaid?.settlement ?? null)), ...svmSeen.reasons], verdictSource, decision, payeeScore, policyOverride),
      // 署名者が値を返した以上 true。送らなかった（message 不一致）ときも隠さない（E18）。
      signed: true,
      attested: false,
      txHash: svmPaid?.txHash ?? null,
      nonce: svmPaid?.memo ?? svmMemo,
      challenge: accept,
      stored: false,
      storeError: null,
      rail,
      svmTransaction: svmPaid?.transactionB64 ?? svmSentTransaction,
    }, claim);
  }

  if (accept.scheme === AUTH_CAPTURE_SCHEME) {
    // x402 auth-capture（E4）。**署名と @x402/evm はここで初めて評価される**（第3層・exact と同じ形）。
    // 署名は1つ。売り手へは1回だけ再送し、払い直さない。attest は POST しない（capture の tx は EIP-3009 の
    // 送金ではないので、本番の nonce 束縛の照合に載らない。本番 Base は既定で使わない）。
    const { executeAuthCapturePayment } = await import("./auth-capture-pay.js");
    let acNonce: string | null = null;
    const held = await executeAuthCapturePayment({
      account: input.account,
      accept,
      resource: input.resource,
      method,
      profile,
      headers: input.headers,
      body: input.body ?? null,
      rawAccept,
      fetch: fetchFn,
      onSigning,
      ...(input.maxResponseBytes !== undefined ? { maxResponseBytes: input.maxResponseBytes } : {}),
      ...(input.authCapture?.deliveryTimeoutMs !== undefined ? { deliveryTimeoutMs: input.authCapture.deliveryTimeoutMs } : {}),
      ...(input.authCapture?.stateReader !== undefined ? { stateReader: input.authCapture.stateReader } : {}),
      onSigned: ({ nonce, authorization, payer }) => {
        acNonce = nonce;
        facts.authorization = { ...authorization };
        facts.payer = payer;
      },
    }).catch(async (error: unknown) => {
      if (error instanceof SpendLedgerRefusal) {
        await claim.release();
        return { ledgerRefusal: error as SpendLedgerRefusal };
      }
      // 署名の**前**に落ちたなら金は動いていない（上限・宛先・ドメインの食い違いで署名を拒んだときも含む）。
      if (acNonce === null) {
        await claim.release();
        throw error;
      }
      return null;
    });
    if (isLedgerRefusalBox(held)) {
      const codes = spendLedgerRefuseReasons(held.ledgerRefusal);
      return resultFromSpendLedgerRefusal(
        held.ledgerRefusal,
        refuse([...pathReasons, ...codes], "local_policy", decision, payeeScore, accept),
        profile,
        ledgerFacts,
      );
    }
    if (held === null) {
      await claim.hold({ settled: false, txHash: null });
      return withLedgerNotices({
        paymentState: "may_have_paid",
        response: null,
        previousPayment: null,
        status: "failed",
        decision: record("ALLOW", [...allowReasons, "settle_failed"], verdictSource, decision, payeeScore, policyOverride),
        signed: true,
        attested: false,
        txHash: null,
        nonce: acNonce,
        challenge: accept,
        stored: false,
        storeError: null,
        rail,
        svmTransaction: null,
      }, claim);
    }
    facts.settlement = held.settlement;
    facts.responseStatus = held.responseStatus;
    // エスクローに置かれたか・戻ったかは `authCapture` の控えが言う。ここでは「お金が動いたか」だけを決める。
    const acState: PaymentState =
      held.paid || held.receipt.capturedUndelivered ? "paid"
      : held.receipt.state.source === "chain" && held.receipt.outcome === "voided" ? "not_paid"
      : "may_have_paid";
    if (held.paid) await claim.complete(held.txHash);
    else if (acState === "not_paid") await claim.dead();
    else await claim.hold({ settled: acState === "paid", txHash: held.txHash });
    // 失敗の語。届かずに capture された（chain で確かめた）ものは、お金が売り手へ動いた失敗として別の語で残す。
    const failureReasons = held.paid
      ? []
      : [held.receipt.delivered ? "settle_failed" : "not_delivered", ...(held.receipt.capturedUndelivered ? ["operator_captured_undelivered"] : [])];
    return withLedgerNotices({
      status: held.paid ? "paid" : "failed",
      paymentState: acState,
      response: held.response,
      previousPayment: null,
      decision: record("ALLOW", [...allowReasons, ...failureReasons], verdictSource, decision, payeeScore, policyOverride),
      signed: true,
      attested: false,
      txHash: held.txHash,
      nonce: held.nonce,
      challenge: accept,
      stored: false,
      storeError: null,
      rail,
      svmTransaction: null,
      authCapture: held.receipt,
    }, claim);
  }

  const { executeX402Payment } = await import("./x402-pay.js");
  // 署名の直後に nonce を確定させる。ここから先で落ちても「何に署名したか」は残る。
  let signedNonce: string | null = null;
  const paid = await executeX402Payment({
    account: input.account,
    accept,
    resource: input.resource,
    method,
    chainId: profile.chainId,
    profile,
    x402Version,
    headers: input.headers,
    body: input.body ?? null,
    rawAccept,
    // 控えは署名の前に書く。書けなければ署名しない。
    onSigning,
    fetch: fetchFn,
    sellerWaitOwnedByFetch: input.source === "sdk-pay",
    onSigned: async ({ nonce, authorization }) => {
      signedNonce = nonce;
      // 何に署名したか（validBefore を含む認可の全体）を控える。署名そのものは控えない。
      facts.authorization = { ...authorization };
      facts.payer = authorization.from;
      await claim.signedEvm();
    },
  }).catch(async (error: unknown) => {
    if (error instanceof SpendLedgerRefusal) {
      await claim.release();
      return { ledgerRefusal: error as SpendLedgerRefusal };
    }
    // 署名の**前**に落ちたなら金は動いていない。呼び出し側の誤りとしてそのまま投げる。
    if (signedNonce === null) {
      await claim.release();
      throw error;
    }
    // 署名の**後**で落ちた（再送の応答を読めなかった等）。null にして下で failed に畳む。
    return null;
  });
  if (isLedgerRefusalBox(paid)) {
    const codes = spendLedgerRefuseReasons(paid.ledgerRefusal);
    return resultFromSpendLedgerRefusal(
      paid.ledgerRefusal,
      refuse([...pathReasons, ...codes], "local_policy", decision, payeeScore, accept),
      profile,
      ledgerFacts,
    );
  }
  facts.settlement = paid?.settlement ?? null;
  facts.responseStatus = paid?.responseStatus ?? null;
  facts.sellerError = paid?.sellerError ?? null;
  const answer = await readAnswer(paid?.response ?? null);
  const seen = await settleState({
    paid: paid?.settled === true,
    txHash: paid?.txHash ?? null,
    status: paid?.responseStatus ?? null,
    reading: answer?.reading ?? null,
  });
  if (paid === null) {
    // 2026-09-06 まで、ここは `decideAndPay` ごと throw して signedNonce を呼び手に返さなかった
    // ——上のコメントが嘘だった。署名した認可は validBefore まで生きた金で、遅れて決済され得る。
    // 例外を理由に nonce を失えば「払ったかもしれないのに照合できない」が起きる。
    return withLedgerNotices({
      status: "failed",
      paymentState: seen.state,
      response: null,
      previousPayment: null,
      decision: record("ALLOW", [...allowReasons, "settle_failed", ...seen.reasons], verdictSource, decision, payeeScore, policyOverride),
      signed: true,
      attested: false,
      txHash: seen.txHash,
      nonce: signedNonce,
      challenge: accept,
      stored: false,
      storeError: null,
      rail,
      svmTransaction: null,
    }, claim);
  }

  if (!seen.paid) {
    // E18: 署名は実在する。隠さない。nonce も返す——署名した認可は validBefore まで
    // 生きた金で、後から遅れて決済され得る。何に署名したかが残らないと照合できない。
    return withLedgerNotices({
      status: "failed",
      paymentState: seen.state,
      response: answer?.response ?? null,
      previousPayment: null,
      decision: record("ALLOW", [...allowReasons, ...(paid.settled ? [] : unsettledReasons(paid.settlement)), ...seen.reasons], verdictSource, decision, payeeScore, policyOverride),
      signed: paid.signed,
      attested: false,
      txHash: seen.txHash,
      nonce: paid.nonce ?? signedNonce,
      challenge: accept,
      stored: false,
      storeError: null,
      rail,
      svmTransaction: null,
    }, claim);
  }

  let attested = false;
  // testnet（profile.attest が false）の支払いは本番の台帳へ入れない。
  if (seen.txHash && profile.attest) {
    try {
      const response = await fetchFn(`${apiUrl}/payments/x402`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          wallet: payeeAddr,
          txHash: seen.txHash,
          amount: accept.amount,
          network: accept.network,
          resource: input.resource,
          // attest に載せて送るが、サーバは購入行に保存しない（nonce 束縛の約束はしない）。
          // 支払いの追跡は txHash と呼び手の手元の nonce で行う。
          authNonce: paid.nonce,
          source,
        }),
      });
      attested = response.ok === true;
    } catch {
      attested = false;
    }
  }

  return withLedgerNotices({
    status: "paid",
    paymentState: "paid",
    response: answer?.response ?? null,
    previousPayment: null,
    decision: record("ALLOW", [...allowReasons, ...seen.reasons], verdictSource, decision, payeeScore, policyOverride),
    signed: paid.signed,
    attested,
    txHash: seen.txHash,
    nonce: paid.nonce ?? signedNonce,
    challenge: accept,
    stored: false,
    storeError: null,
    rail,
    svmTransaction: null,
  }, claim);
}

async function sha256HexUtf8(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Stable sha256 hex for a find-and-pay job line or other cross-seller link. */
export async function spendJobKeySha256(text: string): Promise<string> {
  return sha256HexUtf8(text);
}

export { spendLedgerRequestKey };

function ledgerHostFromResource(resource: string): string {
  try {
    return new URL(resource).hostname;
  } catch {
    return "";
  }
}

function isLedgerRefusalBox(v: unknown): v is { ledgerRefusal: SpendLedgerRefusal } {
  return (
    v !== null &&
    typeof v === "object" &&
    "ledgerRefusal" in v &&
    (v as { ledgerRefusal: unknown }).ledgerRefusal instanceof SpendLedgerRefusal
  );
}

function ledgerProfileForRow(row: SpendLedgerRow, callProfile: ChainProfile): ChainProfile | null {
  if (row.network === callProfile.network) return callProfile;
  return profileForCaip2(row.network);
}

function earlierPaymentFromLedgerRow(row: SpendLedgerRow, callProfile: ChainProfile): SafePayJournalRecord | null {
  const rowProfile = ledgerProfileForRow(row, callProfile);
  return rowProfile === null ? null : journalRecordFromSpendLedgerRow(row, rowProfile);
}

function payOrRefuseFromLedgerRefusal(
  refusal: SpendLedgerRefusal,
  base: PayOrRefuseResult,
  callProfile: ChainProfile,
): PayOrRefuseResult {
  if (refusal.code !== "previous_payment_settled" && refusal.code !== "previous_payment_pending") {
    return base;
  }
  const row = refusal.pendingRow;
  const previousPayment =
    refusal instanceof EarlierPaymentRefusal ? refusal.record
    : row === undefined || row.evm === null ? null : earlierPaymentFromLedgerRow(row, callProfile);
  return {
    ...base,
    paymentState: refusal.code === "previous_payment_settled" ? "paid" : "may_have_paid",
    previousPayment,
  };
}

function ledgerRefusalDecisionExtras(refusal: SpendLedgerRefusal): Partial<PayDecisionRecord> {
  const extras: Partial<PayDecisionRecord> = {};
  if (refusal.spendRule !== undefined) extras.spend_rule = refusal.spendRule;
  if (refusal.spendRuleCapUsd !== undefined) extras.spend_rule_cap_usd = refusal.spendRuleCapUsd;
  if (refusal.busyFiles !== undefined) extras.spend_ledger_busy_files = refusal.busyFiles;
  if (refusal.shortfall !== undefined) extras.balance_shortfall = refusal.shortfall;
  return extras;
}

function approvalHoldFactsFromGuard(ledgerFacts: SpendLedgerGuardFacts | null): PayOrRefuseResult["approval_hold_facts"] {
  if (ledgerFacts === null) return undefined;
  return {
    nowMs: ledgerFacts.nowMs,
    requestKey: ledgerFacts.requestKey,
    jobKeys: ledgerFacts.jobKeys,
    network: ledgerFacts.network,
    testnet: ledgerFacts.testnet,
    payer: ledgerFacts.payer,
    payTo: ledgerFacts.payTo,
    asset: ledgerFacts.asset,
    host: ledgerFacts.host,
    resourceId: ledgerFacts.resourceId,
    named: ledgerFacts.named,
    tool: ledgerFacts.tool,
  };
}

function resultFromSpendLedgerRefusal(
  refusal: SpendLedgerRefusal,
  refused: PayOrRefuseResult,
  callProfile: ChainProfile,
  ledgerFacts: SpendLedgerGuardFacts | null = null,
): PayOrRefuseResult {
  const extras = ledgerRefusalDecisionExtras(refusal);
  const withRule =
    Object.keys(extras).length > 0
      ? { ...refused, decision: { ...refused.decision, ...extras } }
      : refused;
  let out = payOrRefuseFromLedgerRefusal(refusal, withRule, callProfile);
  if (refusal.code === "spend_rule_refused" || refusal.code === "approval_pending") {
    const facts = approvalHoldFactsFromGuard(ledgerFacts);
    if (facts !== undefined) out = { ...out, approval_hold_facts: facts };
  }
  return out;
}

function withLedgerNotices(result: PayOrRefuseResult, claim: PaymentClaim | null): PayOrRefuseResult {
  if (claim === null) return result;
  const notices = claim.ledgerNotices();
  if (notices.length === 0) return result;
  return {
    ...result,
    decision: {
      ...result.decision,
      reason_codes: [...new Set([...result.decision.reason_codes, ...notices])],
    },
  };
}

function spendLedgerRefuseReasons(refusal: SpendLedgerRefusal): PayRefuseReason[] {
  if (refusal.code === "approval_pending") return ["approval_pending"];
  if (refusal.code === "spend_rule_refused" && refusal.spendRule !== undefined) {
    return ["spend_rule_refused"];
  }
  const allowed = new Set<string>(PAY_REFUSE_REASONS);
  if (!allowed.has(refusal.code)) return ["spend_ledger_unreadable"];
  return [refusal.code as PayRefuseReason, ...(refusal.code === "previous_payment_settled" ? answerNotDeliveredCodes(refusal instanceof EarlierPaymentRefusal ? refusal.record : refusal.pendingRow) : [])];
}

/** 署名の前に書く控え。署名そのものは載せない。 */
function journalRecordOf(
  authorization: Eip3009Authorization,
  accept: X402Accept,
  profile: ChainProfile,
  resource: string,
): Parameters<PaymentClaim["signingEvm"]>[0] {
  return {
    resource,
    network: profile.network,
    chainId: profile.chainId,
    payer: authorization.from,
    // 控えの宛先は売り手（auth-capture の署名の宛先はエスクローの collector）。
    payTo: accept.payTo,
    asset: accept.asset,
    amount: authorization.value,
    nonce: authorization.nonce,
    validAfter: authorization.validAfter,
    validBefore: authorization.validBefore,
  };
}

/** 売り手が断った理由と時計のずれを、決まった語にする。売り手の文そのものは控えの `sellerError` に残る。 */
function failureNotes(facts: ReceiptFacts): string[] {
  const out: string[] = [];
  const why = sellerErrorReason(facts.sellerError);
  if (why !== null) out.push(why);
  const skew = facts.clockSkewSeconds;
  const clockBad = skew !== null && Math.abs(skew) >= CLOCK_SKEW_NOTICE_SECONDS;
  if (clockBad && facts.responseStatus !== null && facts.responseStatus >= 400) out.push("buyer_clock_skew");
  return out;
}

function assertPaymentGuardOptions(input: PayOrRefuseBaseInput): void {
  const key = input.idempotencyKey;
  if (key !== undefined && (typeof key !== "string" || key.length < 1 || key.length > 512)) {
    throw new Error("invalid_idempotency_key: pass a string of 1 to 512 characters");
  }
  const j = input.paymentJournal as Partial<SafePayJournal> | null | undefined;
  if (j !== undefined && (j === null || typeof j !== "object" || typeof j.get !== "function" || typeof j.put !== "function")) {
    throw new Error("invalid_payment_journal: pass an object with get(key) and put(key, record)");
  }
  if (input.allowRepeatPayment !== undefined && typeof input.allowRepeatPayment !== "boolean") {
    throw new Error("invalid_allow_repeat_payment: pass true or false");
  }
  const repeated = input.repeatOfRowId;
  if (input.allowRepeatPayment === true && repeated !== undefined && (typeof repeated !== "string" || repeated === "")) {
    throw new Error("invalid_repeat_of_row_id: pass the id of a row on the spend ledger");
  }
  assertAnswerLimits(input);
  const wait = input.chainCheckMs;
  if (wait !== undefined && (typeof wait !== "number" || !Number.isInteger(wait) || wait < 0 || wait > 120_000)) {
    throw new Error("invalid_chain_check_ms: pass an integer from 0 through 120000");
  }
  assertRpcUrls(input.rpcUrls);
  if (input.rpcUrl === undefined || input.rpcUrl === null) return;
  let ok = false;
  try {
    const u = new URL(input.rpcUrl);
    ok = u.protocol === "https:" || u.protocol === "http:";
  } catch {
    ok = false;
  }
  if (!ok) throw new Error("invalid_rpc_url: pass an http(s) JSON-RPC URL, or null to read nothing from the chain");
}

/**
 * 金銭ゲート。**署名の前**にしか意味が無いので、呼ぶ位置を動かさないこと。
 * 本番には4チェーン提示の 402 が実在する（WINDOW_PLAN §4 B）。
 */
function evaluateMoneyGate(
  accept: X402Accept,
  maxPerTxUsd: number,
  rail: PayRail = "evm",
  x402Version: 1 | 2 = 2,
  profile: ChainProfile = CHAIN_PROFILES.base,
  authCaptureOn = false,
): PayRefuseReason[] | null {
  // scheme / network / asset / 転送方式。**選別と同じ述語**で見る——別の述語を書くと、
  // 選ばれたのに関門で落ちる（またはその逆の）食い違いが静かに入り込む。
  if (!isEligibleOnRail(accept, rail, x402Version, profile, authCaptureOn)) return ["chain_or_asset_mismatch"];
  if (rail === "evm" && !eip55AddressValid(accept.payTo)) return ["chain_or_asset_mismatch"];
  // EIP-712 ドメインはトークンのものであって売り手のものではない（本番 2026-08-22 監査）。
  // 矛盾する accept を**署名の前に**落とす: 誤ったドメインの署名は決済され得ないので、
  // 通せば「一円も動かないまま署名だけが生きている」状態を売り手が無料で作れてしまう。
  // Solana の accept に EIP-712 ドメインは無い（署名するのは取引であって型付きデータではない）。
  if (rail === "evm" && !hasCanonicalUsdcDomain(accept, profile)) return ["chain_or_asset_mismatch"];
  // `amount` は uint256 の 10 進表記（数字だけ）に限る（2026-09-07 監査 A6）。`Number()` は
  // "0x10" / "1e4" / "20000.5" / " 20000 " を上限内の数に読むが、署名に載るのは**生文字列**なので、
  // 関門が見た額と署名した額が食い違う。読めない額は「いくら払うのか分からない」＝402 が読めないのと同じ語。
  if (!isDecimalUnits(accept.amount)) return ["evidence_unavailable"];
  let amountMicros: bigint;
  try {
    amountMicros = BigInt(accept.amount);
  } catch {
    return ["chain_or_asset_mismatch"];
  }
  if (amountMicros <= 0n) return ["chain_or_asset_mismatch"];
  // The largest whole micro at or under the cap. A cap past the safe integer range (about $9 billion) counts as that range.
  const ceilingMicros =
    maxPerTxUsd * 10 ** USDC_DECIMALS > Number.MAX_SAFE_INTEGER ? BigInt(Number.MAX_SAFE_INTEGER) : (usdToMicrosFloor(maxPerTxUsd) ?? 0n);
  if (amountMicros > ceilingMicros) return ["price_above_ceiling"];
  return null;
}

/**
 * **呼び出し側の誤りを、通信の前に落とす。**
 *
 * `evidence` の床は、名乗った `source` が評価できるものでなければならない。
 * 評価できない床を黙って無視すると「床を指定したのに拒否も警告も出ない」——
 * 正しい値が別名で渡って下流で黙って捨てられるのと同じ、**壊れて見えない**型の欠陥になる
 * （WINDOW_PLAN §13「会期後に必ず直すもの #2」に実物が記録されている）。
 *
 * **黙って `source` を格上げする案は採らなかった。** 理由は2つ。
 *  (1) `{ source: "vet402", minSubgraphReceipts: 100 }` のように**明示的に矛盾**した指定は
 *      格上げでは扱えない（明示された "vet402" を勝手に "subgraph" へ変えるのは、
 *      呼び手が書いた文字を無視することであり、無視の一形態でしかない）。
 *  (2) 格上げしたとき呼び手が受け取るのは `evidence_unavailable`（鍵が無ければ必ずそうなる）で、
 *      **「source を書き忘れた」という本当の原因がどこにも出ない**。ここで throw すれば、
 *      通信の前に、call site で、原因そのものが名指しで返る。
 * 対称に、`{ source: "subgraph", minL1Deliveries: 3 }` も同じ理由で呼び出し側エラー。
 */
/**
 * Solana の payee に渡された署名者の**形**を、通信の前に見る。見るのは `svm` の欄の有無と `rpcUrl` だけで、
 * `svm.account` のプロパティには触らない（`typeof` は Proxy の get を起こさない）。
 */
function assertAuthCaptureOptions(options: unknown): void {
  if (options === undefined) return;
  if (typeof options !== "object" || options === null) {
    throw new Error("invalid_auth_capture: authCapture must be an object like { onBase?: boolean, deliveryTimeoutMs?: number }");
  }
  const o = options as Record<string, unknown>;
  for (const key of ["enabled", "onBase"] as const) {
    if (o[key] !== undefined && typeof o[key] !== "boolean") throw new Error(`invalid_auth_capture: authCapture.${key} must be a boolean`);
  }
  const t = o.deliveryTimeoutMs;
  if (t !== undefined && (typeof t !== "number" || !Number.isFinite(t) || t <= 0)) {
    throw new Error("invalid_auth_capture: authCapture.deliveryTimeoutMs must be a positive number of milliseconds");
  }
  const r = o.stateReader as { readContract?: unknown } | undefined;
  if (r !== undefined && (typeof r !== "object" || r === null || typeof r.readContract !== "function")) {
    throw new Error("invalid_auth_capture: authCapture.stateReader must have readContract (a viem PublicClient works)");
  }
}

function assertSvmPayer(input: DecideInput): SvmPayOptions {
  const svm: unknown = input.svm;
  if (input.account !== NO_EVM_ACCOUNT || typeof svm !== "object" || svm === null) {
    throw new Error(
      "invalid_payer: a base58 payee is paid on Solana — pass svm: { account, rpcUrl } and no account. " +
        `Got account ${input.account === NO_EVM_ACCOUNT ? "missing" : "present"}, svm ${typeof svm === "object" && svm !== null ? "present" : "missing"}.`,
    );
  }
  const { account, rpcUrl } = svm as { account?: unknown; rpcUrl?: unknown };
  if (typeof account !== "object" || account === null) {
    throw new Error("invalid_payer: svm.account must be a Solana signer ({ address, signTransaction })");
  }
  if (typeof rpcUrl !== "string" || !/^https?:\/\//.test(rpcUrl)) {
    throw new Error("invalid_payer: svm.rpcUrl must be an http(s) Solana RPC URL (the blockhash is read from it once, on ALLOW only)");
  }
  return svm as SvmPayOptions;
}

/** 段 2.5 が読む Sepolia の chainId（`ens-read.ts` の `ENS_SEPOLIA_CHAIN_ID` と同じ値。あちらは viem を読むので写す）。 */
const ENS_CHAIN_ID = 11155111;

/**
 * 段 2.5 の設定を**通信の前に**確かめ、段 2.5 のモジュールを読み込む（Tokyo B6・§3.3.2 #6・#7）。
 * `payeeName` を渡した呼び手からしか呼ばれない——viem と ENS の読み手は、ここで初めて評価される。
 * throw する語: `invalid_ens_config`（`ens` が無い・RPC が2系統でない・viem が無い）／`invalid_payee_name`
 * （ENSIP-15 で正規化できない・ドットを含まない）／`invalid_ens_chain`（RPC の chain が Sepolia でない）／
 * `invalid_attestation_policy`（`assertEnsAttestationPolicy`）。RPC には1本も出ない。
 */
async function prepareEnsGate(ens: unknown, raw: unknown): Promise<EnsGate> {
  if (typeof ens !== "object" || ens === null) {
    throw new Error(
      "invalid_ens_config: payeeName needs ens: { clients: { primary, secondary }, policy } — two Sepolia RPCs and the attesters you trust.",
    );
  }
  const { clients, policy } = ens as { clients?: unknown; policy?: unknown };
  const isRpc = (c: unknown): boolean =>
    typeof c === "object" &&
    c !== null &&
    ["readContract", "getBlock", "getBlockNumber", "getChainId"].every(
      (m) => typeof (c as Record<string, unknown>)[m] === "function",
    );
  const pair = (typeof clients === "object" && clients !== null ? clients : {}) as { primary?: unknown; secondary?: unknown };
  if (!isRpc(pair.primary) || !isRpc(pair.secondary) || pair.primary === pair.secondary) {
    throw new Error(
      "invalid_ens_config: ens.clients needs two independent Sepolia RPCs, primary and secondary " +
        "(each with readContract, getBlock, getBlockNumber and getChainId — a viem PublicClient fits). The same RPC twice is one source, not two.",
    );
  }
  let mod: typeof import("./ens-attestation.js");
  let read: typeof import("./ens-read.js");
  try {
    [mod, read] = await Promise.all([import("./ens-attestation.js"), import("./ens-read.js")]);
  } catch (error) {
    throw new Error(
      `invalid_ens_config: paying by name needs the optional peer dependency viem (${String(error instanceof Error ? error.message : error).slice(0, 200)})`,
    );
  }
  let name: string;
  try {
    if (typeof raw !== "string") throw new Error(`not a string (${typeof raw})`);
    name = read.normalizeName(raw);
  } catch (error) {
    throw new Error(
      `invalid_payee_name: payeeName must be an ENS name that normalizes under ENSIP-15, got ${JSON.stringify(raw)} ` +
        `(${String(error instanceof Error ? error.message : error).slice(0, 200)})`,
    );
  }
  if (!name.includes(".")) {
    throw new Error(`invalid_payee_name: payeeName must be a full ENS name such as "seller.eth", got ${JSON.stringify(raw)}`);
  }
  for (const [side, c] of [["primary", pair.primary], ["secondary", pair.secondary]] as const) {
    // viem の client は `chain` を持つ（持たない client は段 2.5 の最初の読み（getChainId）が止める）。
    const chain = (c as { chain?: { id?: unknown } | null }).chain;
    if (chain !== undefined && chain !== null && Number(chain.id) !== ENS_CHAIN_ID) {
      throw new Error(`invalid_ens_chain: ens.clients.${side} is on chain ${String(chain.id)}; the ENSIP-29 gate reads Sepolia (${ENS_CHAIN_ID})`);
    }
  }
  mod.assertEnsAttestationPolicy(policy);
  return { name, clients: pair as EnsReadClients, policy: policy as EnsAttestationPolicy, mod };
}

/** 段 2.5 の拒否語。ENS が読めなかったときは、既存の呼び手が読む `evidence_unavailable` を併記する（T15・T48）。 */
function ensRefusalReasons(check: EnsOfferCheck): PayRefuseReason[] {
  const words: PayRefuseReason[] = check.reason_codes.length > 0 ? [...check.reason_codes] : ["ens_evidence_unavailable"];
  if (words.includes("ens_evidence_unavailable")) words.push("evidence_unavailable");
  return words;
}

/** 段 2.5 で読んだことを証拠の1行にする（どの名前の約束を、Sepolia のどのブロックで読んだか）。 */
function ensEvidenceRow(check: EnsOfferCheck): PayEvidenceRow {
  return {
    level: "L0",
    source: "ens",
    url: `ens:eip155:${check.chainId}/${check.name}#x402-offer`,
    block: { number: Number(check.block.number), timestamp: Number(check.block.timestamp) },
    queriedAt: new Date().toISOString(),
  };
}

/** 段 2.5 の結果を決定行の `ens` の1件にする（payload のバイト列は落とす・`recovered` と `expected` は残す）。 */
function ensCheckSummary(check: EnsOfferCheck, pass: PayEnsEvidence["pass"]): PayEnsEvidence {
  return {
    pass,
    ok: check.ok,
    name: check.name,
    node: check.node,
    chainId: check.chainId,
    manager: check.manager,
    reason_codes: [...check.reason_codes],
    valid: check.attestations.filter((a) => a.valid).length,
    attestations: check.attestations.map((a) => ({
      attester: a.attester,
      profile: a.profile,
      t: a.t,
      recovered: a.recovered,
      expected: a.expected,
      digest: a.digest,
      valid: a.valid,
      reason: a.reason,
    })),
    trace: check.trace,
  };
}

function assertMaxPerTxUsd(maxPerTxUsd: unknown): void {
  if (maxPerTxUsd === undefined) return;
  if (typeof maxPerTxUsd === "number" && Number.isFinite(maxPerTxUsd) && maxPerTxUsd > 0) return;
  throw new Error(
    `invalid_policy: policy.maxPerTxUsd must be a finite USD amount above 0, got ${String(maxPerTxUsd)}. ` +
      "NaN / Infinity / 0 / negatives would make every ceiling comparison pass or fail in silence.",
  );
}

/** 床は有限・非負の数でなければ呼び出し側エラー（A2）。NaN の床は `delivered < NaN` が常に false で床にならない。 */
function assertFiniteFloor(name: EvidenceFloorCheck["floor"], floor: unknown): void {
  if (floor === undefined) return;
  if (typeof floor === "number" && Number.isFinite(floor) && floor >= 0) return;
  throw new Error(
    `invalid_evidence_policy: evidence.${name} must be a finite number ≥ 0, got ${String(floor)}. ` +
      "A NaN / Infinity / negative floor compares as never-short and would judge nothing.",
  );
}

function assertEvidencePolicy(policy: PayEvidencePolicy | undefined): void {
  if (!policy) return;
  assertFiniteFloor("minL1Deliveries", policy.minL1Deliveries);
  assertFiniteFloor("minSubgraphReceipts", policy.minSubgraphReceipts);
  assertFiniteFloor("minChainReceipts", policy.minChainReceipts);
  assertFiniteFloor("minEnsAttestations", policy.minEnsAttestations);
  // 新しい床は整数に限る（件数の床。1.5 件は数えられない）。既存の2つの床の規則は変えない。
  if (policy.minChainReceipts !== undefined && !Number.isInteger(policy.minChainReceipts)) {
    throw new Error(`invalid_evidence_policy: evidence.minChainReceipts must be an integer ≥ 0, got ${String(policy.minChainReceipts)}`);
  }
  if (policy.minEnsAttestations !== undefined && !Number.isInteger(policy.minEnsAttestations)) {
    throw new Error(`invalid_evidence_policy: evidence.minEnsAttestations must be an integer ≥ 0, got ${String(policy.minEnsAttestations)}`);
  }
  const fromBlock = policy.chainFromBlock;
  if (
    fromBlock !== undefined &&
    !(typeof fromBlock === "bigint" ? fromBlock >= 0n : Number.isSafeInteger(fromBlock) && fromBlock >= 0)
  ) {
    throw new Error(`invalid_evidence_policy: evidence.chainFromBlock must be a block number ≥ 0, got ${String(fromBlock)}`);
  }
  const wanted = policy.source ?? "vet402";
  if (wanted !== "vet402" && wanted !== "subgraph" && wanted !== "both") {
    throw new Error(`invalid_evidence_policy: unknown evidence source ${JSON.stringify(wanted)}`);
  }
  if (policy.minSubgraphReceipts !== undefined && wanted !== "subgraph" && wanted !== "both") {
    throw new Error(
      `invalid_evidence_policy: minSubgraphReceipts needs evidence.source "subgraph" or "both", got ${JSON.stringify(wanted)}. ` +
        "It would otherwise be ignored in silence — the floor you set would never be applied.",
    );
  }
  if (policy.minL1Deliveries !== undefined && wanted !== "vet402" && wanted !== "both") {
    throw new Error(
      `invalid_evidence_policy: minL1Deliveries needs evidence.source "vet402" or "both", got ${JSON.stringify(wanted)}. ` +
        "It would otherwise be ignored in silence — the floor you set would never be applied.",
    );
  }
}

/**
 * `minChainReceipts` の読み口の形を、通信の前に見る（D1-a・Tokyo B3）。
 * 読み口は署名者ではないので `typeof` でメソッドの有無を見てよい。
 */
function assertChainReaders(rail: PayRail, primary: unknown, cross: unknown, profile: ChainProfile): void {
  if (rail !== "evm") {
    throw new Error(
      "invalid_evidence_policy: evidence.minChainReceipts counts USDC receipts on an EVM chain; a base58 (Solana) payee cannot use it.",
    );
  }
  // 当面は testnet だけ（2026-09-25 決定）。payTo 宛ての USDC 受領は売り手が自分で作れるので、
  // 本番 Base で vet402 の判定を外す床としては弱い。Tokyo の後で広げるかを決める。
  if (profile.name !== "base-sepolia") {
    throw new Error(
      `invalid_evidence_policy: evidence.minChainReceipts is limited to network "base-sepolia" for now, got "${profile.name}". ` +
        "A payee can create its own USDC receipts, so on mainnet it is too weak to stand in for vet402's verdict.",
    );
  }
  const isReader = (r: unknown): boolean =>
    typeof r === "object" &&
    r !== null &&
    typeof (r as ChainReceiptReader).getChainId === "function" &&
    typeof (r as ChainReceiptReader).getBlockNumber === "function" &&
    typeof (r as ChainReceiptReader).getLogs === "function";
  if (!isReader(primary) || !isReader(cross) || primary === cross) {
    throw new Error(
      "invalid_evidence_policy: evidence.minChainReceipts needs two independent readers, chainReader and chainReaderCrossCheck " +
        "(each with getChainId, getBlockNumber and getLogs — a viem PublicClient fits). The same reader twice is one source, not two.",
    );
  }
}

/**
 * 支払いチェーンで `payee` 宛ての USDC 受領を2系統で数える（D1-a・Tokyo B3）。
 *
 * 読めなかったら null（呼び手は `evidence_unavailable` ＋ `chain_evidence_unavailable`）。null になるのは:
 * どちらかが throw／chainId が profile と違う／範囲が {@link MAX_CHAIN_SCAN_BLOCKS} を超える／
 * **2系統の受領の集合が一致しない**（片方にしか無い受領がある＝どちらかが古いか偽っている）。
 *
 * 数える log は RPC の答えを信じずに読み直す: address が profile の USDC・topic0 が `Transfer`・
 * topic2 が payee・額 > 0・ブロックがその回の範囲内。額 0 の `Transfer` は誰でも作れる（アドレス汚染）ので数えない。
 * 同じ受領は `transactionHash:logIndex` で1件に畳む。
 */
async function readChainReceipts(
  primary: ChainReceiptReader,
  cross: ChainReceiptReader,
  profile: ChainProfile,
  payee: string,
  chainFromBlock: number | bigint | undefined,
  notBeforeSec: number | null,
): Promise<{ receipts: number; toBlock: bigint; queriedAt: string } | null> {
  try {
    const [chainA, headA, chainB, headB] = await Promise.all([
      primary.getChainId(),
      primary.getBlockNumber(),
      cross.getChainId(),
      cross.getBlockNumber(),
    ]);
    if (Number(chainA) !== profile.chainId || Number(chainB) !== profile.chainId) return null;
    if (typeof headA !== "bigint" || typeof headB !== "bigint") return null;
    // 2系統は同じ範囲を読む（head が1ブロックずれただけで集合が食い違わないように、小さい方で揃える）。
    const toBlock = headA < headB ? headA : headB;
    const explicitFrom = chainFromBlock !== undefined ? BigInt(chainFromBlock) : null;
    const scanStart = chainScanFromBlock({
      head: toBlock,
      chainFromBlock: explicitFrom,
      blockSeconds: profile.blockSeconds,
      nowSec: Math.floor(Date.now() / 1000),
      notBeforeSec,
    });
    if (scanStart === "over_cap") return null;
    const fromBlock = scanStart;
    if (fromBlock > toBlock) return { receipts: 0, toBlock, queriedAt: new Date().toISOString() };
    if (toBlock - fromBlock + 1n > MAX_CHAIN_SCAN_BLOCKS) return null;
    const [a, b] = await Promise.all([
      scanTransfers(primary, profile, payee, fromBlock, toBlock),
      scanTransfers(cross, profile, payee, fromBlock, toBlock),
    ]);
    if (a.size !== b.size || [...a].some((k) => !b.has(k))) return null;
    return { receipts: a.size, toBlock, queriedAt: new Date().toISOString() };
  } catch {
    return null;
  }
}

/** 1系統を {@link CHAIN_LOGS_SPAN} ずつ読み、数えてよい受領の `transactionHash:logIndex` の集合を返す。 */
async function scanTransfers(
  reader: ChainReceiptReader,
  profile: ChainProfile,
  payee: string,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<Set<string>> {
  const payeeTopic = `0x${payee.toLowerCase().replace(/^0x/, "").padStart(64, "0")}`;
  const seen = new Set<string>();
  const read = await readTransferLogs(
    (start, end) =>
      reader.getLogs({
        address: profile.asset,
        event: ERC20_TRANSFER_EVENT,
        args: { to: payee },
        fromBlock: start,
        toBlock: end,
      }).then((logs) => {
        if (!Array.isArray(logs)) throw new Error("chain reader: getLogs did not return an array");
        return logs;
      }),
    fromBlock,
    toBlock,
  );
  if (!read.ok) throw new Error("chain_evidence_unavailable");
  for (const raw of read.logs) {
    if (!isPlainObject(raw)) continue;
    const log = raw as Record<string, unknown>;
    const topics = Array.isArray(log.topics) ? log.topics.map((t) => String(t).toLowerCase()) : [];
    if (!sameAddress(log.address, profile.asset)) continue;
    if (topics[0] !== ERC20_TRANSFER_TOPIC || topics[2] !== payeeTopic) continue;
    const block = typeof log.blockNumber === "bigint" ? log.blockNumber : typeof log.blockNumber === "number" ? BigInt(log.blockNumber) : null;
    if (block === null || block < fromBlock || block > toBlock) continue;
    if (typeof log.data !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(log.data) || BigInt(log.data) <= 0n) continue;
    if (typeof log.transactionHash !== "string" || log.transactionHash === "") continue;
    seen.add(`${log.transactionHash.toLowerCase()}:${String(log.logIndex)}`);
  }
  return seen;
}

/**
 * 呼び手が名指しした証拠の床を当てる。**判定（`/decision`）と policy 評価を分けてある**のは、
 * 証拠源を足すときにここだけを差し替えられるようにするため。
 *
 * `subgraph` は**別の引数で受け取る**——`decision` の中に混ぜ込むと、そこから先で
 * 2つの源の数を1つにまとめる書き方が自然になってしまう（D16 が禁じている形）。
 * 源が違えば数えたものも違う。**足せる数ではない。**
 *
 * 未実装／未取得の証拠源を黙って弱い方（自社台帳）に落とさない: `subgraph` を名指しされたのに
 * 読めていないなら、それは `evidence_unavailable` である（DESIGN §3.5）。
 */
function evaluateEvidencePolicy(
  policy: PayEvidencePolicy | undefined,
  decision: DecisionResult | null,
  subgraph: SubgraphReceipts | null,
  chain: { receipts: number } | null = null,
  ens: EnsOfferCheck | null = null,
): { shortfall: PayRefuseReason[] | null; met: EvidenceFloorCheck[] } {
  const met: EvidenceFloorCheck[] = [];
  if (!policy) return { shortfall: null, met };
  const wanted = policy.source ?? "vet402";
  if ((wanted === "vet402" || wanted === "both") && policy.minL1Deliveries !== undefined) {
    const facts = decision?.facts as SellerFacts | undefined;
    const nDelivered = facts?.l1?.n_delivered;
    // 数えた件数は 0 以上の整数だけ。JSON.parse は `1e400` を Infinity に読み、Infinity はどの床も満たす
    // （2026-09-08 境界表・n_delivered=Infinity で床 1 を通って署名まで到達した）。整数でなければ 0 件と読む。
    const delivered = typeof nDelivered === "number" && Number.isInteger(nDelivered) && nDelivered >= 0 ? nDelivered : 0;
    if (delivered < policy.minL1Deliveries) {
      return { shortfall: ["insufficient_delivery_evidence"], met };
    }
    met.push({
      floor: "minL1Deliveries",
      source: "vet402",
      required: policy.minL1Deliveries,
      observed: delivered,
    });
  }
  if ((wanted === "subgraph" || wanted === "both") && policy.minSubgraphReceipts !== undefined) {
    // 読めていれば上（3.5）で必ず埋まっている。null は「読めなかった」であって 0 件ではない。
    if (!subgraph) return { shortfall: ["evidence_unavailable", "subgraph_evidence_unavailable"], met };
    if (subgraph.receipts < policy.minSubgraphReceipts) {
      return { shortfall: ["insufficient_subgraph_evidence"], met };
    }
    met.push({
      floor: "minSubgraphReceipts",
      source: "subgraph",
      required: policy.minSubgraphReceipts,
      observed: subgraph.receipts,
    });
  }
  // D1-a（Tokyo B3）。`source` に関係なく当てる。null は「読めなかった」であって 0 件ではない。
  if (policy.minChainReceipts !== undefined) {
    if (!chain) return { shortfall: ["evidence_unavailable", "chain_evidence_unavailable"], met };
    if (chain.receipts < policy.minChainReceipts) {
      return { shortfall: ["insufficient_chain_evidence"], met };
    }
    met.push({
      floor: "minChainReceipts",
      source: "chain",
      required: policy.minChainReceipts,
      observed: chain.receipts,
    });
  }
  // G2〜G4（Tokyo B6）。`source` に関係なく当てる。数えるのは段 2.5 で**有効だった**証明だけ。
  // null は「段 2.5 が走っていない」で、G1 が通信の前に止めるので到達しないが、黙って 0 件にはしない。
  if (policy.minEnsAttestations !== undefined) {
    if (!ens) return { shortfall: ["evidence_unavailable"], met };
    const valid = ens.attestations.filter((a) => a.valid).length;
    if (valid < policy.minEnsAttestations) {
      return { shortfall: ["insufficient_ens_attestations"], met };
    }
    met.push({
      floor: "minEnsAttestations",
      source: "ens",
      required: policy.minEnsAttestations,
      observed: valid,
    });
  }
  return { shortfall: null, met };
}

/**
 * **vet402 の判定を外すなら、代わりを置け。**（WINDOW_PLAN §3.2）
 *
 * `requireVet402Allow: false` は「あなたは vet402 を信じなくてよい」という
 * 製品の主張そのものだが、**信じないことと、誰も判定しないことは違う**。
 * 床を1つも宣言せずに外せば、`payOrRefuse` は上限と 402 の整合だけを見る関数になり、
 * 「署名の前に判定する」という存在理由が消える。だから通信の前に、call site で落とす。
 *
 * **0 の床を床として数えない。** `{ minL1Deliveries: 0 }` は何も判定しないので、
 * これを許せば規則を1語足すだけで全部素通しにできる（＝抜け道が既定の使い方になる）。
 * 少なくとも1つは 1 以上でなければならない。
 *
 * `invalid_evidence_policy` と同じ思想（黙って無視せず、原因そのものを名指しで返す）だが、
 * **語を分けてある**——あちらは「その床は評価されない」、こちらは「床が存在しない」で、
 * 呼び手が直す場所が違う。
 */
function assertOverridePolicy(policy: PayPolicy | undefined): void {
  if (!policy || policy.requireVet402Allow !== false) return;
  const evidence = policy.evidence;
  const floors = [evidence?.minL1Deliveries, evidence?.minSubgraphReceipts, evidence?.minChainReceipts, evidence?.minEnsAttestations];
  if (floors.some((floor) => typeof floor === "number" && floor > 0)) return;
  // 名前経路の呼び手には ENS の床も名指しする。名前を使わない呼び手の文言は今までと同じ（1バイトも変えない）。
  if (evidence?.minEnsAttestations !== undefined) {
    throw new Error(
      "invalid_policy: requireVet402Allow: false waives vet402's verdict, so it needs at least one " +
        "evidence floor above zero (policy.evidence.minEnsAttestations, minChainReceipts, minL1Deliveries, or minSubgraphReceipts). " +
        "Without one, nothing would judge this payment — a floor of 0 judges nothing either.",
    );
  }
  throw new Error(
    "invalid_policy: requireVet402Allow: false waives vet402's verdict, so it needs at least one " +
      "evidence floor above zero (policy.evidence.minL1Deliveries, minSubgraphReceipts, or minChainReceipts on base-sepolia). " +
      "Without one, nothing would judge this payment — a floor of 0 judges nothing either.",
  );
}

// ============================================================
// 決定行の保存先（WINDOW_PLAN §2 #4 / F19・F20）
//
// **1本のローカル追記専用 JSONL に、行ごと `source` で区別して入れる。**
//
// なぜ1本か: デモ行と L1 行を別ファイルに分けると、「混ざっていない」が
// ファイルが違うという理由で構造的に自明になり、F20 が何も証明しなくなる。
// 同じ store に混ぜて、**読み手が正しく分ける**ことを要求してはじめて混線が検出できる。
//
// なぜローカルか: 会期中は本番のスキーマを触らない（実装凍結）。決定行は
// **本番 DB へは一切書かない**——`payOrRefuse` が出す書き込み系の HTTP は
// 支払いの再送と attest だけであることを F19 が固定している。
// ============================================================

/** 既定の保存先。呼び出し側の cwd からの相対。 */
export const DEFAULT_DECISION_STORE = ".vet402/decisions.jsonl";

export type DecisionStoreOptions = {
  /** JSONL のパス。既定 {@link DEFAULT_DECISION_STORE}。 */
  store?: string;
};

/** 保存する1行。決定そのものに、いつ・どの経路で出たかを添える。 */
export type StoredDecision = PayDecisionRecord & {
  at: string;
  status: PayOrRefuseResult["status"];
  resource: string;
  txHash: string | null;
  nonce: string | null;
};

/**
 * 決定行を1行追記する。**追記専用**——既存の行を書き換えない
 * （書き換えられる台帳は台帳ではない。過去の判定は後から都合よく直せてはいけない）。
 */
export async function appendDecision(
  row: StoredDecision,
  options: DecisionStoreOptions = {},
): Promise<void> {
  // node:fs は動的 import。ブラウザ／エッジで `payOrRefuse` を判定だけに使う呼び手が、
  // ファイルシステムを持たないという理由で import 時に落ちないようにする。
  const { appendFile, mkdir } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  const path = options.store ?? DEFAULT_DECISION_STORE;
  const dir = dirname(path);
  if (dir && dir !== "." && dir !== path) await mkdir(dir, { recursive: true });
  await appendFile(path, JSON.stringify(row) + "\n", "utf8");
}

/** store を読み、`source` が一致する行だけ返す。 */
async function readDecisions(source: string, options: DecisionStoreOptions): Promise<StoredDecision[]> {
  const { readFile } = await import("node:fs/promises");
  const path = options.store ?? DEFAULT_DECISION_STORE;
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    // まだ1行も書かれていない = 決定が0件。存在しないことを異常にしない。
    return [];
  }
  const rows: StoredDecision[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    try {
      const row = JSON.parse(trimmed) as StoredDecision;
      // 追記専用ファイルは書き込みの途中で千切れ得る。読めない行は**捨てるが、
      // 読めた行は返す**——1行の破損で台帳全体が読めなくなる方が危険。
      if (row && row.source === source) rows.push(row);
    } catch {
      continue;
    }
  }
  return rows;
}

/** デモ（`source: "agent-demo"`）の決定行だけを返す。 */
export async function readDemoDecisions(options: DecisionStoreOptions = {}): Promise<StoredDecision[]> {
  return readDecisions("agent-demo", options);
}

/** L1（`source: "vet402"`）の決定行だけを返す。 */
export async function readL1Decisions(options: DecisionStoreOptions = {}): Promise<StoredDecision[]> {
  return readDecisions("vet402", options);
}
