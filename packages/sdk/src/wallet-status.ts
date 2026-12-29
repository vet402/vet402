/**
 * What the wallet on this computer holds and may still spend. Reading only: it takes no lock, creates no file and signs
 * nothing. A value that could not be read is null with a word in `problems`, never zero.
 *
 * Which ledger rows count, and the caps in micro-dollars, come from the functions the payment path uses
 * (`ledgerRowsToSpendRecords`, `usdCapToMicros`, `loadSpendRulesFile`), so the figures match what a payment would meet.
 */
import { CHAIN_PROFILES } from "./chain-profile.js";
import { foreignSpendLock, INITIALIZED_MARKER, LEDGER_BASENAME } from "./file-spend-ledger.js";
import { DEFAULT_PAYMENT_RPC_URLS } from "./payment-guard.js";
import { rpcCaller } from "./safe-pay-journal.js";
import {
  DAY_MS,
  emptySpendLedgerFile,
  HOUR_MS,
  ledgerRowsToSpendRecords,
  parseSpendLedgerFile,
  usdCapToMicros,
  type SpendLedgerFile,
  type SpendLedgerRow,
} from "./spend-ledger.js";
import { loadSpendRulesFile } from "./spend-rules-file.js";
import type { SpendRules } from "./spend-rules.js";
import { readWalletKeyFile, WalletFileError } from "./wallet-file.js";

export type WalletRail = {
  network: "eip155:8453";
  asset: "USDC";
  address: `0x${string}`;
  balance: string | null;
  balance_error: "rpc_unreadable" | null;
};

export type WalletStatus = {
  address: `0x${string}`;
  rails: WalletRail[];
  limits: { per_payment_usd: string | null; per_24h_usd: string | null };
  used_24h_usd: string | null;
  can_spend_usd: string | null;
  unconfirmed: { count: number; usd: string; protect_count: number; older_than_24h_usd: string } | null;
  problems: string[];
  notes: string[];
};

export type WalletStatusSources = {
  /** Null when spend rules are turned off. */
  rulesPath: string | null;
  /** True when a missing rules file means that no limits were set. Payments then run without a 24-hour limit. */
  rulesOptional?: boolean;
  /** Null when the spend ledger is turned off. */
  spendDir: string | null;
  /** Another limit per payment that holds next to the rules, such as the one in the env of the MCP server. The lower one counts. */
  perPaymentCeilingUsd?: number;
  rpcUrl?: string;
  fetch?: typeof fetch;
  nowMs?: () => number;
};

const RPC_TIMEOUT_MS = 10_000;
const BALANCE_OF_SELECTOR = "0x70a08231";
const PROTECT_TOOL = "protect_pay";
const SUGGESTED_MAX_MICROS = 20_000_000n;

export const WALLET_ABOVE_SUGGESTED_NOTE =
  "This wallet holds more than suggested. Move the rest to a wallet that AI agents cannot reach.";
export const RULES_EXPIRED_NOTE = "The spending rules have expired. No payment is signed until the owner renews them.";

const LEDGER_BUSY_NOTE = "Another computer or program holds the payment record, so no payment is signed now.";

/** Micro-dollars as a decimal with 2 to 6 places. Exact, never rounded. */
function decimal(micros: bigint): string {
  const digits = micros.toString().padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0{1,4}$/, "");
  return `${digits.slice(0, -6)}.${fraction}`;
}

function least(...values: bigint[]): bigint {
  return values.reduce((a, b) => (b < a ? b : a));
}

async function readBalance(address: string, rpcUrl: string, fetchFn: typeof fetch): Promise<bigint | null> {
  const base = CHAIN_PROFILES.base;
  const rpc = rpcCaller(fetchFn, rpcUrl, RPC_TIMEOUT_MS);
  try {
    const data = `${BALANCE_OF_SELECTOR}${address.slice(2).toLowerCase().padStart(64, "0")}`;
    const [chainId, balance] = await Promise.all([
      rpc("eth_chainId", []),
      rpc("eth_call", [{ to: base.asset, data }, "latest"]),
    ]);
    if (typeof chainId !== "string" || !/^0x[0-9a-fA-F]+$/.test(chainId) || BigInt(chainId) !== BigInt(base.chainId)) return null;
    if (typeof balance !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(balance)) return null;
    return BigInt(balance);
  } catch {
    return null;
  }
}

type LedgerRead = { ledger: SpendLedgerFile | null; problem: "spend_ledger_unreadable" | "spend_ledger_unwritable" | "spend_ledger_busy" | null };

/**
 * One whole version of the ledger, without its lock: writers replace the file in one step. The checks on the folder and
 * the file are those of `createFileSpendLedger`, so a ledger that would stop a payment is not reported as readable.
 */
