/**
 * Shared spend ledger (pure logic). No filesystem imports.
 *
 * Rows record public payment facts only. Totals use micro-dollar bigints.
 * Rolling windows match {@link evaluateSpendRules} in spend-rules.ts.
 */
import { profileForCaip2 } from "./chain-profile.js";
import { balanceShortfall, type BalanceShortfall, type PayerBalance } from "./wallet-balance.js";
import { SOLANA_DEVNET_NETWORK } from "./solana-network-ids.js";
import {
  evaluateSpendRules,
  hostCapForSpendRules,
  hostKey,
  type SpendIntent,
  type SpendRecord,
  type SpendRuleRefusal,
  type SpendRules,
} from "./spend-rules.js";
import { ledgerRowMatchesPaymentMark } from "./payment-mark.js";

export const LEDGER_VERSION = 1 as const;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;
export const PRUNE_AFTER_MS = 7 * DAY_MS;
/** Hold row lifetime while an approval link may be in flight (15 min approval + 10 min signing). */
export const APPROVAL_HOLD_TTL_MS = 25 * 60 * 1000;
const MICROS_PER_USD = 1_000_000n;
const MAX_EXACT_MICROS = BigInt(Number.MAX_SAFE_INTEGER);
const SHA256_HEX = /^[0-9a-f]{64}$/i;

export const SPEND_LEDGER_FAILURES = [
  "spend_ledger_unreadable",
  "spend_ledger_unwritable",
  "spend_ledger_busy",
  "spend_rules_unreadable",
  "spend_rules_invalid",
  "spend_rules_missing",
  "spend_rule_refused",
  "previous_payment_pending",
  "previous_payment_settled",
  "approval_pending",
  "payer_insufficient_balance",
] as const;

export type SpendLedgerFailureCode = (typeof SPEND_LEDGER_FAILURES)[number];

export type SpendLedgerRowState = "reserved" | "settled" | "unknown" | "released";

export type SpendLedgerEvmFacts = {
  nonce: string;
  validAfter: string;
  validBefore: string;
};

export type SpendLedgerSvmFacts = {
  memo: string;
  messageB64: string;
  lastValidBlockHeight: number | null;
  signedSlot: number | null;
};

export type SpendLedgerRow = {
  id: string;
  state: SpendLedgerRowState;
  kind: "payment" | "approval_hold";
  at: number;
  updatedAt: number;
  amountMicros: string;
  network: string;
  testnet: boolean;
  payer: string;
  payTo: string;
  asset: string;
  host: string;
  resourceId: string;
  requestKey: string;
  named: boolean;
  jobKeys: string[];
  evm: SpendLedgerEvmFacts | null;
  svm: SpendLedgerSvmFacts | null;
  txHash: string | null;
  delivered: boolean | null;
  /** True while the answer is not acknowledged by the caller (optional, forward-compatible). */
  answerPending?: boolean;
  /** Path on disk when the answer was saved but not delivered to the caller (optional). */
  answerSavedPath?: string;
  tool: string | null;
  sent?: boolean;
  approvalUrl?: string;
  approvalExpiresAt?: string;
};

export type SpendLedgerFile = {
  version: typeof LEDGER_VERSION;
  rulesSeen: boolean;
  rows: SpendLedgerRow[];
};

const ROW_STRING_FIELDS = [
  "id",
  "state",
  "kind",
  "amountMicros",
  "network",
  "payer",
  "payTo",
  "asset",
  "host",
  "resourceId",
  "requestKey",
  "tool",
  "txHash",
] as const;

/** Every field a ledger row may hold. {@link validateSpendLedgerRow} reads back each of them. */
export const SPEND_LEDGER_ROW_FIELDS = [
  ...ROW_STRING_FIELDS,
  "at",
  "updatedAt",
  "testnet",
  "named",
  "jobKeys",
  "evm",
  "svm",
  "delivered",
  "answerPending",
  "answerSavedPath",
  "sent",
  "approvalUrl",
  "approvalExpiresAt",
] as const;

const FORBIDDEN_ROW_KEYS = new Set([
  "signature",
  "privateKey",
  "secret",
  "apiKey",
  "body",
  "headers",
  "retrieval_token",
  "retrievalToken",
  "payment_header",
  "url",
]);

export class SpendLedgerRefusal extends Error {
  readonly code: SpendLedgerFailureCode;
  readonly spendRule?: SpendRuleRefusal;
  /** When {@link SpendLedgerRefusal.code} is spend_ledger_busy, paths the operator may remove after stopping MCP. */
  readonly busyFiles?: string[];
  /** Set when {@link SpendLedgerRefusal.code} is `previous_payment_pending`. */
  readonly pendingRow?: SpendLedgerRow;
  /**
   * When {@link SpendLedgerRefusal.code} is a ledger I/O failure, true if enforced spend-rules apply
   * (rules file configured or `rulesEnforced`). Undefined means treat as strict.
   */
  readonly rulesActive?: boolean;
  /** When {@link SpendLedgerRefusal.code} is `spend_rule_refused` and {@link spendRule} is `max_per_tx`. */
  readonly spendRuleCapUsd?: number;
  /** Set when {@link SpendLedgerRefusal.code} is `payer_insufficient_balance`. */
  readonly shortfall?: BalanceShortfall;

