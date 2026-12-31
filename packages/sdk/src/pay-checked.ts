/**
 * Resolve a resource, read vet402's payer decision, and pay with `payOrRefuse`
 * only when the caller's own spend rules allow it. The rules see the payments
 * this process has already recorded in the local decision store — the same
 * JSONL file `appendDecision` writes — including a pending line written before
 * the signature. vet402 does not hold the limit.
 *
 * Calls on one store are exclusive from the read through that pending write:
 * an in-process queue, plus a `<store>.lock` file taken with `openSync(path, "wx")`.
 * A lock whose owner pid is alive stays, however old its timestamp is. A dead
 * pid is reclaimed by renaming the lock aside, reading it again, and deleting
 * it only when that pid is still dead. The payment runs after the lock is
 * released. A settled or failed line is appended after the pending line, and
 * the pending id is closed so that spend is not counted twice.
 *
 * `payOrRefuse` is called as it stands. This file does not sign anything itself
 * and does not touch `account` / `svm` until that call.
 */
import { spendLedgerCallStart } from "./spend-ledger.js";
import {
  appendDecision,
  DEFAULT_DECISION_STORE,
  DEFAULT_MAX_PER_TX_USD,
  payerDecisionUrl,
  PAY_REFUSE_REASONS,
  payOrRefuse,
  SOLANA_MAINNET,
  type PayDecisionRecord,
  type PayRefuseReason,
} from "./pay-or-refuse.js";
import type { PayerAccount, PayReceipt, SvmPayOptions } from "./pay-or-refuse.js";
import {
  checkEvmPayment,
  checkSvmPayment,
  checkSvmTransaction,
  DEFAULT_PAYMENT_RPC_URLS,
  findEarlierPayment,
  type AskedPayment,
  type PaymentCheck,
  type PaymentState,
} from "./payment-guard.js";
import type { SafePayJournal } from "./safe-pay-journal.js";
import type { SellerRequestBody } from "./seller-request.js";
import { CHAIN_PROFILES } from "./chain-profile.js";
import { clientIdentityHeaders } from "./user-agent.js";
import { VET402_LIMIT_CODES, vet402LimitReasonCode, type Vet402LimitCode } from "./vet402-limit.js";
import { deliveryRateOf } from "./delivery-rate.js";
import { walletDeclined } from "./wallet-decline.js";
import { hostname as localHostname } from "node:os";
import {
  evaluateSpendRules,
  SPEND_RULE_REFUSALS,
  type SpendIntent,
  type SpendRecord,
  type SpendRuleRefusal,
  type SpendRules,
} from "./spend-rules.js";

const DEFAULT_ORIGIN = "https://vet402.com";
const EVM_ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const SVM_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export type PayCheckedInput = {
  /** Resource URL. Also the `q` sent to `GET /api/v1/resolve`. */
  url: string;
  /** Local limits. See {@link evaluateSpendRules}. */
  rules: SpendRules;
  /**
   * What this payment is supposed to cost, in USD. The same number is checked
   * against the rules and handed to `payOrRefuse` as `amountUsd`.
   */
  amountUsd: number;
  /** JSONL path. Default {@link DEFAULT_DECISION_STORE}. */
  store?: string;
  /** Fetch implementation. Default is the global `fetch`. Passed through to `payOrRefuse`. */
  fetch?: typeof fetch;
  /**
   * API origin, default `https://vet402.com`. A value that already ends in
   * `/api/v1` is used as the API root.
   */
  baseUrl?: string;
  /** vet402 API key, sent as `Authorization: Bearer` on the reads of vet402. The seller does not get it. */
  apiKey?: string;
  /**
   * When set, a later call with the same key, URL, amount and rules returns the
   * result of the payment that was signed and does not pay again. A call that
   * ended before a signature leaves the key free. A key that still has only
   * a pending line refuses with `payment_pending` and does not pay. A reused
   * key with a different payment throws `idempotency_mismatch` and does not pay.
   */
  idempotencyKey?: string;
  /** HTTP method for the seller. Default "GET". */
  method?: string;
  /** Headers for the seller. Payment headers are ignored. */
  headers?: HeadersInit;
  /** Body for the seller. The 402 is read with the same body the payment is sent with. */
  body?: SellerRequestBody;
  /** JSON-RPC URL read when a signed payment's result is unclear. Default: the chain's public RPC. `null` reads nothing. */
  rpcUrl?: string | null;
  /** How long the chain is read again for a payment whose answer was lost. Default 4000 ms. */
  chainCheckMs?: number;
  /** Limits on the body of the paid answer. Defaults 100 MiB and 120000 ms. */
  maxResponseBytes?: number;
  responseBodyTimeoutMs?: number;
  spendLedger?: import("./spend-ledger.js").SpendLedger;
  /** From `spendLedgerCallStart(spendLedger)`, for a caller that does other work first. Default: taken when this function starts. */
  callStart?: import("./spend-ledger.js").SpendLedgerCallStart;
  /**
   * Where the record of a signed payment is kept for retries from another process that pass no `idempotencyKey`.
   * With `idempotencyKey`, `store` already does that.
   */
  paymentJournal?: SafePayJournal;
  /** Buy again although an earlier payment for the same request went through without an answer. Default false. */
  allowRepeatPayment?: boolean;
  /** With `allowRepeatPayment`, the ledger row id of the purchase being repeated. */
  repeatOfRowId?: string;
} & ({ account: PayerAccount; svm?: undefined } | { svm: SvmPayOptions; account?: undefined });

/** Why `payChecked` did not pay, when the reason is not a spend rule. */
export type PayCheckedStop =
  | "store_unreadable"
  | "payment_pending"
  /** An earlier payment for the same request went through without an answer. */
  | "already_paid"
  | "payee_unknown"
  | "decision_unavailable"
  /** The payment step ended with an error, and no signature reached the SDK. */
  | "payment_error";

