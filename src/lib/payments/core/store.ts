// ============================================================
// PaymentProduct、BindingKind、PaymentRow、NewAuthorization、LedgerEntry、ProGrantResult、PaymentStore を export する。
// 入口: PaymentProduct、BindingKind、PaymentRow、NewAuthorization、LedgerEntry、ProGrantResult、PaymentStore。
// ============================================================
import type { AuthorizationKey } from "./identity";
import type { FailureReason, PaymentState } from "./machine";

/**
 * D1 K2・K3・K7（2026-12-10）: payment_authorizations の 1 文ずつの操作。
 * neon-http は対話のトランザクションを持たないので、どの操作も 1 つの SQL 文で、条件つき UPDATE の勝者だけが進む。
 */
export type PaymentProduct = "paid_check" | "pro_usdc" | "paid_find";
export type BindingKind = "target" | "account";

export type PaymentRow = AuthorizationKey & {
  authHash: string;
  payTo: string;
  asset: string;
  valueAtomic: string;
  validAfter: number;
  validBefore: number;
  rail: "x402_exact";
  product: PaymentProduct;
  /** none は CDP でない facilitator（USDG の Dexter）。表の CHECK が許す語の中から選ぶ。 */
  facilitator: "cdp" | "none";
  bindingKind: BindingKind;
  bindingValue: string;
  apiKeyId: string | null;
  origin: "request" | "first_sight";
  state: PaymentState;
  settleCalls: number;
  unresolvedCalls: number;
  firstSent: boolean;
  leaseActive: boolean;
  tx: string | null;
  evidence: "chain_pair" | "facilitator_tx" | null;
  paymentResponse: string | null;
  failureReason: FailureReason | null;
  releaseReason: string | null;
  lastError: string | null;
  fulfilledAt: Date | null;
};

export type NewAuthorization = Pick<
  PaymentRow,
  | "network"
  | "payer"
  | "nonce"
  | "authHash"
  | "payTo"
  | "asset"
  | "valueAtomic"
  | "validAfter"
  | "validBefore"
  | "product"
  | "bindingKind"
  | "bindingValue"
> & { apiKeyId?: string | null; facilitator?: PaymentRow["facilitator"]; releaseReason?: string | null };

export type LedgerEntry = {
  rail: "x402";
  payer: string | null;
  route: string;
  isOwnWallet: boolean;
};

/**
 * 使わなかった署名の印。
 *   held_for_other_payment    ほかの支払いが動いていたので待たせた。それが済めばその結果を返し、だめならこの署名で払える
 *   answered_by_other_payment ほかの支払いの結果を返した。この署名では二度と引かない
 * どちらも新しい支払いを止めない（listUnconfirmedProRows に入れない）。第三者がチェーンに出した時のため、cron は読む。
 */
export const PRO_UNUSED_REASONS = ["held_for_other_payment", "answered_by_other_payment"] as const;
export type ProUnusedReason = (typeof PRO_UNUSED_REASONS)[number];

export type ProGrantResult = { periodEnd: string | null; extended: boolean; plan: string };