  constructor(
    code: SpendLedgerFailureCode,
    opts?: {
      spendRule?: SpendRuleRefusal;
      spendRuleCapUsd?: number;
      busyFiles?: string[];
      pendingRow?: SpendLedgerRow;
      rulesActive?: boolean;
      shortfall?: BalanceShortfall;
    },
  ) {
    super(code);
    this.name = "SpendLedgerRefusal";
    this.code = code;
    if (opts?.spendRule !== undefined) this.spendRule = opts.spendRule;
    if (opts?.spendRuleCapUsd !== undefined) this.spendRuleCapUsd = opts.spendRuleCapUsd;
    if (opts?.busyFiles !== undefined) this.busyFiles = opts.busyFiles;
    if (opts?.pendingRow !== undefined) this.pendingRow = opts.pendingRow;
    if (opts?.rulesActive !== undefined) this.rulesActive = opts.rulesActive;
    if (opts?.shortfall !== undefined) this.shortfall = opts.shortfall;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMicrosString(raw: unknown): bigint | null {
  if (typeof raw !== "string" || raw === "" || !/^\d+$/.test(raw)) return null;
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
}

function isLedgerHost(host: string): boolean {
  if (host.length === 0 || host.length > 253) return false;
  if (host.includes("://") || host.includes("/") || host.includes("?") || host.includes("#")) return false;
  return true;
}

function isLedgerApprovalUrl(url: string): boolean {
  if (url.includes("?") || url.includes("#")) return false;
  if (url.toLowerCase().includes("retrieval_token")) return false;
  return true;
}

function isSha256Hex(value: string): boolean {
  return SHA256_HEX.test(value);
}

function holdsSecret(raw: Record<string, unknown>): boolean {
  return Object.keys(raw).some((key) => FORBIDDEN_ROW_KEYS.has(key));
}

function parseEvm(raw: unknown): SpendLedgerEvmFacts | null {
  if (raw === null) return null;
  if (!isPlainObject(raw)) return null;
  if (holdsSecret(raw)) return null;
  if (typeof raw.nonce !== "string" || typeof raw.validAfter !== "string" || typeof raw.validBefore !== "string") return null;
  return { nonce: raw.nonce, validAfter: raw.validAfter, validBefore: raw.validBefore };
}

function parseSvm(raw: unknown): SpendLedgerSvmFacts | null {
  if (raw === null) return null;
  if (!isPlainObject(raw)) return null;
  if (holdsSecret(raw)) return null;
  if (typeof raw.memo !== "string" || typeof raw.messageB64 !== "string") return null;
  const lvb = raw.lastValidBlockHeight;
  const slot = raw.signedSlot;
  if (lvb !== null && (typeof lvb !== "number" || !Number.isFinite(lvb))) return null;
  if (slot !== null && (typeof slot !== "number" || !Number.isFinite(slot))) return null;
  return {
    memo: raw.memo,
    messageB64: raw.messageB64,
    lastValidBlockHeight: lvb === null ? null : lvb,
    signedSlot: slot === null ? null : slot,
  };
}

/**
 * One ledger row with every known field checked. A field this version does not know is left out. A field that would
 * hold a secret, or a known field with a wrong value, makes the row unreadable.
 */
export function validateSpendLedgerRow(raw: unknown): SpendLedgerRow | null {
  if (!isPlainObject(raw)) return null;
  if (holdsSecret(raw)) return null;
  const state = raw.state;
  const kind = raw.kind;
  if (state !== "reserved" && state !== "settled" && state !== "unknown" && state !== "released") return null;
  if (kind !== "payment" && kind !== "approval_hold") return null;
  if (kind === "approval_hold") {
    if (raw.amountMicros !== "0") return null;
    if (state !== "reserved" && state !== "released") return null;
  }
  if (typeof raw.id !== "string" || raw.id === "") return null;
  if (typeof raw.at !== "number" || !Number.isFinite(raw.at)) return null;
  if (typeof raw.updatedAt !== "number" || !Number.isFinite(raw.updatedAt)) return null;
  if (parseMicrosString(raw.amountMicros) === null) return null;
  for (const field of ROW_STRING_FIELDS) {
    const v = raw[field];
    if (field === "tool" || field === "txHash") {
      if (v !== null && typeof v !== "string") return null;
    } else if (typeof v !== "string") return null;
  }
  if (typeof raw.testnet !== "boolean") return null;
  if (typeof raw.named !== "boolean") return null;
  if (!Array.isArray(raw.jobKeys) || raw.jobKeys.some((k) => typeof k !== "string")) return null;
  const evm = parseEvm(raw.evm);
  if (raw.evm !== undefined && raw.evm !== null && evm === null) return null;
  const svm = parseSvm(raw.svm);
  if (raw.svm !== undefined && raw.svm !== null && svm === null) return null;
  if (raw.delivered !== undefined && raw.delivered !== null && typeof raw.delivered !== "boolean") return null;
  if (raw.answerPending !== undefined && typeof raw.answerPending !== "boolean") return null;
  if (raw.answerSavedPath !== undefined && typeof raw.answerSavedPath !== "string") return null;
  if (raw.sent !== undefined && typeof raw.sent !== "boolean") return null;
  if (raw.approvalUrl !== undefined && typeof raw.approvalUrl !== "string") return null;

  const network = raw.network as string;
  const payer = raw.payer as string;
  const payTo = raw.payTo as string;
  const asset = raw.asset as string;
  const host = raw.host as string;
  const resourceId = raw.resourceId as string;
  const requestKey = raw.requestKey as string;

  if (!isLedgerHost(host)) return null;
  if (!isSha256Hex(requestKey)) return null;
  if (raw.jobKeys.some((k) => typeof k !== "string" || !isSha256Hex(k))) return null;
  if (raw.approvalUrl !== undefined && !isLedgerApprovalUrl(raw.approvalUrl)) return null;

  return {
    id: raw.id as string,
    state,
    kind,
    at: raw.at as number,
    updatedAt: raw.updatedAt as number,
    amountMicros: raw.amountMicros as string,
    network,
    testnet: raw.testnet,
    payer,
    payTo,
    asset,
    host,
    resourceId,
    requestKey,
    named: raw.named,
    jobKeys: [...raw.jobKeys],
    evm: raw.evm === undefined ? null : evm,
    svm: raw.svm === undefined ? null : svm,
    txHash: (raw.txHash ?? null) as string | null,
    delivered: raw.delivered === undefined ? null : (raw.delivered as boolean | null),
    ...(raw.answerPending !== undefined ? { answerPending: raw.answerPending } : {}),
    ...(raw.answerSavedPath !== undefined ? { answerSavedPath: raw.answerSavedPath } : {}),
    tool: (raw.tool ?? null) as string | null,
    ...(raw.sent !== undefined ? { sent: raw.sent } : {}),
    ...(raw.approvalUrl !== undefined ? { approvalUrl: raw.approvalUrl } : {}),
    // A time that is not a date says nothing. The hold then ends at the default limit.
    ...(typeof raw.approvalExpiresAt === "string" && Number.isFinite(Date.parse(raw.approvalExpiresAt))
      ? { approvalExpiresAt: raw.approvalExpiresAt }
      : {}),
  };
}

export function parseSpendLedgerFile(parsed: unknown): SpendLedgerFile | null {
  if (!isPlainObject(parsed)) return null;
  if (parsed.version !== LEDGER_VERSION) return null;
  if (typeof parsed.rulesSeen !== "boolean") return null;
  if (!Array.isArray(parsed.rows)) return null;
  const rows: SpendLedgerRow[] = [];
  for (const row of parsed.rows) {
    const validated = validateSpendLedgerRow(row);
    if (validated === null) return null;
    rows.push(validated);
  }
  return { version: LEDGER_VERSION, rulesSeen: parsed.rulesSeen, rows };
}

export function emptySpendLedgerFile(): SpendLedgerFile {
  return { version: LEDGER_VERSION, rulesSeen: false, rows: [] };
}

const LEDGER_RAW_RULES_SEEN_TRUE = /"rulesSeen"\s*:\s*true\b/;

/** Broken ledger bytes: rules were applied before if this pattern appears (whitespace-tolerant). */
export function ledgerRawTextImpliesRulesSeen(text: string): boolean {
  return LEDGER_RAW_RULES_SEEN_TRUE.test(text);
}

export function spendRulesAreActive(rulesEnforced: boolean, rulesFilePresent: boolean): boolean {
  return rulesEnforced || rulesFilePresent;
}

/**
 * When spend rules are not active, whether infra failure (e.g. unreadable ledger) must block signing.
 */
export function ledgerInfraShouldBlockWhenRulesOptional(
  rulesEnforced: boolean,
  rulesFilePresent: boolean,
  unreadableLedgerRawText: string | undefined,
): boolean {
  if (spendRulesAreActive(rulesEnforced, rulesFilePresent)) return true;
  if (unreadableLedgerRawText !== undefined && ledgerRawTextImpliesRulesSeen(unreadableLedgerRawText)) return true;
  return false;
}

export type LedgerPeekWhenRulesOptional =
  | "rules_missing"
  | "unreadable_refuse"
  | "allow"
  | "allow_with_notice";

function ledgerPeekHealthyWhenRulesOptional(rawText: string): boolean {
  try {
    return parseSpendLedgerFile(JSON.parse(rawText))?.rulesSeen === false;
  } catch {
    return false;
  }
}

/** Gate for {@link VET402_SPEND_DIR}=off peek when no spend-rules file is in effect. */
export function classifyLedgerPeekWhenRulesOptional(rawText: string): LedgerPeekWhenRulesOptional {
  if (ledgerRawTextImpliesRulesSeen(rawText)) {
    try {
      if (parseSpendLedgerFile(JSON.parse(rawText))?.rulesSeen === true) return "rules_missing";
    } catch {
      // invalid JSON with rulesSeen:true in raw → unreadable_refuse
    }
    return "unreadable_refuse";
  }
  if (ledgerPeekHealthyWhenRulesOptional(rawText)) return "allow";
  return "allow_with_notice";
}

export { SOLANA_DEVNET_NETWORK };

/** Whether a new ledger row for this CAIP-2 network should be marked testnet (§2.2). */
const MAX_PER_DAY_SPEND_RULES = new Set<SpendRuleRefusal>([
  "max_per_day",
  "payee_max_per_day",
  "host_max_per_day",
  "resource_max_per_day",
]);

export function isMaxPerDaySpendRule(rule: SpendRuleRefusal | undefined): boolean {
  return rule !== undefined && MAX_PER_DAY_SPEND_RULES.has(rule);
}

/** Up to `limit` pending rows due for §5 cap refresh (EVM `validBefore` passed, or SVM with `lastValidBlockHeight`). */
export function pickExpiredPendingForReconcile(rows: SpendLedgerRow[], nowMs: number, limit: number): SpendLedgerRow[] {
  const nowSec = BigInt(Math.floor(nowMs / 1000));
  const picked: SpendLedgerRow[] = [];
  for (const row of rows) {
    if (picked.length >= limit) break;
    if (row.state !== "reserved" && row.state !== "unknown") continue;
    if (row.evm === null) continue;
    try {
      if (nowSec >= BigInt(row.evm.validBefore)) picked.push(row);
    } catch {
      // malformed validBefore
    }
  }
  const svmPending: SpendLedgerRow[] = [];
  for (const row of rows) {
    if (row.state !== "reserved" && row.state !== "unknown") continue;
    if (row.evm !== null) continue;
    if (row.svm !== null && row.svm.lastValidBlockHeight !== null) svmPending.push(row);
  }
  svmPending.sort((a, b) => a.at - b.at);
  for (const row of svmPending) {
    if (picked.length >= limit) break;
    picked.push(row);
  }
  return picked;
}

export function ledgerTestnetForNetwork(network: string): boolean {
  const profile = profileForCaip2(network);
  if (profile !== null) return profile.testnet;
  if (network === SOLANA_DEVNET_NETWORK) return true;
  return false;
}

function countsTowardMainnetTotals(row: SpendLedgerRow): boolean {
  if (row.kind === "approval_hold") return false;
  const profile = profileForCaip2(row.network);
  if (profile !== null) return !profile.testnet;
  if (row.testnet) return false;
  return true;
}

function rowCountsInSpendRules(row: SpendLedgerRow, nowMs: number): boolean {
  if (row.kind === "approval_hold") return false;
  if (row.state === "released") return false;
  return inRollingDay(row.at, nowMs);
}

function inRollingDay(at: number, nowMs: number): boolean {
  return typeof at === "number" && Number.isFinite(at) && at >= nowMs - DAY_MS;
}

/** Micro-dollars to USD for {@link evaluateSpendRules}; never rounds below the true micro amount. */
export function microsToUsd(micros: bigint): number {
  const microsNum = Number(micros);
  if (!Number.isFinite(microsNum) || microsNum < 0) return Number.NaN;
  return Math.ceil(microsNum - 1e-9) / 1_000_000;
}

/** Rows that should feed spend-rule windows. Future-dated rows still count when the clock moves back. */
export function ledgerRowsToSpendRecords(rows: SpendLedgerRow[], nowMs: number): SpendRecord[] {
  const out: SpendRecord[] = [];
  for (const row of rows) {
    if (!rowCountsInSpendRules(row, nowMs)) continue;
    if (!countsTowardMainnetTotals(row)) continue;
    const micros = parseMicrosString(row.amountMicros);
    if (micros === null) continue;
    out.push({
      payTo: row.payTo,
      host: row.host,
      resourceId: row.resourceId,
      amountUsd: microsToUsd(micros),
      at: row.at,
    });
  }
  return out;
}

export function pruneSpendLedgerRows(rows: SpendLedgerRow[], nowMs: number): SpendLedgerRow[] {
  const cutoff = nowMs - PRUNE_AFTER_MS;
  return rows.filter((row) => {
    if (row.kind === "approval_hold" && row.state === "reserved" && !isApprovalHoldActive(row, nowMs)) {
      return false;
    }
    if (row.state === "reserved" || row.state === "unknown") return true;
    if (row.at >= cutoff || row.updatedAt >= cutoff) return true;
    return false;
  });
}

/** When an approval hold ends. Unreadable expiry leans toward staying held. The hold is never longer than 25 minutes from `at`. */
export function approvalHoldExpiresAtMs(row: SpendLedgerRow): number {
  const fallback = row.at + APPROVAL_HOLD_TTL_MS;
  if (typeof row.approvalExpiresAt !== "string" || row.approvalExpiresAt.trim() === "") return fallback;
  const parsed = Date.parse(row.approvalExpiresAt);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(parsed, fallback);
}

export function isApprovalHoldExpired(row: SpendLedgerRow, nowMs: number): boolean {
  return nowMs > approvalHoldExpiresAtMs(row);
}

export function isApprovalHoldActive(row: SpendLedgerRow, nowMs: number): boolean {
  if (row.kind !== "approval_hold" || row.state !== "reserved") return false;
  return nowMs <= approvalHoldExpiresAtMs(row);
}

export function isSpendRowPending(row: SpendLedgerRow, nowMs: number): boolean {
  if (row.kind === "approval_hold") {
    return isApprovalHoldActive(row, nowMs);
  }
  if (row.state === "unknown" && row.sent === false) return false;
  if (row.state === "reserved" || row.state === "unknown") return true;
  if (row.state === "settled" && row.delivered === false) {
    return inRollingDay(row.at, nowMs) || inRollingDay(row.updatedAt, nowMs);
  }
  if (row.state === "settled" && row.delivered === true && row.answerPending === true) {
    return inRollingDay(row.at, nowMs) || inRollingDay(row.updatedAt, nowMs);
  }
  return false;
}

/** The rows of {@link SpendLedger.listOpenPayments}. */
export function openPaymentsOnLedger(rows: readonly SpendLedgerRow[], nowMs: number): SpendLedgerRow[] {
  return rows.filter((row) => row.kind !== "approval_hold" && isSpendRowPending(row, nowMs)).sort((a, b) => b.at - a.at);
}

function keysForCollision(row: SpendLedgerRow): string[] {
  const keys = [row.requestKey, ...row.jobKeys];
  return [...new Set(keys)];
}

export function pendingCollisionRefusalCode(
  collision: SpendLedgerRow,
  allowRepeatPayment: boolean,
): "previous_payment_pending" | "previous_payment_settled" {
  if (collision.state === "settled") return "previous_payment_settled";
  return "previous_payment_pending";
}

function rowMatchesFindBuyJob(row: SpendLedgerRow, jobKey: string, nowMs: number): boolean {
  if (!row.jobKeys.includes(jobKey)) return false;
  return inRollingDay(row.at, nowMs) || inRollingDay(row.updatedAt, nowMs);
}

/**
 * Blocks repeat find-and-buy for the same job within the rolling day.
 * Pending and outcome-unknown rows always block (quotes do not override).
 * Settled rows block unless a fresh quote was issued after every settled row's updatedAt.
 */
export function findFindBuyJobBlock(
  rows: SpendLedgerRow[],
  jobKey: string,
  nowMs: number,
  quoteIssuedAtMs?: number,
): SpendLedgerRow | null {
  let maxSettledUpdatedAt = -Infinity;
  let firstSettled: SpendLedgerRow | null = null;
  let urgent: SpendLedgerRow | null = null;

  for (const row of rows) {
    // An approval hold is not a payment. findPendingCollision stops on it with its own reason while it is active.
    if (row.kind === "approval_hold") continue;
    if (!rowMatchesFindBuyJob(row, jobKey, nowMs)) continue;
    if (row.state === "reserved" || row.state === "unknown") {
      urgent = urgent ?? row;
      continue;
    }
    if (row.state === "settled") {
      if (firstSettled === null) firstSettled = row;
      maxSettledUpdatedAt = Math.max(maxSettledUpdatedAt, row.updatedAt);
    }
  }

  if (urgent !== null) return urgent;
  const hasSettled = maxSettledUpdatedAt > -Infinity;
  if (!hasSettled) return null;

  if (quoteIssuedAtMs !== undefined && quoteIssuedAtMs > maxSettledUpdatedAt) return null;

  if (quoteIssuedAtMs === undefined) {
    return firstSettled;
  }

  for (const row of rows) {
    if (!rowMatchesFindBuyJob(row, jobKey, nowMs)) continue;
    if (row.state === "settled" && row.updatedAt === maxSettledUpdatedAt) return row;
  }
  return firstSettled;
}

/** @deprecated Use {@link findFindBuyJobBlock}. Kept for older mutation id "delivered-job-block". */
export function findDeliveredJobKeyBlock(
  rows: SpendLedgerRow[],
  jobKey: string,
  nowMs: number,
): SpendLedgerRow | null {
  for (const row of rows) {
    if (!row.jobKeys.includes(jobKey)) continue;
    if (row.state !== "settled" || row.delivered !== true) continue;
    if (!inRollingDay(row.at, nowMs) && !inRollingDay(row.updatedAt, nowMs)) continue;
    return row;
  }
  return null;
}

/**
 * What the ledger held when a paying call started. A payment that was finished by then does not hold the call. One that
 * finishes later ran at the same time, so it counts as this purchase.
 */
export type SpendLedgerCallStart = {
  atMs: number;
  /** Ids of the payments that were finished. Null when the ledger could not say, and then `atMs` is compared. */
  finishedIds: readonly string[] | null;
  /** Ids of the payments that still held their request after their own call had ended. Only a repeat purchase looks at them. */
  heldIds?: readonly string[];
};

/** The rows of {@link SpendLedger.listFinishedPayments}: settled, and not holding their request any more. */
export function finishedPaymentsOnLedger(rows: readonly SpendLedgerRow[], nowMs: number): string[] {
  return rows
    .filter((row) => row.kind !== "approval_hold" && row.state === "settled" && !isSpendRowPending(row, nowMs))
    .map((row) => row.id);
}

/**
 * Payments that still hold their request although the call that made them is over: settled without an answer, settled with an
 * answer nobody acknowledged, or unknown. A reserved row is left out, because its call can still be running.
 */
export function heldPaymentsOnLedger(rows: readonly SpendLedgerRow[], nowMs: number): string[] {
  return rows
    .filter((row) => row.kind !== "approval_hold" && row.state !== "reserved" && isSpendRowPending(row, nowMs))
    .map((row) => row.id);
}

/** Take this first in a paying call, before anything that waits. Never throws. */
export async function spendLedgerCallStart(ledger: SpendLedger): Promise<SpendLedgerCallStart> {
  const atMs = Date.now();
  try {
    const listed = await ledger.listFinishedPayments?.();
    if (listed?.ok !== true) return { atMs, finishedIds: null };
    return { atMs, finishedIds: listed.ids, ...(listed.heldIds === undefined || listed.heldIds.length === 0 ? {} : { heldIds: listed.heldIds }) };
  } catch {
    return { atMs, finishedIds: null };
  }
}

/** Ids and not times: a clock that is set back, or two events in one millisecond, change nothing. */
function settledDuringCall(row: SpendLedgerRow, start: SpendLedgerCallStart | undefined): boolean {
  if (start === undefined || row.kind === "approval_hold" || row.state !== "settled") return false;
  return start.finishedIds === null ? row.updatedAt >= start.atMs : !start.finishedIds.includes(row.id);
}

/** A repeat purchase passes the payments whose own call was over when it started, once they are settled, and the row it repeats. */
function skipSettledRowForRepeat(
  row: SpendLedgerRow,
  allowRepeatPayment: boolean,
  callStart: SpendLedgerCallStart | undefined,
  repeatOfRowId: string | undefined,
): boolean {
  if (!allowRepeatPayment || row.state !== "settled") return false;
  if (!settledDuringCall(row, callStart)) return true;
  return row.id === repeatOfRowId || callStart?.heldIds?.includes(row.id) === true;
}

export function findPendingCollision(
  rows: SpendLedgerRow[],
  requestKey: string,
  jobKeys: string[],
  nowMs: number,
  allowRepeatPayment = false,
  findBuy?: { jobKey: string; quoteIssuedAtMs?: number },
  callStart?: SpendLedgerCallStart,
  repeatOfRowId?: string,
): SpendLedgerRow | null {
  const probe = new Set([requestKey, ...jobKeys]);
  for (const row of rows) {
    const during = settledDuringCall(row, callStart);
    if (!during && !isSpendRowPending(row, nowMs)) continue;
    if (skipSettledRowForRepeat(row, allowRepeatPayment, callStart, repeatOfRowId)) continue;
    if (
      !during
      && findBuy !== undefined
      && row.jobKeys.includes(findBuy.jobKey)
      && row.state === "settled"
      && findBuy.quoteIssuedAtMs !== undefined
      && findBuy.quoteIssuedAtMs > row.updatedAt
    ) {
      continue;
    }
    for (const key of keysForCollision(row)) {
      if (probe.has(key)) return row;
    }
  }
  return null;
}

/** Caller context for spend rules. Amount for caps is always taken from {@link ReservePaymentInput.amountMicros}. */
export type ReservePaymentRuleContext = Omit<SpendIntent, "amountUsd">;

export type ReservePaymentInput = {
  nowMs: number;
  amountMicros: string;
  network: string;
  testnet: boolean;
  payer: string;
  payTo: string;
  asset: string;
  host: string;
  resourceId: string;
  requestKey: string;
  named: boolean;
  jobKeys: string[];
  evm: SpendLedgerEvmFacts | null;
  svm: SpendLedgerSvmFacts | null;
  tool: string | null;
  intent: ReservePaymentRuleContext;
  rules: SpendRules | null;
  rulesEnforced: boolean;
  allowRepeatPayment?: boolean;
  findBuy?: { jobKey: string; quoteIssuedAtMs?: number };
  /** From {@link spendLedgerCallStart}. Without it, a payment that finished during the call does not hold it. */
  callStart?: SpendLedgerCallStart;
  /** With {@link allowRepeatPayment}, the settled row id this purchase replaces. Other rows still hold. */
  repeatOfRowId?: string;
  /** What the wallet holds, when the caller read it. A ledger that does not know this field reserves as before. */
  payerBalance?: PayerBalance;
};

export type ReservePaymentResult =
  | { ok: true; row: SpendLedgerRow; ledger: SpendLedgerFile }
  | { ok: false; refusal: SpendLedgerRefusal };

const MICROS_PER_USD_F = 1_000_000;

/** Rules-file USD caps, rounded down to whole micro-dollars (same tolerance as spend-guard limitMicros). */
export function usdCapToMicros(capUsd: number): bigint {
  const x = capUsd * MICROS_PER_USD_F;
  const r = Math.round(x);
  if (Math.abs(x - r) <= Math.abs(x) * 4 * Number.EPSILON) return BigInt(r);
  return BigInt(Math.floor(x));
}

function ledgerHostKey(host: string): string {
  return hostKey(host);
}

function ledgerSamePayee(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function ledgerRowInWindow(row: SpendLedgerRow, nowMs: number, windowMs: number): boolean {
  return rowInWindow(row.at, nowMs, windowMs);
}

function rowInWindow(at: number, nowMs: number, windowMs: number): boolean {
  return typeof at === "number" && Number.isFinite(at) && at >= nowMs - windowMs;
}

function countLedgerRows(
  rows: SpendLedgerRow[],
  nowMs: number,
  windowMs: number,
  match?: { payTo?: string; host?: string; resourceId?: string },
): number {
  let count = 0;
  for (const row of rows) {
    if (row.state === "released") continue;
    if (!ledgerRowInWindow(row, nowMs, windowMs)) continue;
    if (!countsTowardMainnetTotals(row)) continue;
    if (match?.payTo !== undefined) {
      if (!ledgerSamePayee(row.payTo, match.payTo)) continue;
    } else if (match?.host !== undefined) {
      if (ledgerHostKey(row.host) !== ledgerHostKey(match.host)) continue;
    } else if (match?.resourceId !== undefined) {
      if (row.resourceId !== match.resourceId) continue;
    }
    count += 1;
  }
  return count;
}

function sumLedgerMicrosFiltered(
  rows: SpendLedgerRow[],
  nowMs: number,
  windowMs: number,
  match?: { payTo?: string; host?: string; resourceId?: string },
): bigint | null {
  let total = 0n;
  for (const row of rows) {
    if (row.state === "released") continue;
    if (!ledgerRowInWindow(row, nowMs, windowMs)) continue;
    if (!countsTowardMainnetTotals(row)) continue;
    if (match?.payTo !== undefined) {
      if (!ledgerSamePayee(row.payTo, match.payTo)) continue;
    } else if (match?.host !== undefined) {
      if (ledgerHostKey(row.host) !== ledgerHostKey(match.host)) continue;
    } else if (match?.resourceId !== undefined) {
      if (row.resourceId !== match.resourceId) continue;
    }
    const micros = parseMicrosString(row.amountMicros);
    if (micros === null) return null;
    total += micros;
  }
  return total;
}

function capsForRulesKey(
  map: SpendRules["perPayee"] | SpendRules["perHost"] | SpendRules["perResourceId"] | undefined,
  key: string,
  caseInsensitive: boolean,
): { maxPerDayUsd?: number; maxCountPerHour?: number } | undefined {
  if (map === undefined) return undefined;
  const needle = caseInsensitive ? key.toLowerCase() : key;
  for (const [entry, caps] of Object.entries(map)) {
    const hay = caseInsensitive ? entry.toLowerCase() : entry;
    if (hay === needle) return caps;
  }
  return undefined;
}

function bigintSpendRulesRefusal(
  rules: SpendRules,
  rows: SpendLedgerRow[],
  amountMicros: bigint,
  intent: ReservePaymentRuleContext,
  nowMs: number,
): SpendRuleRefusal | null {
  if (amountMicros > MAX_EXACT_MICROS) return "max_per_tx";
  if (rules.maxPerTxUsd !== undefined && amountMicros > usdCapToMicros(rules.maxPerTxUsd)) {
    return "max_per_tx";
  }
  const payTo = intent.payTo;
  const payeeCap = payTo !== "" ? capsForRulesKey(rules.perPayee, payTo, true) : undefined;
  if (payeeCap?.maxPerDayUsd !== undefined) {
    const sum = sumLedgerMicrosFiltered(rows, nowMs, DAY_MS, { payTo });
    if (sum === null) return "invalid_rules";
    if (sum + amountMicros > usdCapToMicros(payeeCap.maxPerDayUsd)) return "payee_max_per_day";
  }
  if (payeeCap?.maxCountPerHour !== undefined) {
    if (countLedgerRows(rows, nowMs, HOUR_MS, { payTo }) + 1 > payeeCap.maxCountPerHour) {
      return "payee_max_count_per_hour";
    }
  }
  const host = intent.host;
  const hostCap = host !== "" ? hostCapForSpendRules(rules, host) : undefined;
  if (hostCap?.maxPerDayUsd !== undefined) {
    const sum = sumLedgerMicrosFiltered(rows, nowMs, DAY_MS, { host });
    if (sum === null) return "invalid_rules";
    if (sum + amountMicros > usdCapToMicros(hostCap.maxPerDayUsd)) return "host_max_per_day";
  }
  if (hostCap?.maxCountPerHour !== undefined) {
    if (countLedgerRows(rows, nowMs, HOUR_MS, { host }) + 1 > hostCap.maxCountPerHour) return "host_max_count_per_hour";
  }
  const resourceId = intent.resourceId;
  const resourceCap = resourceId !== "" ? capsForRulesKey(rules.perResourceId, resourceId, false) : undefined;
  if (resourceCap?.maxPerDayUsd !== undefined) {
    const sum = sumLedgerMicrosFiltered(rows, nowMs, DAY_MS, { resourceId });
    if (sum === null) return "invalid_rules";
    if (sum + amountMicros > usdCapToMicros(resourceCap.maxPerDayUsd)) return "resource_max_per_day";
  }
  if (resourceCap?.maxCountPerHour !== undefined) {
    if (countLedgerRows(rows, nowMs, HOUR_MS, { resourceId }) + 1 > resourceCap.maxCountPerHour) {
      return "resource_max_count_per_hour";
    }
  }
  if (rules.maxPerDayUsd !== undefined) {
    const sum = sumLedgerMicrosFiltered(rows, nowMs, DAY_MS);
    if (sum === null) return "invalid_rules";
    if (sum + amountMicros > usdCapToMicros(rules.maxPerDayUsd)) return "max_per_day";
  }
  if (rules.maxCountPerHour !== undefined) {
    if (countLedgerRows(rows, nowMs, HOUR_MS) + 1 > rules.maxCountPerHour) return "max_count_per_hour";
  }
  return null;
}

function repeatOfRowIdInvalid(input: ReservePaymentInput): boolean {
  if (input.allowRepeatPayment !== true || input.repeatOfRowId === undefined) return false;
  return typeof input.repeatOfRowId !== "string" || input.repeatOfRowId.length < 1;
}

function reserveFieldsValid(input: ReservePaymentInput): boolean {
  if (!isLedgerHost(input.host)) return false;
  if (!isSha256Hex(input.requestKey)) return false;
  if (input.jobKeys.some((k) => !isSha256Hex(k))) return false;
  return true;
}

/** How long a signed Solana payment counts as open here. Its blockhash is good for 150 blocks. */
const SVM_OPEN_MS = 120_000;
/** Reading the balance and waiting for the lock take less. A later time comes from a clock that ran ahead, not from this call. */
const SETTLED_SINCE_MS = 60_000;

/**
 * What earlier payments of the same wallet can still take out of a balance that was read at `readAtMs`. Counting them
 * stops a second payment that the wallet cannot cover. A payment that is counted although the balance already shows it
 * costs one more call, and an expired one is not counted.
 */
function heldFromBalance(rows: SpendLedgerRow[], input: ReservePaymentInput, readAtMs: number): bigint {
  let held = 0n;
  for (const row of rows) {
    if (row.kind === "approval_hold" || row.network !== input.network) continue;
    if (!ledgerSamePayee(row.payer, input.payer) || !ledgerSamePayee(row.asset, input.asset)) continue;
    const endsAt = row.evm === null ? row.at + SVM_OPEN_MS : Number(row.evm.validBefore) * 1000;
    const open = (row.state === "reserved" || row.state === "unknown") && row.sent !== false && input.nowMs < endsAt;
    const settledSince = row.state === "settled" && row.updatedAt >= readAtMs && row.updatedAt < readAtMs + SETTLED_SINCE_MS;
    if (open || settledSince) held += parseMicrosString(row.amountMicros) ?? 0n;
  }
  return held;
}

export function reservePaymentOnLedger(
  ledger: SpendLedgerFile,
  input: ReservePaymentInput,
): ReservePaymentResult {
  const amountMicros = parseMicrosString(input.amountMicros);
  if (repeatOfRowIdInvalid(input)) {
    return { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unreadable") };
  }
  if (amountMicros === null || !reserveFieldsValid(input)) {
    return { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unreadable") };
  }
  const pruned = pruneSpendLedgerRows(ledger.rows, input.nowMs);
  const base: SpendLedgerFile = { ...ledger, rows: pruned };
  const allowRepeat = input.allowRepeatPayment === true;
  if (input.findBuy) {
    const block = findFindBuyJobBlock(
      base.rows,
      input.findBuy.jobKey,
      input.nowMs,
      input.findBuy.quoteIssuedAtMs,
    );
    if (block !== null) {
      const code = block.state === "settled" ? "previous_payment_settled" : "previous_payment_pending";
      return {
        ok: false,
        refusal: new SpendLedgerRefusal(code, { pendingRow: block }),
      };
    }
  }
  const collision = findPendingCollision(
    base.rows,
    input.requestKey,
    input.jobKeys,
    input.nowMs,
    allowRepeat,
    input.findBuy,
    input.callStart,
    input.repeatOfRowId,
  );
  if (collision !== null) {
    if (collision.kind === "approval_hold" && isApprovalHoldActive(collision, input.nowMs)) {
      return { ok: false, refusal: new SpendLedgerRefusal("approval_pending", { pendingRow: collision }) };
    }
    const code = pendingCollisionRefusalCode(collision, allowRepeat);
    return { ok: false, refusal: new SpendLedgerRefusal(code, { pendingRow: collision }) };
  }
  if (input.rules !== null) {
    const history = ledgerRowsToSpendRecords(base.rows, input.nowMs);
    const intent: SpendIntent = { ...input.intent, amountUsd: microsToUsd(amountMicros) };
    const bigintRefusal = bigintSpendRulesRefusal(input.rules, base.rows, amountMicros, input.intent, input.nowMs);
    const decision = evaluateSpendRules(input.rules, intent, history, input.nowMs);
    if (bigintRefusal !== null || !decision.allow) {
      const spendRule: SpendRuleRefusal =
        bigintRefusal ?? (decision.refusedBy === null ? "invalid_rules" : decision.refusedBy);
      const spendRuleCapUsd =
        spendRule === "max_per_tx" && input.rules?.maxPerTxUsd !== undefined ? input.rules.maxPerTxUsd : undefined;
      return {
        ok: false,
        refusal: new SpendLedgerRefusal("spend_rule_refused", { spendRule, spendRuleCapUsd }),
      };
    }
  } else if (input.rulesEnforced) {
    return { ok: false, refusal: new SpendLedgerRefusal("spend_rules_missing") };
  }
  if (input.payerBalance !== undefined) {
    const shortfall = balanceShortfall(
      { network: input.network, asset: input.asset, address: input.payer, amountMicros },
      input.payerBalance.micros,
      heldFromBalance(base.rows, input, input.payerBalance.readAtMs),
    );
    if (shortfall !== null) return { ok: false, refusal: new SpendLedgerRefusal("payer_insufficient_balance", { shortfall }) };
  }

  const id = crypto.randomUUID();
  const row: SpendLedgerRow = {
    id,
    state: "reserved",
    kind: "payment",
    at: input.nowMs,
    updatedAt: input.nowMs,
    amountMicros: input.amountMicros,
    network: input.network,
    testnet: input.testnet,
    payer: input.payer,
    payTo: input.payTo,
    asset: input.asset,
    host: input.host,
    resourceId: input.resourceId,
    requestKey: input.requestKey,
    named: input.named,
    jobKeys: [...input.jobKeys],
    evm: input.evm,
    svm: input.svm,
    txHash: null,
    delivered: null,
    tool: input.tool,
  };
  return { ok: true, row, ledger: { ...base, rows: [...base.rows, row] } };
}

export type FinishPaymentInput = {
  nowMs: number;
  rowId: string;
  outcome:
    | "released"
    | "unknown"
    | { kind: "settled"; delivered: boolean; answerPending?: boolean }
    | { kind: "hold_unknown"; sent?: boolean };
};

export type FinishPaymentResult =
  | { ok: true; ledger: SpendLedgerFile }
  | { ok: false; refusal: SpendLedgerRefusal };

export type FinishPaymentIfUnchangedInput = FinishPaymentInput & {
  expectedState: SpendLedgerRowState;
  expectedUpdatedAt: number;
};

export function finishPaymentIfUnchangedOnLedger(
  ledger: SpendLedgerFile,
  input: FinishPaymentIfUnchangedInput,
): FinishPaymentResult {
  const index = ledger.rows.findIndex((r) => r.id === input.rowId);
  if (index < 0) return { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unreadable") };
  const row = ledger.rows[index];
  if (row.state !== input.expectedState || row.updatedAt !== input.expectedUpdatedAt) {
    return { ok: false, refusal: new SpendLedgerRefusal("previous_payment_pending", { pendingRow: row }) };
  }
  return finishPaymentOnLedger(ledger, input);
}

export function acknowledgeAnswerOnLedger(ledger: SpendLedgerFile, nonce: string, nowMs: number): FinishPaymentResult {
  const index = ledger.rows.findIndex((row) => ledgerRowMatchesPaymentMark(row, nonce));
  if (index < 0) return { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unreadable") };
  const row = ledger.rows[index]!;
  const next = { ...row, answerPending: false, updatedAt: nowMs };
  const rows = [...ledger.rows];
  rows[index] = next;
  return { ok: true, ledger: { ...ledger, rows } };
}

export function recordAnswerSavedPathOnLedger(
  ledger: SpendLedgerFile,
  nonce: string,
  path: string,
  nowMs: number,
): FinishPaymentResult {
  const index = ledger.rows.findIndex((row) => ledgerRowMatchesPaymentMark(row, nonce));
  if (index < 0) return { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unreadable") };
  const row = ledger.rows[index]!;
  const next = { ...row, answerSavedPath: path, updatedAt: nowMs };
  const rows = [...ledger.rows];
  rows[index] = next;
  return { ok: true, ledger: { ...ledger, rows } };
}

export function finishPaymentOnLedger(ledger: SpendLedgerFile, input: FinishPaymentInput): FinishPaymentResult {
  const index = ledger.rows.findIndex((r) => r.id === input.rowId);
  if (index < 0) return { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unreadable") };
  const row = ledger.rows[index];
  let next: SpendLedgerRow;
  if (input.outcome === "released") {
    next = { ...row, state: "released", updatedAt: input.nowMs };
  } else if (input.outcome === "unknown") {
    next = { ...row, state: "unknown", updatedAt: input.nowMs };
  } else if (input.outcome.kind === "hold_unknown") {
    next = {
      ...row,
      state: "unknown",
      updatedAt: input.nowMs,
      ...(input.outcome.sent !== undefined ? { sent: input.outcome.sent } : {}),
    };
  } else {
    next = {
      ...row,
      state: "settled",
      delivered: input.outcome.delivered,
      ...(input.outcome.answerPending === true
        ? { answerPending: true }
        : input.outcome.answerPending === false
          ? { answerPending: false }
          : {}),
      updatedAt: input.nowMs,
    };
  }
  const rows = [...ledger.rows];
  rows[index] = next;
  return { ok: true, ledger: { ...ledger, rows: pruneSpendLedgerRows(rows, input.nowMs) } };
}

/** Sum micro-dollars for rows in the rolling day that count toward production totals. */
export function sumLedgerMicrosInDay(rows: SpendLedgerRow[], nowMs: number): bigint {
  let total = 0n;
  for (const row of rows) {
    if (row.state === "released") continue;
    if (!inRollingDay(row.at, nowMs)) continue;
    if (!countsTowardMainnetTotals(row)) continue;
    const micros = parseMicrosString(row.amountMicros);
    if (micros === null) continue;
    total += micros;
  }
  return total;
}

export type ReservePaymentOptions = {
  /** When set, §5 may call this (outside the lock) for up to five expired pending rows before a max-per-day refusal. */
  reconcileExpiredPending?: (
    row: SpendLedgerRow,
  ) => Promise<FinishPaymentInput["outcome"] | null>;
};

export type ApprovalHoldInput = {
  nowMs: number;
  requestKey: string;
  jobKeys: string[];
  network: string;
  testnet: boolean;
  payer: string;
  payTo: string;
  asset: string;
  host: string;
  resourceId: string;
  named: boolean;
  tool: string | null;
  allowRepeatPayment?: boolean;
};

export type BeginApprovalHoldResult =
  | { ok: true; rowId: string; ledger: SpendLedgerFile }
  | { ok: false; refusal: SpendLedgerRefusal };

export function findActiveApprovalHold(
  rows: SpendLedgerRow[],
  requestKey: string,
  jobKeys: string[],
  nowMs: number,
): SpendLedgerRow | null {
  const probe = new Set([requestKey, ...jobKeys]);
  for (const row of rows) {
    if (!isApprovalHoldActive(row, nowMs)) continue;
    for (const key of keysForCollision(row)) {
      if (probe.has(key)) return row;
    }
  }
  return null;
}

function findPendingPaymentCollision(
  rows: SpendLedgerRow[],
  requestKey: string,
  jobKeys: string[],
  nowMs: number,
  allowRepeatPayment = false,
): SpendLedgerRow | null {
  const probe = new Set([requestKey, ...jobKeys]);
  for (const row of rows) {
    if (row.kind === "approval_hold") continue;
    if (!isSpendRowPending(row, nowMs)) continue;
    if (allowRepeatPayment && row.state === "settled") continue;
    for (const key of keysForCollision(row)) {
      if (probe.has(key)) return row;
    }
  }
  return null;
}

function approvalHoldFieldsValid(input: ApprovalHoldInput): boolean {
  if (!isLedgerHost(input.host)) return false;
  if (!isSha256Hex(input.requestKey)) return false;
  if (input.jobKeys.some((k) => !isSha256Hex(k))) return false;
  return true;
}

export function beginApprovalHoldOnLedger(ledger: SpendLedgerFile, input: ApprovalHoldInput): BeginApprovalHoldResult {
  if (!approvalHoldFieldsValid(input)) {
    return { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unreadable") };
  }
  const pruned = pruneSpendLedgerRows(ledger.rows, input.nowMs);
  const base: SpendLedgerFile = { ...ledger, rows: pruned };
  const paymentCollision = findPendingPaymentCollision(
    base.rows,
    input.requestKey,
    input.jobKeys,
    input.nowMs,
    input.allowRepeatPayment === true,
  );
  if (paymentCollision !== null) {
    const code = pendingCollisionRefusalCode(paymentCollision, input.allowRepeatPayment === true);
    return { ok: false, refusal: new SpendLedgerRefusal(code, { pendingRow: paymentCollision }) };
  }
  const existingHold = findActiveApprovalHold(base.rows, input.requestKey, input.jobKeys, input.nowMs);
  if (existingHold !== null) {
    return { ok: false, refusal: new SpendLedgerRefusal("approval_pending", { pendingRow: existingHold }) };
  }
  const id = crypto.randomUUID();
  const row: SpendLedgerRow = {
    id,
    state: "reserved",
    kind: "approval_hold",
    at: input.nowMs,
    updatedAt: input.nowMs,
    amountMicros: "0",
    network: input.network,
    testnet: input.testnet,
    payer: input.payer,
    payTo: input.payTo,
    asset: input.asset,
    host: input.host,
    resourceId: input.resourceId,
    requestKey: input.requestKey,
    named: input.named,
    jobKeys: [...input.jobKeys],
    evm: null,
    svm: null,
    txHash: null,
    delivered: null,
    tool: input.tool,
  };
  return { ok: true, rowId: id, ledger: { ...base, rows: [...base.rows, row] } };
}

export type FinalizeApprovalHoldInput = {
  nowMs: number;
  rowId: string;
  approvalUrl?: string;
  approvalExpiresAt?: string;
  /** Remove the hold row entirely (clear refusal or abandoned attempt). */
  drop?: boolean;
};

export type FinalizeApprovalHoldResult =
  | { ok: true; ledger: SpendLedgerFile }
  | { ok: false; refusal: SpendLedgerRefusal };

export function finalizeApprovalHoldOnLedger(
  ledger: SpendLedgerFile,
  input: FinalizeApprovalHoldInput,
): FinalizeApprovalHoldResult {
  const index = ledger.rows.findIndex((r) => r.id === input.rowId);
  if (index < 0) return { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unreadable") };
  const row = ledger.rows[index];
  if (row.kind !== "approval_hold") return { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unreadable") };
  if (input.drop === true) {
    const rows = ledger.rows.filter((r) => r.id !== input.rowId);
    return { ok: true, ledger: { ...ledger, rows: pruneSpendLedgerRows(rows, input.nowMs) } };
  }
  if (input.approvalUrl !== undefined) {
    if (!isLedgerApprovalUrl(input.approvalUrl)) {
      return { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unreadable") };
    }
    const next: SpendLedgerRow = {
      ...row,
      approvalUrl: input.approvalUrl,
      ...(input.approvalExpiresAt !== undefined ? { approvalExpiresAt: input.approvalExpiresAt } : {}),
      updatedAt: input.nowMs,
    };
    const rows = [...ledger.rows];
    rows[index] = next;
    return { ok: true, ledger: { ...ledger, rows: pruneSpendLedgerRows(rows, input.nowMs) } };
  }
  return { ok: true, ledger };
}

export type SpendLedger = {
  reservePayment(
    input: Omit<ReservePaymentInput, "rules" | "rulesEnforced">,
    options?: ReservePaymentOptions,
  ): Promise<{ ok: true; rowId: string } | { ok: false; refusal: SpendLedgerRefusal }>;
  finishPayment(input: FinishPaymentInput): Promise<{ ok: true } | { ok: false; refusal: SpendLedgerRefusal }>;
  finishPaymentIfUnchanged(
    input: FinishPaymentIfUnchangedInput,
  ): Promise<{ ok: true } | { ok: false; refusal: SpendLedgerRefusal }>;
  beginApprovalHold(
    input: ApprovalHoldInput,
  ): Promise<{ ok: true; rowId: string } | { ok: false; refusal: SpendLedgerRefusal }>;
  finalizeApprovalHold(input: FinalizeApprovalHoldInput): Promise<{ ok: true } | { ok: false; refusal: SpendLedgerRefusal }>;
  acknowledgeAnswer(input: { nonce: string; nowMs?: number }): Promise<boolean>;
  recordAnswerSavedPath?(input: { nonce: string; path: string; nowMs?: number }): Promise<boolean>;
  /**
   * Every payment row that still holds its request: the result is unclear, or the answer did not arrive or was not
   * acknowledged. Newest first. Reads only, and does not wait for a writer. `ok: false` when the ledger cannot be read.
   * Without this method a call that stops before it signs says "may_have_paid", because it cannot look.
   */
  listOpenPayments?(): Promise<{ ok: true; rows: SpendLedgerRow[] } | { ok: false }>;
  /**
   * Ids of the settled payments that do not hold their request any more, and in `heldIds` of those that
   * still do although the call that made them is over.
   * Reads only, and does not wait for a writer.
   * Without this method {@link spendLedgerCallStart} has only the time to compare.
   */
  listFinishedPayments?(): Promise<{ ok: true; ids: string[]; heldIds?: string[] } | { ok: false }>;
};