async function readLedger(dir: string): Promise<LedgerRead> {
  const { access, lstat, open } = await import("node:fs/promises");
  const { constants } = await import("node:fs");
  const unreadable: LedgerRead = { ledger: null, problem: "spend_ledger_unreadable" };
  const ownerOk = (uid: number): boolean => uid === 0 || uid === (process.getuid?.() ?? uid);
  const absent = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "ENOENT";

  try {
    const folder = await lstat(dir);
    if (!folder.isDirectory() || !ownerOk(folder.uid)) return unreadable;
  } catch (error) {
    // No folder yet: nothing was paid through it. The first payment creates it.
    return absent(error) ? { ledger: emptySpendLedgerFile(), problem: null } : unreadable;
  }

  let ledger: SpendLedgerFile | null;
  const path = `${dir}/${LEDGER_BASENAME}`;
  try {
    if (!(await lstat(path)).isFile()) return unreadable;
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || (stat.mode & 0o022) !== 0 || !ownerOk(stat.uid)) return unreadable;
      ledger = parseSpendLedgerFile(JSON.parse(await handle.readFile("utf8")));
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (!absent(error)) return unreadable;
    // The marker says that a ledger was here before. Its rows are lost, not zero.
    const marker = await lstat(`${dir}/${INITIALIZED_MARKER}`).then(() => true, (e: unknown) => !absent(e));
    if (marker) return unreadable;
    ledger = emptySpendLedgerFile();
  }
  if (ledger === null) return unreadable;
  const writable = await access(dir, constants.W_OK).then(() => true, () => false);
  if (!writable) return { ledger, problem: "spend_ledger_unwritable" };
  return { ledger, problem: (await foreignSpendLock(dir)) ? "spend_ledger_busy" : null };
}

/** Whether the spend rules count this row's money at all: a payment on a main network that was not released. */
function isMainnetPayment(row: SpendLedgerRow, nowMs: number): boolean {
  return ledgerRowsToSpendRecords([{ ...row, at: nowMs }], nowMs).length === 1;
}

function sum(rows: SpendLedgerRow[]): bigint {
  return rows.reduce((total, row) => total + BigInt(row.amountMicros), 0n);
}

/** The most that payments can add up to right now under rules that hold for every seller. */
function allowance(rules: SpendRules, counted: SpendLedgerRow[], nowMs: number): bigint {
  if (rules.expiresAt !== undefined && nowMs >= Date.parse(rules.expiresAt)) return 0n;
  const perPayment = rules.maxPerTxUsd === undefined ? null : usdCapToMicros(rules.maxPerTxUsd);
  if (perPayment === 0n) return 0n;
  let left = usdCapToMicros(rules.maxPerDayUsd ?? 0) - sum(counted);
  if (rules.maxCountPerHour !== undefined) {
    const lastHour = counted.filter((row) => row.at >= nowMs - HOUR_MS).length;
    const payments = Math.floor(rules.maxCountPerHour) - lastHour;
    if (payments <= 0) return 0n;
    if (perPayment !== null) left = least(left, perPayment * BigInt(payments));
  }
  return left > 0n ? left : 0n;
}

function unconfirmedOf(rows: SpendLedgerRow[], nowMs: number): NonNullable<WalletStatus["unconfirmed"]> & { olderMicros: bigint } {
  const open = rows.filter(
    (row) =>
      row.kind === "payment" &&
      (row.state === "reserved" || row.state === "unknown") &&
      row.sent !== false &&
      isMainnetPayment(row, nowMs),
  );
  const olderMicros = sum(open.filter((row) => row.at < nowMs - DAY_MS));
  return {
    count: open.length,
    usd: decimal(sum(open)),
    protect_count: open.filter((row) => row.tool === PROTECT_TOOL).length,
    older_than_24h_usd: decimal(olderMicros),
    olderMicros,
  };
}