export interface PaymentStore {
  get(k: AuthorizationKey): Promise<PaymentRow | null>;
  insertReceived(a: NewAuthorization): Promise<boolean>;
  claim(k: AuthorizationKey, authHash: string, token: string): Promise<PaymentRow | null>;
  markSending(k: AuthorizationKey, token: string): Promise<boolean>;
  finishSettled(k: AuthorizationKey, token: string, s: { tx: string; paymentResponse: string | null; ledger: LedgerEntry }): Promise<boolean>;
  finishPending(k: AuthorizationKey, token: string, lastError: string): Promise<boolean>;
  finishReleased(k: AuthorizationKey, token: string, reason: string): Promise<boolean>;
  releaseReceived(k: AuthorizationKey, authHash: string, reason: string): Promise<boolean>;
  abandonExpired(k: AuthorizationKey, authHash: string): Promise<boolean>;
  resolveSettled(k: AuthorizationKey, s: { tx: string; ledger: LedgerEntry }): Promise<boolean>;
  resolveFailed(k: AuthorizationKey, reason: FailureReason): Promise<boolean>;
  insertFirstSightSettled(a: NewAuthorization, s: { tx: string; ledger: LedgerEntry }): Promise<boolean>;
  /**
   * Pro: この口座で、新しい支払いを止める行。
   * released は valid_before より前だけ。生きているリースの settling も含む。
   * failed・settled・期限後の released は含まない（open-pro.ts）。
   * 新しい nonce を settle してよいかは listUnconfirmedProRows とチェーン確認が決める。
   */
  listOpenProRows(accountId: string, limit: number): Promise<PaymentRow[]>;
  /** Pro: received・settling・pending・released。期限後の released と生きているリースも含む。 */
  listUnconfirmedProRows(accountId: string, limit: number): Promise<PaymentRow[]>;
  /**
   * Pro: settled で、サーバ時刻が validBefore 以上かつ validBefore + confirmSec より前。
   * 確認待ちのあいだは、付与済みでも新しい nonce を settle しない。
   */
  listSettledProInConfirmWindow(accountId: string, nowSec: number, confirmSec: number, limit: number): Promise<PaymentRow[]>;
  /**
   * Pro: k のほかに、同じ口座で今動いている支払いの数。settle の直前（自分の行を取った後）に読む。
   * 開いている行（received・settling・pending）と、この要求が始まってから settled になった行（withinMs の内）。
   */
  countProRivals(k: AuthorizationKey, accountId: string, withinMs: number): Promise<number>;
  /**
   * Pro: 使わなかった署名を、断った印（released・ProUnusedReason）で残す。前の支払いの結果や待ちを返した時に呼ぶ。
   * elapsedMs はこの要求が始まってからの時間。行の時刻を要求の始まりに置き、その間に済んだ支払いも相手として読む。
   * 残さないと、同じ署名の自動の再送が、前の支払いが済んだ後に 2 回目の支払いになる。
   */
  recordUnusedPro(a: NewAuthorization, reason: ProUnusedReason, elapsedMs: number): Promise<boolean>;
  /** Pro: 同じ口座の別の署名で settled になった、いちばん新しい行。sinceOwnRow は k の行ができた後の物だけ。 */
  proSettledSibling(k: AuthorizationKey, accountId: string, sinceOwnRow: boolean): Promise<PaymentRow | null>;
  /** Pro: チェーンを読み直す行（口座を問わない）。released を含み、生きているリースは含まない。 */
  listProRowsToResolve(limit: number): Promise<PaymentRow[]>;
  /**
   * paid_check と paid_find: 同じ状態の行。Pro の一覧には混ぜない。
   * 最後にチェーンを見た時刻（まだなら作られた時刻）の古い順。markChainChecked と組で、全部の行が順に読まれる。
   */
  listPaidCheckRowsToResolve(limit: number): Promise<PaymentRow[]>;
  /** 見回りがこの行のチェーンを読む。次の回は後ろに並ぶ。閉じた行は変えない。 */
  markChainChecked(k: AuthorizationKey): Promise<boolean>;
  /** Pro: settled だが未付与の行。 */
  listSettledUnfulfilledPro(limit: number): Promise<PaymentRow[]>;
  /** Pro §3.3: settled かつ未付与の行を 1 回だけ付与する。 */
  fulfillProGrant(k: AuthorizationKey, nowIso: string, periodDays: number): Promise<ProGrantResult | null>;
  /** Pro: 口座の settled 未付与を古い順に付与し、最後の結果を返す。 */
  fulfillOutstandingProGrants(accountId: string, nowIso: string, periodDays: number): Promise<(ProGrantResult & { tx: string }) | null>;
  /** Pro: received・settling・pending、または settled でまだ付与前の行があるか（カード checkout の先読み ①）。 */
  proPaymentInFlight(accountId: string): Promise<boolean>;
}