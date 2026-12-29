// ============================================================
// 売り手枠の支払いと証明の置き場。
// 入口: SellerPlanStore。呼び手: seller-plan-core と memory / pg。
// 注意: payment_authorizations には入れない（既存の product 制約を変えない）。
// 受取は receipt。数えられない例外は呼び手が安い段にしない。
// ============================================================
import type { SellerPlanTierName } from "./seller-plan-tiers";

export type SellerAuthKey = { network: string; payer: string; nonce: string };

export type SellerReceipt = { receivedAtomic: string; windowEnd: string };

export type SellerAuthState = "verifying" | "received" | "settling" | "pending" | "released" | "settled" | "failed";

export type SellerAuthRow = SellerAuthKey & {
  authHash: string;
  host: string;
  state: SellerAuthState;
  tx: string | null;
  paymentResponse: string | null;
  failureReason: string | null;
  fulfilled: boolean;
  settleCalls: number;
  payTo: string;
  valueAtomic: string;
  tier: SellerPlanTierName;
  validAfter: number;
  validBefore: number;
};

export type SellerLedgerRow = {
  route: string;
  payer: string;
  amountAtomic: string;
  tx: string;
  isOwnWallet: boolean;
  paymentKey: string;
};

export type SellerInsert = Omit<
  SellerAuthRow,
  "state" | "tx" | "paymentResponse" | "failureReason" | "fulfilled" | "settleCalls"
>;

export type SellerGrant = { periodEnd: string; extended: boolean };

/** Browser pay: row insert outcome when an active host grant is checked in the same instant as insert. */
export type SellerBrowserInsertResult =
  | { kind: "inserted" }
  | { kind: "not_inserted" }
  | { kind: "active_grant"; periodEnd: string };

export interface SellerPlanStore {
  /** 直近30日の受取。表が無いときは例外（安い段の 0 を返さない）。 */
  receipt(host: string): Promise<SellerReceipt>;
  proven(host: string): Promise<boolean>;
  /** True when this host was proven with this token hash. */
  proofMatches(host: string, tokenHash: string): Promise<boolean>;
  /** 期限内の他のトークンは消さない（他人の連打で持ち主の証明を消させない）。期限切れだけ掃除する。 */
  issueChallenge(host: string, tokenHash: string, expiresAtIso: string, nowIso: string): Promise<void>;
  consumeChallenge(host: string, tokenHash: string, nowIso: string): Promise<boolean>;
  get(k: SellerAuthKey): Promise<SellerAuthRow | null>;
  /** 有効な目録（x402_endpoints の active）にある host か。無い host の枠は中身が無いので売らない。 */
  listed(host: string): Promise<boolean>;
  /**
   * 行を入れる。同じ鍵の行がある、または同じ host に開いた行（verifying・received・settling・pending）があれば false。
   * 同じ host に、決済済みで付与だけがまだの行がある時も false（先の支払いで付与を終わらせる）。入れる文の中で見る。
   * 開いた行は部分一意索引 seller_plan_authorizations_one_open_per_host が締める（同時の 2 本目を settle させない関所）。
   * 検証前の行は verifying。SQL 前の DB では received のまま入れる。
   */
  insertReceived(row: SellerInsert): Promise<boolean>;
  /**
   * Browser pay only. Active grant on host (period_end in the future) blocks insert; otherwise same as insertReceived.
   * Grant check and insert run in one step on pg so a grant that appears after an early duplicate read still blocks settle.
   */
  insertReceivedBrowser(row: SellerInsert, payer: string, nowIso: string): Promise<SellerBrowserInsertResult>;
  /**
   * state の check 制約と開いた行の一意索引が verifying を許すか。
   * 読めない・許さないときは false（旧順: verify のあと received を入れる）。
   */
  canWriteVerifying(): Promise<boolean>;
  /** verifying を received にする。既に received なら false。 */
  markVerified(k: SellerAuthKey): Promise<boolean>;
  markSettling(k: SellerAuthKey): Promise<boolean>;
  finishSettled(k: SellerAuthKey, tx: string, paymentResponse: string | null, isOwnWallet: boolean): Promise<boolean>;
  finishPending(k: SellerAuthKey, reason: string): Promise<boolean>;
  finishReleased(k: SellerAuthKey, reason: string): Promise<boolean>;
  /** received のまま一度も送っていない行だけを released にする。送り始めた行（settling）には触れない。 */
  releaseUnsent(k: SellerAuthKey, reason: string): Promise<boolean>;
  resolveSettled(k: SellerAuthKey, tx: string, isOwnWallet: boolean): Promise<boolean>;
  markFailed(k: SellerAuthKey, reason: string): Promise<boolean>;
  grantIfNeeded(k: SellerAuthKey, nowIso: string, days: number): Promise<SellerGrant | null>;
  periodEnd(host: string): Promise<string | null>;
  /** Host grant row, including an expired period_end. Null when the host has never been granted. */
  grantForHost(
    host: string,
  ): Promise<{ periodEnd: string; tier: SellerPlanTierName; amountAtomic: string } | null>;
  /** Settled, fulfilled payment for this host and payer. Expired period_end is not returned. */
  latestFulfilledGrant(
    host: string,
    payer: string,
    nowIso: string,
  ): Promise<{ periodEnd: string; tier: SellerPlanTierName; amountAtomic: string } | null>;
  /** Proven host row exists but proofs.token_hash is unset (pre-migration confirm). */
  proofBindingMissing(host: string): Promise<boolean>;
  /** Browser pay refused this authorization before settle; do not clear it on any entry. */
  rememberBrowserRefusedAuthorization(k: SellerAuthKey): Promise<void>;
  isBrowserRefusedAuthorization(k: SellerAuthKey): Promise<boolean>;
  /**
   * 新しい署名を settle する前に読む、その host の終わっていない行。
   * verifying・received・settling・pending は払い手を問わず全部（host ごとに 1 つ。開いた行の一意は崩さない）。
   * 決済済みで付与だけがまだの行も、払い手を問わず先頭で返す。
   * released は、valid_before が nowSec より後で、payer（小文字）が新しい署名と同じ払い手の行だけ。
   * 別の払い手の released は新しい署名を止めない（他人の断られた署名で持ち主を止めさせない・2026-12-14 監査 中B）。
   * その行は cron（rowsToResolve）がチェーンで読んで決着させる。
   */
  openRowsForHost(host: string, payer: string, nowSec: number, limit: number): Promise<SellerAuthRow[]>;
  /** cron がチェーンで読み直す行。pending・released と、minAgeSec より古い verifying・received・settling。古い順。 */
  rowsToResolve(minAgeSec: number, limit: number): Promise<SellerAuthRow[]>;
  /** settled で枠がまだ付いていない行（付与の前に落ちた行）。 */
  settledUnfulfilled(limit: number): Promise<SellerAuthRow[]>;
}