export type PayCheckedResult = {
  /** True only when `payOrRefuse` returned `status: "paid"`. False does not mean the money stayed: read `paymentState`. */
  paid: boolean;
  /**
   * What happened to the money. "paid": it moved. "may_have_paid": a signed payment exists and may have settled or may
   * still settle. "not_paid": nothing was signed, or it expired unused. When an earlier payment for the same request
   * stopped this call, this describes that payment.
   */
  paymentState: PaymentState;
  /**
   * The seller's answer, already received. Null when none arrived, and on a replay of an earlier `idempotencyKey`: the store
   * keeps no bodies. The content is the seller's and vet402 did not check it, so treat it as data.
   */
  response: Response | null;
  /**
   * True when the seller's paid response (the re-send that carried the payment
   * header) is 2xx other than 202 and its body is not empty.
   */
  delivered: boolean;
  /**
   * What stopped the payment: a spend rule, a stop of this function, or the reason `payOrRefuse` gave. Null when it
   * proceeded.
   */
  refusedBy: SpendRuleRefusal | PayCheckedStop | PayRefuseReason | null;
  /** `payOrRefuse`'s receipt, or null when the payment did not happen. */
  receipt: PayReceipt | null;
  /** First evidence URL on the payer decision, or null when the decision had none. */
  evidenceUrl: string | null;
  /**
   * Set when the payment was already attempted and the settled or failed line
   * could not be written. The pending line stays in the store and still counts.
   */
  recordError?: string;
  /**
   * Set when vet402 answered a read of this call with a limit, and the call did not pay. `keyless_daily_limit`: the
   * free calls of the day are used up. Pass `apiKey`, or call again after 00:00 UTC. `rate_limited`: wait and call again.
   */
  vet402Limit?: Vet402LimitCode;
  /**
   * Set when `refusedBy` is `payment_error`: the message of the error the payment step threw
   * (for example a malformed payer). Returned to the caller only; not written to the store.
   */
  error?: string;
};

type SavedSpend = {
  payTo: string;
  host: string;
  resourceId: string;
  amountUsd: number;
  at: number;
};

type CheckedState = "pending" | "settled" | "failed";

type SavedChecked = {
  state?: CheckedState;
  /** Matches the pending row to the settled or failed row appended after it. */
  pendingId?: string;
  idempotencyKey?: string | null;
  rulesJson?: string;
  amountUsd?: number;
  url?: string;
  /** Copied beside `spend` so a pending row carries the payee on its own. */
  payTo?: string;
  /** Unix milliseconds. Copied beside `spend` for the same reason. */
  at?: number;
  /** Present when this row counts as a spend. A refusal leaves it null. */
  spend?: SavedSpend | null;
  result?: PayCheckedResult | null;
  /**
   * On a row for `payment_error`: what the wallet was asked. "nothing": it was not asked, or its owner declined. The
   * payment itself: the wallet failed in another way, so it may have signed. Absent in rows of earlier versions.
   */
  wallet?: "nothing" | AskedPayment;
  /** This call signed nothing, and the spend ledger could not say whether an earlier payment exists. */
  ledgerUnread?: true;
};

type SavedLine = { payChecked?: SavedChecked };