/** The status for an address whose key was already read. {@link readWalletStatus} reads the key file first. */
export async function readWalletStatusForAddress(address: `0x${string}`, input: WalletStatusSources): Promise<WalletStatus> {
  const nowMs = (input.nowMs ?? Date.now)();
  const problems: string[] = [];
  const notes: string[] = [];

  const [balance, ledgerRead, rulesRead] = await Promise.all([
    readBalance(address, input.rpcUrl ?? DEFAULT_PAYMENT_RPC_URLS.base, input.fetch ?? fetch),
    input.spendDir === null ? null : readLedger(input.spendDir),
    input.rulesPath === null ? null : loadSpendRulesFile(input.rulesPath),
  ]);

  if (balance === null) problems.push("rpc_unreadable");
  else if (balance > SUGGESTED_MAX_MICROS) notes.push(WALLET_ABOVE_SUGGESTED_NOTE);

  if (ledgerRead === null) problems.push("spend_ledger_off");
  else if (ledgerRead.problem !== null) problems.push(ledgerRead.problem);
  if (ledgerRead?.problem === "spend_ledger_busy") notes.push(LEDGER_BUSY_NOTE);
  const ledger = ledgerRead?.ledger ?? null;

  let rules: SpendRules | null = null;
  if (rulesRead === null) problems.push("spend_rules_off");
  else if (rulesRead.ok) rules = rulesRead.rules;
  else if (rulesRead.code === "spend_rules_missing" && input.rulesOptional === true && ledger?.rulesSeen !== true) {
    problems.push("spend_rules_not_set");
  } else problems.push(rulesRead.code);
  if (rules !== null && input.perPaymentCeilingUsd !== undefined) {
    rules = { ...rules, maxPerTxUsd: Math.min(rules.maxPerTxUsd ?? input.perPaymentCeilingUsd, input.perPaymentCeilingUsd) };
  }

  let limits: WalletStatus["limits"] = { per_payment_usd: null, per_24h_usd: null };
  let canSpend: bigint | null = null;
  let used: bigint | null = null;
  let unconfirmed: WalletStatus["unconfirmed"] = null;

  if (ledger !== null) {
    const counted = ledger.rows.filter((row) => ledgerRowsToSpendRecords([row], nowMs).length === 1);
    used = sum(counted);
    const { olderMicros, ...open } = unconfirmedOf(ledger.rows, nowMs);
    unconfirmed = open;
    if (olderMicros > 0n) notes.push(`$${open.older_than_24h_usd} is older than 24 hours and no longer counts toward the limit.`);
    if (rules !== null && balance !== null && ledgerRead?.problem === null) {
      try {
        canSpend = least(balance, allowance(rules, counted, nowMs));
      } catch {
        // A cap too large for whole micro-dollars. A payment is refused on it as well.
        problems.push("spend_rules_invalid");
        rules = null;
      }
    }
  }
  if (rules !== null) {
    try {
      limits = {
        per_payment_usd: rules.maxPerTxUsd === undefined ? null : decimal(usdCapToMicros(rules.maxPerTxUsd)),
        per_24h_usd: rules.maxPerDayUsd === undefined ? null : decimal(usdCapToMicros(rules.maxPerDayUsd)),
      };
    } catch {
      problems.push("spend_rules_invalid");
    }
    if (rules.expiresAt !== undefined && nowMs >= Date.parse(rules.expiresAt)) notes.push(RULES_EXPIRED_NOTE);
  }

  return {
    address,
    rails: [
      {
        network: CHAIN_PROFILES.base.network,
        asset: "USDC",
        address,
        balance: balance === null ? null : decimal(balance),
        balance_error: balance === null ? "rpc_unreadable" : null,
      },
    ],
    limits,
    used_24h_usd: used === null ? null : decimal(used),
    can_spend_usd: canSpend === null ? null : decimal(canSpend),
    unconfirmed,
    problems,
    notes,
  };
}

/**
 * The status of the wallet in `keyFile`. A key file that is refused has no address to report, so this throws
 * {@link WalletFileError} with the refusal code.
 */
export async function readWalletStatus(input: {
  keyFile: string;
  rulesPath: string;
  spendDir: string;
  rpcUrl?: string;
  fetch?: typeof fetch;
  nowMs?: () => number;
}): Promise<WalletStatus> {
  const key = await readWalletKeyFile(input.keyFile);
  if (!key.ok) throw new WalletFileError(key.reason);
  const { keyFile: _keyFile, ...sources } = input;
  return readWalletStatusForAddress(key.address, sources);
}

const UNREAD = "could not be read. This does not mean zero.";

function limitsLine(status: WalletStatus): string {
  const { per_payment_usd: one, per_24h_usd: day } = status.limits;
  if (day !== null) return `Limits      ${one === null ? "" : `$${one} per payment, `}$${day} per 24 hours`;
  if (status.problems.includes("spend_rules_not_set") || status.problems.includes("spend_rules_off")) {
    return "Limits      No 24-hour limit is set.";
  }
  return "Limits: could not be read.";
}

function unconfirmedLine(open: WalletStatus["unconfirmed"]): string {
  if (open === null) return `Unconfirmed: ${UNREAD}`;
  if (open.count === 0) return "Unconfirmed $0.00";
  const protect = open.protect_count > 0 ? ` (Protect: ${open.protect_count})` : "";
  return open.count === 1
    ? `Unconfirmed $${open.usd} in 1 payment${protect}. It may be paid or returned.`
    : `Unconfirmed $${open.usd} in ${open.count} payments${protect}. Each may be paid or returned.`;
}

/** One payment can take less than what is left, so the limit of a payment is named next to it. */
function canSpendLine(now: string, perPayment: string | null): string {
  return `Can spend   $${now} now${perPayment !== null && Number(perPayment) < Number(now) ? `, up to $${perPayment} per payment` : ""}`;
}

/** The status as plain text, the same for the command line and the MCP tool. */
export function formatWalletStatus(status: WalletStatus): string {
  const balance = status.rails[0]?.balance ?? null;
  return [
    `Address     ${status.address}   (Base, USDC)`,
    balance === null ? `Balance: ${UNREAD}` : `Balance     ${balance} USDC`,
    limitsLine(status),
    status.used_24h_usd === null ? `Used: ${UNREAD}` : `Used        $${status.used_24h_usd} in the last 24 hours`,
    status.can_spend_usd === null
      ? status.problems.includes("spend_ledger_busy")
        ? "Can spend: nothing can be paid now, see below."
        : "Can spend: not known, because it needs the balance, the limits and the amount used."
      : canSpendLine(status.can_spend_usd, status.limits.per_payment_usd),
    unconfirmedLine(status.unconfirmed),
    "Add funds   Send USDC on Base only to the address above.",
    ...status.notes,
  ].join("\n");
}
