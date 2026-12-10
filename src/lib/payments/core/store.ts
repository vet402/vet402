import type { AuthorizationKey } from "./identity";
import type { FailureReason, PaymentState } from "./machine";

/**
 * D1 K2・K3・K7（2026-12-10）: payment_authorizations の 1 文ずつの操作。
 * neon-http は対話のトランザクションを持たないので、どの操作も 1 つの SQL 文で、条件つき UPDATE の勝者だけが進む。
 * 実装は Postgres（store-pg.ts）とメモリ（store-memory.ts・試験用。トリガーと同じ規則を TS で持つ）の 2 つ。
 */
export type PaymentRow = AuthorizationKey & {
  authHash: string;
  payTo: string;
  asset: string;
  valueAtomic: string;
  validAfter: number;
  validBefore: number;
  rail: "x402_exact";
  product: "paid_check";
  facilitator: "cdp";
  bindingKind: "target";
  bindingValue: string;
  origin: "request" | "first_sight";
  state: PaymentState;
  settleCalls: number;
  unresolvedCalls: number;
  firstSent: boolean;
  /** state = settling で、リースがまだ切れていない（DB の now() で判定）。 */
  leaseActive: boolean;
  tx: string | null;
  evidence: "chain_pair" | "facilitator_tx" | null;
  /** 払う人に返した PAYMENT-RESPONSE（base64 の JSON）。決着済みの再送でそのまま返す。 */
  paymentResponse: string | null;
  failureReason: FailureReason | null;
  releaseReason: string | null;
  lastError: string | null;
};

export type NewAuthorization = Pick<
  PaymentRow,
  "network" | "payer" | "nonce" | "authHash" | "payTo" | "asset" | "valueAtomic" | "validAfter" | "validBefore" | "bindingValue"
>;

/** 台帳 x402_overage_payments の 1 行（payment_key は行の同一性から DB が作る）。 */
export type LedgerEntry = {
  rail: "x402";
  payer: string | null;
  route: string;
  isOwnWallet: boolean;
};

export interface PaymentStore {
  get(k: AuthorizationKey): Promise<PaymentRow | null>;
  /** received で挿入する。同じ同一性の行があれば何もせず false。 */
  insertReceived(a: NewAuthorization): Promise<boolean>;
  /** received（または切れたリースで、まだ一度も送っていない settling）を、このトークンの settling にする。勝った者だけに行が返る。 */
  claim(k: AuthorizationKey, authHash: string, token: string): Promise<PaymentRow | null>;
  /** 送る直前: settle_calls+1。リースが自分のもので切れていないときだけ true（false なら送らない）。 */
  markSending(k: AuthorizationKey, token: string): Promise<boolean>;
  /** facilitator が success と言った: settled と台帳を 1 文で。台帳が落ちれば文全体が戻り、例外になる。 */
  finishSettled(k: AuthorizationKey, token: string, s: { tx: string; paymentResponse: string | null; ledger: LedgerEntry }): Promise<boolean>;
  /** 結果が分からない: pending（unresolved_calls+1）。 */
  finishPending(k: AuthorizationKey, token: string, lastError: string): Promise<boolean>;
  /** 記録前の拒否（許可リストの語）: released。unresolved_calls が 0 のときだけ。 */
  finishReleased(k: AuthorizationKey, token: string, reason: string): Promise<boolean>;
  /** received のまま答えが課金できないと分かった: released（何も送っていない）。 */
  releaseReceived(k: AuthorizationKey, authHash: string, reason: string): Promise<boolean>;
  /** 送った後にリースが切れた（持ち主が殺された）: pending（unresolved_calls+1）。二度目は送らない。 */
  abandonExpired(k: AuthorizationKey, authHash: string): Promise<boolean>;
  /** チェーンの答え: お金が payTo に動いた。開いた行（切れていないリースを除く）を settled＋台帳に 1 文で。 */
  resolveSettled(k: AuthorizationKey, s: { tx: string; ledger: LedgerEntry }): Promise<boolean>;
  /** チェーンの答え: お金は動かず、もう動かない。 */
  resolveFailed(k: AuthorizationKey, reason: FailureReason): Promise<boolean>;
  /** 行が無いのに、チェーンではすでに payTo へ払われていた（初見）: settled と台帳を 1 文で挿入する。 */
  insertFirstSightSettled(a: NewAuthorization, s: { tx: string; ledger: LedgerEntry }): Promise<boolean>;
}