function apiRoot(baseUrl: string | undefined): string {
  const raw = (baseUrl ?? DEFAULT_ORIGIN).replace(/\/$/, "");
  return raw.endsWith("/api/v1") ? raw : `${raw}/api/v1`;
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asPayee(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const tail = value.includes(":") ? value.slice(value.lastIndexOf(":") + 1) : value;
  return EVM_ADDRESS.test(tail) || SVM_ADDRESS.test(tail) ? tail : null;
}

function resourceIdOf(body: unknown): string | null {
  if (!isPlain(body) || !isPlain(body.resource)) return null;
  const id = body.resource.resource_id;
  return typeof id === "string" && /^[0-9a-f]{64}$/.test(id) ? id : null;
}

function payeeOf(decision: unknown, resolved: unknown): string | null {
  if (isPlain(decision) && isPlain(decision.facts) && Array.isArray(decision.facts.payees)) {
    for (const candidate of decision.facts.payees) {
      const payee = asPayee(candidate);
      if (payee) return payee;
    }
  }
  if (isPlain(resolved) && isPlain(resolved.resource)) return asPayee(resolved.resource.payee_id);
  return null;
}

function evidenceUrlOf(decision: unknown): string | null {
  if (!isPlain(decision) || !Array.isArray(decision.evidence)) return null;
  for (const row of decision.evidence) {
    if (isPlain(row) && typeof row.url === "string" && row.url.length > 0) return row.url;
  }
  return null;
}

function journalRecommendation(decision: unknown): PayDecisionRecord["recommendation"] {
  if (!isPlain(decision)) return "unknown";
  const raw = decision.recommendation;
  if (raw === "ALLOW" || raw === "WARN" || raw === "BLOCK" || raw === "REFUSE") return raw;
  return "unknown";
}

function intentFromDecision(decision: unknown, payTo: string, host: string, resourceId: string, amountUsd: number): SpendIntent {
  const degraded = isPlain(decision) && decision.degraded === true;
  const recommendationRaw = isPlain(decision) ? decision.recommendation : null;
  const recommendation =
    !degraded && (recommendationRaw === "ALLOW" || recommendationRaw === "WARN" || recommendationRaw === "BLOCK")
      ? recommendationRaw
      : null;
  return {
    payTo,
    host,
    resourceId,
    amountUsd,
    recommendation,
    deliveryRate: degraded ? null : deliveryRateOf(decision),
  };
}

/** Longest wait for the paid body before it counts as not delivered. `response` stays readable after that. */
const DELIVERY_READ_MS = 120_000;

async function bodyWithin(response: Response, waitMs: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(""), waitMs);
  });
  try {
    return await Promise.race([readBody(response), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function readBody(response: { clone?: () => { text?: () => Promise<string>; json?: () => Promise<unknown> }; text?: () => Promise<string>; json?: () => Promise<unknown> }): Promise<unknown> {
  const source = typeof response.clone === "function" ? response.clone() : response;
  if (typeof source.text === "function") {
    try {
      const text = await source.text();
      if (text.trim() === "") return "";
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return text;
      }
    } catch {
      return "";
    }
  }
  if (typeof source.json === "function") {
    try {
      return await source.json();
    } catch {
      return "";
    }
  }
  return "";
}

/** 2xx, but not 202, and the body is not empty. */
function isDelivered(status: number, body: unknown): boolean {
  if (!Number.isInteger(status) || status < 200 || status >= 300 || status === 202) return false;
  if (body == null) return false;
  if (typeof body === "string") return body.trim() !== "";
  return true;
}

async function readJson(response: { json?: () => Promise<unknown> }): Promise<unknown> {
  if (typeof response.json !== "function") return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

const PAY_CHECKED_STOPS: readonly PayCheckedStop[] = [
  "store_unreadable",
  "payment_pending",
  "already_paid",
  "payee_unknown",
  "decision_unavailable",
  "payment_error",
];
/** Read when it is called: the module that holds the list can still be loading when this one is. */
const isPayRefuseReason = (word: string): word is PayRefuseReason => (PAY_REFUSE_REASONS as readonly string[]).includes(word);
/** Words that say which way a decision went. They stand next to the reason for a stop. */
const PAY_PATH_WORDS: ReadonlySet<string> = new Set(["resource_uncatalogued", "vet402_unreachable", "allowed_by_caller_policy"]);

/** The word of a refusal by `payOrRefuse` that says why it did not pay. */
function payReason(codes: readonly string[]): PayRefuseReason | null {
  const known = codes.filter(isPayRefuseReason);
  return known.find((c) => !PAY_PATH_WORDS.has(c)) ?? known[0] ?? null;
}
const LOCK_LIMIT_MS = 10_000;
const LOCK_RETRY_MS = 20;

class StoreLockError extends Error {
  constructor(message = "store_unreadable") {
    super(message);
    this.name = "StoreLockError";
  }
}

type LockHeld = { fd: number; path: string; token: string };
type NodeFs = typeof import("node:fs");

const storeTails = new Map<string, Promise<unknown>>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  const text = String(error);
  return text === "" ? "store_unreadable" : text;
}

function errnoCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function isPayCheckedRefusal(value: unknown): value is Exclude<PayCheckedResult["refusedBy"], null> {
  if (typeof value !== "string") return false;
  return (SPEND_RULE_REFUSALS as readonly string[]).includes(value) || (PAY_CHECKED_STOPS as readonly string[]).includes(value) || isPayRefuseReason(value);
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errnoCode(error) === "EPERM";
  }
}

type LockOwner = "alive" | "dead" | "absent" | "foreign" | "unknown";

type LockRow = { pid?: unknown; hostname?: unknown };

function readLockRow(lockPath: string, fs: NodeFs): LockRow | "absent" | "unknown" {
  let raw: string;
  try {
    raw = fs.readFileSync(lockPath, "utf8");
  } catch (error) {
    return errnoCode(error) === "ENOENT" ? "absent" : "unknown";
  }
  try {
    return JSON.parse(raw) as LockRow;
  } catch {
    return "unknown";
  }
}

function lockHostname(row: LockRow | "absent" | "unknown"): string | null {
  if (row === "absent" || row === "unknown") return null;
  return typeof row.hostname === "string" && row.hostname.length > 0 ? row.hostname : null;
}

/** Alive pid on this host may hold. Foreign host locks are never reclaimed. */
function lockOwner(lockPath: string, fs: NodeFs): LockOwner {
  const row = readLockRow(lockPath, fs);
  if (row === "absent") return "absent";
  if (row === "unknown") return "unknown";
  const host = lockHostname(row);
  if (host !== null && host !== localHostname()) return "foreign";
  if (typeof row.pid === "number" && Number.isInteger(row.pid) && row.pid > 0) {
    return pidAlive(row.pid) ? "alive" : "dead";
  }
  return "unknown";
}

/**
 * Rename the lock to `<lock>.stale.<our pid>.<random>`, then read that file
 * and delete it only when it still names a dead pid. A live pid is not moved
 * back; the caller stops with store_unreadable.
 */
function reclaimDeadLock(lockPath: string, fs: NodeFs): void {
  const before = readLockRow(lockPath, fs);
  if (before !== "absent" && before !== "unknown") {
    const host = lockHostname(before);
    if (host !== null && host !== localHostname()) throw new StoreLockError("store_unreadable");
    if (host === null) throw new StoreLockError("store_unreadable");
  }
  const dest = `${lockPath}.stale.${process.pid}.${Math.random().toString(16).slice(2)}`;
  try {
    fs.renameSync(lockPath, dest);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return;
    throw new StoreLockError("store_unreadable");
  }
  let raw: string;
  try {
    raw = fs.readFileSync(dest, "utf8");
  } catch {
    throw new StoreLockError("store_unreadable");
  }
  let pid = Number.NaN;
  let host: string | null = null;
  try {
    const row = JSON.parse(raw) as LockRow;
    if (typeof row.pid === "number") pid = row.pid;
    host = lockHostname(row);
  } catch {
    throw new StoreLockError("store_unreadable");
  }
  if (host !== null && host !== localHostname()) {
    throw new StoreLockError("store_unreadable");
  }
  if (host === null) {
    throw new StoreLockError("store_unreadable");
  }
  if (!Number.isInteger(pid) || pid <= 0 || pidAlive(pid)) {
    throw new StoreLockError("store_unreadable");
  }
  try {
    fs.unlinkSync(dest);
  } catch {
    // The original path is already clear.
  }
}

function createLock(fs: NodeFs, lockPath: string): { ok: true; held: LockHeld } | { ok: false; fatal: boolean; message: string } {
  let fd: number;
  try {
    fd = fs.openSync(lockPath, "wx");
  } catch (error) {
    if (errnoCode(error) === "EEXIST") return { ok: false, fatal: false, message: "" };
    return { ok: false, fatal: true, message: errorText(error) };
  }
  try {
    const token = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, hostname: localHostname(), at: Date.now(), token }));
    try {
      fs.fsyncSync(fd);
    } catch {
      // The exclusive file is the lock. A missing fsync still leaves the pid readable.
    }
    return { ok: true, held: { fd, path: lockPath, token } };
  } catch (error) {
    try {
      fs.closeSync(fd);
    } catch {
      // The fd is already unusable.
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // The next acquire treats a leftover lock with no live pid as stale.
    }
    return { ok: false, fatal: true, message: errorText(error) };
  }
}

async function acquireStoreLock(store: string): Promise<LockHeld> {
  const fs = await import("node:fs");
  const lockPath = `${store}.lock`;
  const started = Date.now();
  for (;;) {
    const created = createLock(fs, lockPath);
    if (created.ok) return created.held;
    if (created.fatal) throw new StoreLockError(created.message);
    const owner = lockOwner(lockPath, fs);
    if (owner === "dead") reclaimDeadLock(lockPath, fs);
    if (Date.now() - started >= LOCK_LIMIT_MS) throw new StoreLockError("store_unreadable");
    const remaining = LOCK_LIMIT_MS - (Date.now() - started);
    await sleep(Math.max(1, Math.min(LOCK_RETRY_MS, remaining)));
  }
}

function releaseStoreLock(held: LockHeld, fs: NodeFs): void {
  try {
    fs.closeSync(held.fd);
  } catch {
    // Already closed.
  }
  try {
    const row = JSON.parse(fs.readFileSync(held.path, "utf8")) as { token?: unknown };
    if (row.token === held.token) fs.unlinkSync(held.path);
  } catch {
    // Already removed, or a newer lock owns the path.
  }
}

/** Same-process calls share a promise chain. Other processes share the lock file. */
function withStoreLock<T>(store: string, task: () => Promise<T>): Promise<T> {
  const prev = storeTails.get(store) ?? Promise.resolve();
  const run = prev.then(() => withFileLock(store, task), () => withFileLock(store, task));
  storeTails.set(
    store,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

async function withFileLock<T>(store: string, task: () => Promise<T>): Promise<T> {
  const held = await acquireStoreLock(store);
  const fs = await import("node:fs");
  try {
    return await task();
  } finally {
    releaseStoreLock(held, fs);
  }
}

type StoreRead = { ok: true; lines: SavedLine[] } | { ok: false };

/**
 * A missing file is an empty history. Any other read error, a line that is not
 * JSON, or a payChecked spend with a bad payTo / amountUsd / at stops the call.
 * Lines from other sources are skipped.
 */
async function readStore(store: string): Promise<StoreRead> {
  const { readFile, stat } = await import("node:fs/promises");
  try {
    const info = await stat(store);
    if (info.isDirectory()) return { ok: false };
  } catch (error) {
    if (errnoCode(error) === "ENOENT" || errnoCode(error) === "ENOTDIR") return { ok: true, lines: [] };
    return { ok: false };
  }
  let text: string;
  try {
    text = await readFile(store, "utf8");
  } catch {
    return { ok: false };
  }
  const lines: SavedLine[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    let row: unknown;
    try {
      row = JSON.parse(trimmed);
    } catch {
      return { ok: false };
    }
    if (!isPlain(row)) continue;
    if (row.payChecked != null && (!isPlain(row.payChecked) || spendShapeBroken(row.payChecked))) {
      return { ok: false };
    }
    lines.push(row as SavedLine);
  }
  return { ok: true, lines };
}

function spendShapeBroken(payChecked: Record<string, unknown>): boolean {
  if (!("spend" in payChecked) || payChecked.spend == null) return false;
  const spend = payChecked.spend;
  if (!isPlain(spend)) return true;
  if (typeof spend.payTo !== "string") return true;
  if (typeof spend.amountUsd !== "number" || !Number.isFinite(spend.amountUsd)) return true;
  if (typeof spend.at !== "number" || !Number.isFinite(spend.at)) return true;
  return false;
}

function resultOf(value: unknown): PayCheckedResult | null {
  if (!isPlain(value) || typeof value.paid !== "boolean" || typeof value.delivered !== "boolean") return null;
  if (!(value.refusedBy === null || isPayCheckedRefusal(value.refusedBy))) return null;
  if (!(value.evidenceUrl === null || typeof value.evidenceUrl === "string")) return null;
  if (!(value.receipt === null || isPlain(value.receipt))) return null;
  const retry = isPlain(value.receipt) && isPlain(value.receipt.retry) ? value.receipt.retry : null;
  const saved = value.paymentState;
  const result: PayCheckedResult = {
    paid: value.paid,
    delivered: value.delivered,
    refusedBy: value.refusedBy,
    receipt: value.receipt as PayReceipt | null,
    evidenceUrl: value.evidenceUrl,
    // Rows from before 0.13.0 carry no state. A signed one that was not confirmed may have settled.
    paymentState:
      saved === "paid" || saved === "may_have_paid" || saved === "not_paid" ? saved
      : value.paid ? "paid"
      : retry?.signed === true ? "may_have_paid"
      : "not_paid",
    response: null,
  };
  if (typeof value.recordError === "string" && value.recordError !== "") result.recordError = value.recordError;
  return result;
}

function historyOf(lines: SavedLine[]): SpendRecord[] {
  const closedIds = new Set<string>();
  const closedKeys = new Set<string>();
  for (const line of lines) {
    const saved = line.payChecked;
    if (!saved || saved.state === "pending") continue;
    if (typeof saved.pendingId === "string") {
      closedIds.add(saved.pendingId);
      continue;
    }
    // A row without a pendingId closes only what it can name. It says nothing about a payment that has one.
    if (typeof saved.idempotencyKey === "string" && saved.idempotencyKey.length > 0) closedKeys.add(saved.idempotencyKey);
  }
  const history: SpendRecord[] = [];
  for (const line of lines) {
    const saved = line.payChecked;
    const spend = saved?.spend;
    if (!spend) continue;
    if (typeof spend.payTo !== "string") continue;
    if (typeof spend.amountUsd !== "number" || !Number.isFinite(spend.amountUsd)) continue;
    if (typeof spend.at !== "number" || !Number.isFinite(spend.at)) continue;
    if (saved?.state === "pending") {
      if (typeof saved.pendingId === "string") {
        if (closedIds.has(saved.pendingId)) continue;
      } else if (typeof saved.idempotencyKey === "string" && saved.idempotencyKey.length > 0 && closedKeys.has(saved.idempotencyKey)) {
        continue;
      }
    }
    history.push({
      payTo: spend.payTo,
      host: typeof spend.host === "string" ? spend.host : "",
      resourceId: typeof spend.resourceId === "string" ? spend.resourceId : "",
      amountUsd: spend.amountUsd,
      at: spend.at,
    });
  }
  return history;
}

type IdempotencyHit =
  | { kind: "none" }
  | { kind: "replay"; result: PayCheckedResult }
  | { kind: "pending" }
  /** The wallet was asked under this key and failed. The chain decides whether the key is free. */
  | { kind: "asked"; pendingId: string; payment: AskedPayment };

/** A call that ended before anything was signed, and that no earlier payment stopped. It says nothing about the next call. */
function endedUnsigned(saved: SavedChecked, result: PayCheckedResult): boolean {
  if (saved.spend || result.paid || result.receipt?.retry?.signed === true) return false;
  if (saved.ledgerUnread === true) return true;
  return result.paymentState === "not_paid" && (result.refusedBy !== "payment_error" || saved.wallet === "nothing");
}

/**
 * The result of a signed payment for this key is returned as-is. A pending row that no later row closed refuses. A call
 * that ended before a signature leaves the key free. A wallet that failed holds the key until the chain shows that what it
 * was asked to sign expired unused (`expired` holds those). A different payment under the same key throws.
 */
function idempotencyHit(
  lines: SavedLine[], key: string, url: string, amountUsd: number, rulesJson: string, expired: ReadonlySet<string>,
): IdempotencyHit {
  let replay: PayCheckedResult | null = null;
  let asked: Extract<IdempotencyHit, { kind: "asked" }> | null = null;
  // Rows from before pendingId have none. They are closed by the next closing row for the key.
  const pending = new Set<string>();
  for (const line of lines) {
    const saved = line.payChecked;
    if (!saved || saved.idempotencyKey !== key) continue;
    if (saved.url !== url || saved.amountUsd !== amountUsd || saved.rulesJson !== rulesJson) {
      throw new Error(
        "idempotency_mismatch: this idempotencyKey was already used for a different url, amount or rules",
      );
    }
    if (saved.state === "pending") {
      pending.add(saved.pendingId ?? "");
      continue;
    }
    const result = resultOf(saved.result);
    // A closing row that cannot be read may stand for a payment, so it closes nothing.
    if (result === null) {
      pending.add(saved.pendingId ?? "");
      continue;
    }
    if (typeof saved.wallet === "object" && typeof saved.pendingId === "string" && !saved.spend) {
      pending.delete(saved.pendingId);
      if (!expired.has(saved.pendingId)) asked = { kind: "asked", pendingId: saved.pendingId, payment: saved.wallet };
      continue;
    }
    const unsigned = endedUnsigned(saved, result);
    // A refusal carries no pendingId, so it must not close a pending row that has none either.
    if (saved.pendingId !== undefined || !unsigned) pending.delete(saved.pendingId ?? "");
    if (!unsigned) replay = result;
  }
  if (replay) return { kind: "replay", result: replay };
  if (pending.size > 0) return { kind: "pending" };
  return asked ?? { kind: "none" };
}

/** Every result of a call that signed nothing. {@link payChecked} looks up the earlier payment before it returns a "not_paid" made here. */
function unpaid(refusedBy: PayCheckedResult["refusedBy"], evidenceUrl: string | null): PayCheckedResult {
  return {
    paid: false,
    paymentState: refusedBy === "already_paid" ? "paid" : refusedBy === "payment_pending" ? "may_have_paid" : "not_paid",
    response: null,
    delivered: false,
    refusedBy,
    receipt: null,
    evidenceUrl,
  };
}

/** A name in one store is one job, so the memory of this process is kept per store. */
const storeScopes = new Map<string, object>();
function storeScope(store: string): object {
  const known = storeScopes.get(store);
  if (known !== undefined) return known;
  const made = {};
  storeScopes.set(store, made);
  return made;
}

/** Reads the chain again for a replayed result whose payment was unclear when it was written. */
async function replayedState(input: PayCheckedInput, result: PayCheckedResult, fetchImpl: typeof fetch): Promise<PayCheckedResult> {
  const receipt = result.receipt;
  if (result.paymentState !== "may_have_paid" || receipt === null) return result;
  const check = await checkReceipt(input, receipt, fetchImpl);
  if (check?.kind === "used") return { ...result, paymentState: "paid" };
  if (check?.kind === "expired_unused") return { ...result, paymentState: "not_paid" };
  return result;
}

/** Reads the chain for the payment a receipt describes. Null when the receipt or the call does not say enough. */
async function checkReceipt(input: PayCheckedInput, receipt: PayReceipt, fetchImpl: typeof fetch): Promise<PaymentCheck | null> {
  const s = receipt.retry?.svm;
  if (s != null) {
    if (input.svm === undefined || s.transaction === null || receipt.payer === null) return null;
    return checkSvmTransaction({
      memo: s.memo, transactionB64: s.transaction, lastValidBlockHeight: s.lastValidBlockHeight ?? null, signedSlot: s.signedSlot ?? null,
      payer: receipt.payer, rpcUrl: input.svm.rpcUrl, fetch: fetchImpl,
    });
  }
  const a = receipt.retry?.authorization;
  if (a == null) return null;
  const rpcUrl = input.rpcUrl === undefined ? DEFAULT_PAYMENT_RPC_URLS.base : input.rpcUrl;
  return checkEvmPayment({
    record: {
      idempotencyKey: "", recordedAt: new Date(Number(a.validBefore) * 1000).toISOString(), state: "failed", txHash: null,
      resource: receipt.endpoint, network: CHAIN_PROFILES.base.network, chainId: CHAIN_PROFILES.base.chainId,
      payer: a.from, payTo: a.to, asset: CHAIN_PROFILES.base.asset, amount: a.value,
      nonce: a.nonce, validAfter: a.validAfter, validBefore: a.validBefore,
    },
    profile: CHAIN_PROFILES.base, rpcUrl, fetch: fetchImpl,
  });
}

/** Reads the chain for a payment the wallet was asked to sign. The RPC is the one of this call. */
async function checkAsked(input: PayCheckedInput, asked: AskedPayment, fetchImpl: typeof fetch): Promise<PaymentCheck> {
  const unread = { kind: "unverified", reason: "journal_record_invalid" } as const;
  try {
    if (asked.evm !== null) {
      const rpcUrl = input.rpcUrl === undefined ? DEFAULT_PAYMENT_RPC_URLS.base : input.rpcUrl;
      return await checkEvmPayment({ record: asked.evm, profile: CHAIN_PROFILES.base, rpcUrl, fetch: fetchImpl });
    }
    return input.svm === undefined ? unread : await checkSvmPayment({ ...asked.svm, rpcUrl: input.svm.rpcUrl }, fetchImpl);
  } catch {
    // The saved facts are not whole.
    return unread;
  }
}

type DecisionRow = Parameters<typeof appendDecision>[0];

function decisionRow(input: {
  recommendation: PayDecisionRecord["recommendation"];
  reasonCodes: string[];
  atMs: number;
  status: "paid" | "refused" | "failed";
  url: string;
  txHash: string | null;
  nonce: string | null;
  checked: SavedChecked;
}): DecisionRow {
  return {
    recommendation: input.recommendation,
    reason_codes: input.reasonCodes,
    verdict_source: "local_policy",
    evidence: [],
    decision: null,
    payeeScore: null,
    policy_override: null,
    source: "pay-checked",
    at: new Date(input.atMs).toISOString(),
    status: input.status,
    resource: input.url,
    txHash: input.txHash,
    nonce: input.nonce,
    payChecked: input.checked,
  } as DecisionRow;
}

async function appendRow(store: string, row: DecisionRow): Promise<void> {
  await appendDecision(row, { store });
}

type Payer = { kind: "account"; account: PayerAccount } | { kind: "svm"; svm: SvmPayOptions };

function payerOf(input: PayCheckedInput): Payer {
  if (input.svm !== undefined && input.account === undefined) return { kind: "svm", svm: input.svm };
  if (input.account !== undefined && input.svm === undefined) return { kind: "account", account: input.account };
  throw new Error("invalid_payer: pass account (Base, EIP-3009) or svm (Solana), and only one of them");
}

type RemoteRead = {
  resolved: unknown;
  decision: unknown;
  resourceId: string | null;
  /** The URL the decision was read from. */
  decisionUrl: string | null;
  limit: Vet402LimitCode | null;
};

/** The caller's own cap for one payment is also the cap of the payment itself. Without one payOrRefuse keeps its default. */
function ownCap(rules: PayCheckedInput["rules"]): number | undefined {
  return typeof rules?.maxPerTxUsd === "number" && rules.maxPerTxUsd > 0 ? rules.maxPerTxUsd : undefined;
}

/** Answers the first read of `url` with the decision already read, so the payment does not read it twice. */
function withDecision(fetchImpl: typeof fetch, url: string | null, decision: unknown): typeof fetch {
  let kept = url !== null && decision !== null;
  return async (target, init) => {
    if (!kept || target !== url) return fetchImpl(target, init);
    kept = false;
    return new Response(JSON.stringify(decision), { status: 200, headers: { "content-type": "application/json" } });
  };
}

async function loadRemote(
  input: PayCheckedInput,
  fetchImpl: typeof fetch,
  key: string | null,
  payingNetwork: string,
): Promise<RemoteRead> {
  const root = apiRoot(input.baseUrl);
  const apiHeaders: Record<string, string> = { accept: "application/json", ...clientIdentityHeaders() };
  if (key) apiHeaders["Idempotency-Key"] = key;
  if (input.apiKey) apiHeaders.Authorization = `Bearer ${input.apiKey}`;
  const method = (input.method ?? "GET").toUpperCase();
  let limit: Vet402LimitCode | null = null;

  let resolved: unknown = null;
  try {
    const response = await fetchImpl(
      `${root}/resolve?q=${encodeURIComponent(input.url)}&method=${encodeURIComponent(method)}&network=${encodeURIComponent(payingNetwork)}`,
      { headers: apiHeaders },
    );
    const body = await readJson(response);
    limit = vet402LimitReasonCode(response.status, body);
    if (response.ok) resolved = body;
  } catch {
    resolved = null;
  }
  const resourceId = resourceIdOf(resolved);

  let decision: unknown = null;
  let decisionUrl: string | null = null;
  if (resourceId) {
    decisionUrl = payerDecisionUrl({
      apiUrl: root, resourceId, network: payingNetwork, amountUsd: input.amountUsd,
      maxPerTxUsd: ownCap(input.rules) ?? DEFAULT_MAX_PER_TX_USD, requireVet402Allow: true, resource: input.url,
    });
    try {
      const response = await fetchImpl(decisionUrl, { headers: apiHeaders });
      const body = await readJson(response);
      limit = vet402LimitReasonCode(response.status, body) ?? limit;
      if (response.ok && isPlain(body)) decision = body;
    } catch {
      decision = null;
    }
  }
  return { resolved, decision, resourceId, decisionUrl, limit };
}

type Prepared =
  | { kind: "result"; result: PayCheckedResult }
  | Extract<IdempotencyHit, { kind: "asked" }>
  | { kind: "pay"; pendingId: string; spentAt: number; payTo: string; resourceId: string };

async function prepare(input: {
  store: string;
  rules: PayCheckedInput["rules"];
  rulesJson: string;
  key: string | null;
  url: string;
  host: string;
  amountUsd: number;
  evidenceUrl: string | null;
  payTo: string | null;
  resourceId: string | null;
  decision: unknown;
  expired: ReadonlySet<string>;
}): Promise<Prepared> {
  const read = await readStore(input.store);
  if (!read.ok) return { kind: "result", result: await storeStopped(input.store, input.evidenceUrl) };

  if (input.key) {
    const hit = idempotencyHit(read.lines, input.key, input.url, input.amountUsd, input.rulesJson, input.expired);
    if (hit.kind === "asked") return hit;
    if (hit.kind === "replay") return { kind: "result", result: hit.result };
    if (hit.kind === "pending") return { kind: "result", result: unpaid("payment_pending", input.evidenceUrl) };
  }

  const spentAt = Date.now();
  const resourceId = input.resourceId ?? "";
  if (resourceId !== "" && input.decision === null && input.rules?.requireAllow !== true) {
    const result = unpaid("decision_unavailable", input.evidenceUrl);
    await appendRow(
      input.store,
      decisionRow({
        recommendation: "REFUSE",
        reasonCodes: ["decision_unavailable"],
        atMs: spentAt,
        status: "refused",
        url: input.url,
        txHash: null,
        nonce: null,
        checked: {
          state: "failed",
          idempotencyKey: input.key,
          rulesJson: input.rulesJson,
          amountUsd: input.amountUsd,
          url: input.url,
          spend: null,
          result,
        },
      }),
    );
    return { kind: "result", result };
  }
  const verdict = evaluateSpendRules(
    input.rules,
    intentFromDecision(input.decision, input.payTo ?? "", input.host, resourceId, input.amountUsd),
    historyOf(read.lines),
    spentAt,
  );
  if (!verdict.allow) {
    const result = unpaid(verdict.refusedBy, input.evidenceUrl);
    await appendRow(
      input.store,
      decisionRow({
        recommendation: "REFUSE",
        reasonCodes: result.refusedBy ? [result.refusedBy] : [],
        atMs: spentAt,
        status: "refused",
        url: input.url,
        txHash: null,
        nonce: null,
        checked: {
          state: "failed",
          idempotencyKey: input.key,
          rulesJson: input.rulesJson,
          amountUsd: input.amountUsd,
          url: input.url,
          spend: null,
          result,
        },
      }),
    );
    return { kind: "result", result };
  }
  if (!input.payTo) {
    const result = unpaid("payee_unknown", input.evidenceUrl);
    await appendRow(
      input.store,
      decisionRow({
        recommendation: "REFUSE",
        reasonCodes: ["payee_unknown"],
        atMs: spentAt,
        status: "refused",
        url: input.url,
        txHash: null,
        nonce: null,
        checked: {
          state: "failed",
          idempotencyKey: input.key,
          rulesJson: input.rulesJson,
          amountUsd: input.amountUsd,
          url: input.url,
          spend: null,
          result,
        },
      }),
    );
    return { kind: "result", result };
  }

  const pendingId = `${process.pid}-${spentAt}-${Math.random().toString(16).slice(2)}`;
  const spend: SavedSpend = {
    payTo: input.payTo,
    host: input.host,
    resourceId,
    amountUsd: input.amountUsd,
    at: spentAt,
  };
  try {
    await appendRow(
      input.store,
      decisionRow({
        recommendation: journalRecommendation(input.decision),
        reasonCodes: [],
        atMs: spentAt,
        status: "refused",
        url: input.url,
        txHash: null,
        nonce: null,
        checked: {
          state: "pending",
          pendingId,
          idempotencyKey: input.key,
          rulesJson: input.rulesJson,
          amountUsd: input.amountUsd,
          url: input.url,
          payTo: input.payTo,
          at: spentAt,
          spend,
          result: null,
        },
      }),
    );
  } catch {
    return { kind: "result", result: unpaid("store_unreadable", input.evidenceUrl) };
  }
  return { kind: "pay", pendingId, spentAt, payTo: input.payTo, resourceId };
}

async function executePayment(
  input: PayCheckedInput,
  fetchImpl: typeof fetch,
  payer: Payer,
  payTo: string,
  resourceId: string,
  store: string,
  onWalletAsked: (payment: AskedPayment) => void,
): Promise<{ payment: Awaited<ReturnType<typeof payOrRefuse>>; delivered: boolean }> {
  const cap = ownCap(input.rules);
  const common = {
    payee: payTo,
    resource: input.url,
    amountUsd: input.amountUsd,
    fetch: fetchImpl,
    ...(input.method === undefined ? {} : { method: input.method }),
    ...(input.headers === undefined ? {} : { headers: input.headers }),
    ...(input.body === undefined ? {} : { body: input.body }),
    ...(input.rpcUrl === undefined ? {} : { rpcUrl: input.rpcUrl }),
    ...(input.chainCheckMs === undefined ? {} : { chainCheckMs: input.chainCheckMs }),
    ...(input.maxResponseBytes === undefined ? {} : { maxResponseBytes: input.maxResponseBytes }),
    ...(input.responseBodyTimeoutMs === undefined ? {} : { responseBodyTimeoutMs: input.responseBodyTimeoutMs }),
    ...(input.paymentJournal === undefined ? {} : { paymentJournal: input.paymentJournal }),
    ...(input.allowRepeatPayment === undefined ? {} : { allowRepeatPayment: input.allowRepeatPayment }),
    ...(input.allowRepeatPayment === true && input.repeatOfRowId !== undefined ? { repeatOfRowId: input.repeatOfRowId } : {}),
    ...(input.spendLedger === undefined ? {} : { spendLedger: input.spendLedger }),
    ...(input.callStart === undefined ? {} : { callStart: input.callStart }),
    ...(input.idempotencyKey === undefined || input.idempotencyKey === "" ? {} : { idempotencyKey: input.idempotencyKey, journalScope: storeScope(store) }),
    ...(cap === undefined ? {} : { policy: { maxPerTxUsd: cap } }),
    ...(input.apiKey === undefined ? {} : { apiKey: input.apiKey }),
    apiUrl: apiRoot(input.baseUrl),
    onWalletAsked,
    ...(resourceId !== "" ? { resourceId } : {}),
  };
  const payment =
    payer.kind === "svm"
      ? await payOrRefuse({ ...common, svm: payer.svm })
      : await payOrRefuse({ ...common, account: payer.account });
  const answer = payment.response ?? null;
  if (answer === null || payment.signed !== true || payment.decision.reason_codes.includes("answer_incomplete")) return { payment, delivered: false };
  const status = typeof answer.status === "number" ? answer.status : 0;
  return { payment, delivered: isDelivered(status, await bodyWithin(answer, DELIVERY_READ_MS)) };
}

export async function payChecked(input: PayCheckedInput): Promise<PayCheckedResult> {
  const callStart = input.callStart ?? (input.spendLedger === undefined ? undefined : await spendLedgerCallStart(input.spendLedger));
  const { result, signed } = await checkAndPay({ ...input, ...(callStart === undefined ? {} : { callStart }) });
  if (signed || result.paymentState !== "not_paid") return result;
  const payer = input.svm === undefined ? input.account : input.svm.account;
  let address: string | null = null;
  try {
    address = String(payer?.address);
  } catch {
    // Looked up by URL then.
  }
  const { paymentState } = await findEarlierPayment({
    url: input.url, payer: address, network: "base",
    fetch: input.fetch ?? fetch,
    ...(input.method === undefined ? {} : { method: input.method }),
    ...(input.body === undefined ? {} : { body: input.body }),
    ...(input.paymentJournal === undefined ? {} : { paymentJournal: input.paymentJournal }),
    ...(input.spendLedger === undefined ? {} : { spendLedger: input.spendLedger }),
    ...(input.rpcUrl === undefined ? {} : { rpcUrl: input.rpcUrl }),
    ...(input.svm === undefined ? {} : { svmRpcUrl: input.svm.rpcUrl }),
    ...(input.idempotencyKey === undefined || input.idempotencyKey === ""
      ? {}
      : { idempotencyKey: input.idempotencyKey, journalScope: storeScope(input.store ?? DEFAULT_DECISION_STORE) }),
  });
  return paymentState === "not_paid" ? result : { ...result, paymentState };
}

/**
 * The store could not be locked or read, so what it holds about this job is not known. A store that is not there, in a
 * place where none can be made, holds nothing.
 */
async function storeStopped(store: string, evidenceUrl: string | null): Promise<PayCheckedResult> {
  const read = await readStore(store);
  const empty = read.ok && read.lines.length === 0;
  return { ...unpaid("store_unreadable", evidenceUrl), ...(empty ? {} : { paymentState: "may_have_paid" as const }) };
}

/** `signed` is about this call. A replayed result of an earlier call that signed counts too: its state was read from the chain. */
async function checkAndPay(input: PayCheckedInput): Promise<{ result: PayCheckedResult; signed: boolean }> {
  const stopped = (result: PayCheckedResult) => ({ result, signed: false });
  if (typeof input.url !== "string" || input.url.trim() === "") {
    throw new Error("invalid_url: pass the http(s) URL of the resource to pay");
  }
  let host: string;
  try {
    const parsed = new URL(input.url);
    if (parsed.protocol === "http:") throw new Error("http_not_allowed");
    if (parsed.protocol !== "https:") throw new Error("bad protocol");
    host = parsed.hostname;
    if (host === "") throw new Error("no host");
  } catch (error) {
    if (error instanceof Error && error.message === "http_not_allowed") {
      throw new Error("invalid_url: pass an https URL of the resource to pay (http is not allowed)");
    }
    throw new Error("invalid_url: pass the http(s) URL of the resource to pay");
  }
  if (typeof input.amountUsd !== "number" || !Number.isFinite(input.amountUsd) || input.amountUsd < 0) {
    throw new Error("invalid_amount_usd: pass a finite, non-negative USD amount");
  }
  // Presence only. Reading `account.sign*` here would make a refusal look like a signature.
  const payer = payerOf(input);
  const payingNetwork = payer.kind === "svm" ? SOLANA_MAINNET : CHAIN_PROFILES.base.network;
  const fetchImpl = input.fetch ?? fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("invalid_fetch: pass the fetch implementation payChecked should use");
  }

  const store = input.store ?? DEFAULT_DECISION_STORE;
  const rulesJson = JSON.stringify(input.rules ?? null);
  const key = typeof input.idempotencyKey === "string" && input.idempotencyKey.length > 0 ? input.idempotencyKey : null;
  const remote = await loadRemote(input, fetchImpl, key, payingNetwork);
  const evidenceUrl = evidenceUrlOf(remote.decision);
  const payTo = payeeOf(remote.decision, remote.resolved);

  // Keyed by row: what the chain showed as expired unused in this call.
  const expired = new Set<string>();
  let prepared: Prepared;
  try {
    const next = () => withStoreLock(store, () =>
      prepare({
        expired,
        store,
        rules: input.rules,
        rulesJson,
        key,
        url: input.url,
        host,
        amountUsd: input.amountUsd,
        evidenceUrl,
        payTo,
        resourceId: remote.resourceId,
        decision: remote.decision,
      }),
    );
    prepared = await next();
    while (prepared.kind === "asked") {
      const check = await checkAsked(input, prepared.payment, fetchImpl);
      if (check.kind === "expired_unused") {
        expired.add(prepared.pendingId);
        prepared = await next();
      } else {
        prepared = { kind: "result", result: unpaid(check.kind === "used" ? "already_paid" : "payment_pending", evidenceUrl) };
      }
    }
  } catch (error) {
    if (error instanceof StoreLockError) return stopped(await storeStopped(store, evidenceUrl));
    throw error;
  }
  if (prepared.kind === "result") {
    const replayed = await replayedState(input, prepared.result, fetchImpl);
    const result = remote.limit === null || replayed.paid || replayed.receipt !== null ? replayed : { ...replayed, vet402Limit: remote.limit };
    return { result, signed: result.receipt?.retry.authorization != null || result.receipt?.retry.svm != null };
  }

  let payment: Awaited<ReturnType<typeof payOrRefuse>>;
  let delivered: boolean;
  let asked: AskedPayment | null = null;
  try {
    ({ payment, delivered } = await executePayment(input, withDecision(fetchImpl, remote.decisionUrl, remote.decision), payer, prepared.payTo, prepared.resourceId, store, (p) => { asked = p; }));
  } catch (error) {
    // payOrRefuse throws only when no signature reached it. A wallet that failed for another reason than its owner's no may
    // still have signed, so what it was asked is kept and holds the key.
    const wallet = asked === null || walletDeclined(error) ? "nothing" : asked;
    const paymentErrorResult = unpaid("payment_error", evidenceUrl);
    try {
      await withStoreLock(store, () =>
        appendRow(
          store,
          decisionRow({
            recommendation: "REFUSE",
            reasonCodes: ["payment_error"],
            atMs: prepared.spentAt,
            status: "failed",
            url: input.url,
            txHash: null,
            nonce: null,
            checked: {
              state: "failed",
              pendingId: prepared.pendingId,
              idempotencyKey: key,
              rulesJson,
              amountUsd: input.amountUsd,
              url: input.url,
              spend: null,
              result: paymentErrorResult,
              wallet,
            },
          }),
        ),
      );
    } catch {
      return stopped({ ...paymentErrorResult, error: errorText(error), recordError: errorText(error) });
    }
    // 理由の文を呼び手へ返す（11/22 証明の監査 proof-payaudit-6）。台帳の行には書かない。
    return stopped({ ...paymentErrorResult, error: errorText(error) });
  }
  const signed = payment.signed === true || payment.status === "paid";
  const limit = VET402_LIMIT_CODES.find((word) => (payment.decision.reason_codes as readonly string[]).includes(word));
  const result: PayCheckedResult = {
    paid: payment.status === "paid",
    paymentState: payment.paymentState ?? (payment.status === "paid" ? "paid" : payment.signed ? "may_have_paid" : unpaid(null, null).paymentState),
    response: payment.response ?? null,
    delivered,
    refusedBy:
      payment.status !== "refused" ? null
      : payment.decision.reason_codes.includes("previous_payment_pending") ? "payment_pending"
      : payment.decision.reason_codes.includes("previous_payment_settled") ? "already_paid"
      : payReason(payment.decision.reason_codes),
    receipt: payment.receipt ?? null,
    evidenceUrl: evidenceUrl ?? evidenceUrlOf(payment.decision.decision),
    ...(payment.status === "refused" && limit !== undefined ? { vet402Limit: limit } : {}),
  };
  const finalState: CheckedState = payment.status === "paid" ? "settled" : "failed";
  const row = decisionRow({
    recommendation: payment.status !== "refused" ? "ALLOW" : "REFUSE",
    reasonCodes: [],
    atMs: prepared.spentAt,
    status: payment.status,
    url: input.url,
    txHash: payment.txHash,
    nonce: payment.nonce,
    checked: {
      state: finalState,
      pendingId: prepared.pendingId,
      idempotencyKey: key,
      rulesJson,
      amountUsd: input.amountUsd,
      url: input.url,
      payTo: prepared.payTo,
      at: prepared.spentAt,
      spend: signed
        ? {
            payTo: prepared.payTo,
            host,
            resourceId: prepared.resourceId,
            amountUsd: input.amountUsd,
            at: prepared.spentAt,
          }
        : null,
      // Only the facts. The body goes to the caller and is not written down.
      result: { ...result, response: null },
      ...(!signed && (payment.decision.reason_codes as readonly string[]).includes("spend_ledger_unreadable") ? { ledgerUnread: true } : {}),
    },
  });
  try {
    await withStoreLock(store, () => appendRow(store, row));
  } catch (error) {
    // The signature already exists. Return it with the write error attached.
    return { result: { ...result, recordError: errorText(error) }, signed };
  }
  return { result, signed };
}
