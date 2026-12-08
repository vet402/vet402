// ============================================================
// x402 Base USDC 着金の集計（除外・日次・決定的並び）。
// ============================================================
import { getAddress, type Address } from "viem";
import { BASE_CHAIN_ID, USDC } from "@/lib/x402/base-usdc";
import { sql } from "drizzle-orm";
import { vet402BaseUsdcPayToAddresses, vet402LedgerMatchedPayToAddresses } from "@/lib/kpi/payto";
import { rowsOf } from "@/lib/settlements/upsert";
import { getDb } from "@/lib/db/client";
import {
  activeBlindOwnPayerAddressesBaseFromDb,
  exclusionForInboundTransfer,
  vet402OwnPayerAddressesBase,
  vet402OwnPayerAddressesBaseMerged,
} from "@/lib/kpi/own-payers";
import {
  readPayToInboundUsdcWindow,
  type JsonRpcFetch,
  type RawInboundUsdc,
} from "@/lib/kpi/x402-revenue-reader";
import type {
  X402InboundTransfer,
  X402RevenueAggregate,
  X402RevenueDailyRow,
  X402RevenueTotals,
} from "@/lib/kpi/x402-revenue-types";
import { X402_REVENUE_V } from "@/lib/kpi/x402-revenue-types";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseUtcDay(day: string): Date | null {
  if (!DAY_RE.test(day)) return null;
  const t = Date.parse(`${day}T00:00:00.000Z`);
  return Number.isFinite(t) ? new Date(t) : null;
}

export function utcDayFromUnixSeconds(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

function addUnits(a: string, b: string): string {
  return (BigInt(a) + BigInt(b)).toString();
}

function compareTransfers(a: RawInboundUsdc, b: RawInboundUsdc): number {
  const ta = Number(a.timeStamp);
  const tb = Number(b.timeStamp);
  if (ta !== tb) return ta < tb ? -1 : 1;
  const bn = BigInt(a.blockNumber) - BigInt(b.blockNumber);
  if (bn !== 0n) return bn < 0n ? -1 : 1;
  if (a.txHash !== b.txHash) return a.txHash < b.txHash ? -1 : 1;
  const fa = a.from.toLowerCase();
  const fb = b.from.toLowerCase();
  if (fa !== fb) return fa < fb ? -1 : 1;
  // 同じ tx・同じ送り手の Transfer が複数あるとき、入力の順に依らないよう額で並べる。
  const va = BigInt(a.value);
  const vb = BigInt(b.value);
  if (va !== vb) return va < vb ? -1 : 1;
  return 0;
}

export function mapRawToInbound(
  rows: readonly RawInboundUsdc[],
  ownPayers: ReadonlySet<string>,
): X402InboundTransfer[] {
  const sorted = [...rows].sort(compareTransfers);
  return sorted.map((r) => {
    const ex = exclusionForInboundTransfer(r.from, r.to, ownPayers);
    return {
      txHash: r.txHash,
      blockNumber: r.blockNumber,
      blockTimeUtc: new Date(Number(r.timeStamp) * 1000).toISOString().replace(/\.\d{3}Z$/, ".000Z"),
      from: getAddress(r.from),
      to: getAddress(r.to),
      amountUnits: r.value,
      excluded: ex.excluded,
      exclusionReason: ex.excluded ? ex.reason : null,
    };
  });
}

/** x402_overage_payments の1行（rail='x402'・Base）。着信を決済に結びつけるのに使う。 */
export type X402LedgerSettlement = { tx: string; amountAtomic: string; isOwnWallet: boolean };

/**
 * 照合つきの受取への着信のうち、x402 の決済の記録と tx・額が一致するものだけを残す。
 * 記録の無い着信（個人の入金・手で送った額）は数えない。is_own_wallet の行の tx を ownTx に返す。
 */
export function keepLedgerMatchedTransfers(
  raw: readonly RawInboundUsdc[],
  ledgerPayTos: readonly string[],
  ledger: readonly X402LedgerSettlement[],
): { kept: RawInboundUsdc[]; ownTx: Set<string>; droppedUnmatched: number } {
  const payTos = new Set(ledgerPayTos.map((a) => a.toLowerCase()));
  const byTx = new Map<string, X402LedgerSettlement>();
  for (const l of ledger) byTx.set(l.tx.toLowerCase(), l);
  const kept: RawInboundUsdc[] = [];
  const ownTx = new Set<string>();
  let droppedUnmatched = 0;
  for (const r of raw) {
    if (!payTos.has(r.to.toLowerCase())) {
      kept.push(r);
      continue;
    }
    const hit = byTx.get(r.txHash.toLowerCase());
    if (!hit || hit.amountAtomic !== r.value) {
      droppedUnmatched += 1;
      continue;
    }
    kept.push(r);
    if (hit.isOwnWallet) ownTx.add(r.txHash.toLowerCase());
  }
  return { kept, ownTx, droppedUnmatched };
}

/** 台帳で自社の財布とされた払い（is_own_wallet）を除外にする。 */
export function markLedgerOwn(transfers: X402InboundTransfer[], ownTx: ReadonlySet<string>): X402InboundTransfer[] {
  return transfers.map((t) =>
    !t.excluded && ownTx.has(t.txHash.toLowerCase())
      ? { ...t, excluded: true, exclusionReason: "own_wallet_ledger" }
      : t,
  );
}

async function readX402Settlements(
  db: NonNullable<ReturnType<typeof getDb>>,
  from: Date,
  toEx: Date,
): Promise<X402LedgerSettlement[]> {
  // 読み取りだけ。settle の記帳は Transfer のブロック時刻と前後するので1日ずつ広げる。
  const rows = rowsOf<{ tx: string; amount_atomic: string; is_own_wallet: boolean }>(
    await db.execute(sql`
      SELECT tx, amount_atomic, is_own_wallet FROM x402_overage_payments
      WHERE rail = 'x402' AND network = ${`eip155:${BASE_CHAIN_ID}`}
        AND settled_at >= ${new Date(from.getTime() - 86_400_000).toISOString()}::timestamptz
        AND settled_at < ${new Date(toEx.getTime() + 86_400_000).toISOString()}::timestamptz
    `),
  );
  return rows.map((r) => ({ tx: r.tx, amountAtomic: String(r.amount_atomic), isOwnWallet: r.is_own_wallet === true }));
}

export function aggregateDaily(transfers: readonly X402InboundTransfer[]): X402RevenueDailyRow[] {
  const byDay = new Map<string, X402RevenueDailyRow>();
  for (const t of transfers) {
    const day = utcDayFromUnixSeconds(Math.floor(Date.parse(t.blockTimeUtc) / 1000));
    let row = byDay.get(day);
    if (!row) {
      row = {
        day,
        transferCount: 0,
        amountUnits: "0",
        excludedTransferCount: 0,
        excludedAmountUnits: "0",
      };
      byDay.set(day, row);
    }
    row.transferCount += 1;
    row.amountUnits = addUnits(row.amountUnits, t.amountUnits);
    if (t.excluded) {
      row.excludedTransferCount += 1;
      row.excludedAmountUnits = addUnits(row.excludedAmountUnits, t.amountUnits);
    }
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

export function computeTotals(transfers: readonly X402InboundTransfer[]): X402RevenueTotals {
  let transferCount = 0;
  let amountUnits = "0";
  let excludedTransferCount = 0;
  let excludedAmountUnits = "0";
  for (const t of transfers) {
    transferCount += 1;
    amountUnits = addUnits(amountUnits, t.amountUnits);
    if (t.excluded) {
      excludedTransferCount += 1;
      excludedAmountUnits = addUnits(excludedAmountUnits, t.amountUnits);
    }
  }
  const includedTransferCount = transferCount - excludedTransferCount;
  const includedAmountUnits = (BigInt(amountUnits) - BigInt(excludedAmountUnits)).toString();
  return {
    transferCount,
    amountUnits,
    excludedTransferCount,
    excludedAmountUnits,
    includedTransferCount,
    includedAmountUnits,
  };
}

async function ownPayersForKpi(env?: NodeJS.ProcessEnv): Promise<ReadonlySet<string>> {
  const db = getDb();
  if (!db) return vet402OwnPayerAddressesBase(env);
  return vet402OwnPayerAddressesBaseMerged(db, env);
}

export type FetchX402RevenueOptions = {
  budgetMs?: number;
  ownPayers?: ReadonlySet<string>;
  env?: NodeJS.ProcessEnv;
  /** 公開 RPC の差し替え（試験用）。 */
  rpcUrl?: string;
  fetchImpl?: JsonRpcFetch;
  skipAlchemy?: boolean;
  /** x402_overage_payments の差し替え（試験用）。 */
  ledger?: readonly X402LedgerSettlement[];
};

/**
 * 公開索引から着金を読み、除外後の日次集計を返す。
 * 索引が読めない payTo が 1 つでもあれば全体を unreadable（件数 0 と混ぜない）。
 */
export async function fetchX402RevenueAggregate(
  periodStart: string,
  periodEndExclusive: string,
  options: FetchX402RevenueOptions = {},
): Promise<X402RevenueAggregate> {
  const from = parseUtcDay(periodStart);
  const toEx = parseUtcDay(periodEndExclusive);
  const fullPayTos = vet402BaseUsdcPayToAddresses().map((a) => getAddress(a));
  const ledgerPayTos = vet402LedgerMatchedPayToAddresses(options.env).map((a) => getAddress(a));
  const payTos = [...fullPayTos, ...ledgerPayTos];
  const base: X402RevenueAggregate = {
    v: X402_REVENUE_V,
    readStatus: "unreadable",
    periodStart,
    periodEndExclusive,
    chainId: BASE_CHAIN_ID,
    asset: USDC,
    payToAddresses: payTos,
    ledgerMatchedPayToAddresses: ledgerPayTos,
    source: null,
    readThroughUtc: null,
    periodComplete: false,
    daily: [],
    totals: {
      transferCount: null,
      amountUnits: null,
      excludedTransferCount: null,
      excludedAmountUnits: null,
      includedTransferCount: null,
      includedAmountUnits: null,
    },
    transfers: [],
  };

  if (!from || !toEx || from >= toEx) {
    return { ...base, readDetail: "invalid_period" };
  }

  const dbConn = getDb();
  const ownPayers = options.ownPayers ?? (await ownPayersForKpi(options.env));
  const rawAll: RawInboundUsdc[] = [];
  let source: "alchemy" | "public_rpc" | null = null;
  let readThroughSec = Infinity;
  const details: string[] = [];

  for (const payTo of payTos) {
    const read = await readPayToInboundUsdcWindow(payTo as Address, from, toEx, {
      budgetMs: options.budgetMs,
      rpcUrl: options.rpcUrl,
      fetchImpl: options.fetchImpl,
      skipAlchemy: options.skipAlchemy,
    });
    if (!read.ok) {
      details.push(`${payTo}:${read.detail}`);
      continue;
    }
    source = source ?? read.source;
    if (read.source !== source) {
      details.push(`${payTo}:mixed_sources`);
      continue;
    }
    rawAll.push(...read.transfers);
    readThroughSec = Math.min(readThroughSec, read.readThroughSec);
  }

  // 照合つきの受取は決済の記録が読めないと数えられない（0 と混ぜない）。
  let ledger: X402LedgerSettlement[] = [];
  if (ledgerPayTos.length > 0) {
    if (options.ledger) ledger = [...options.ledger];
    else if (!dbConn) details.push("x402_overage_payments:no_database");
    else {
      try {
        ledger = await readX402Settlements(dbConn, from, toEx);
      } catch (err) {
        details.push(`x402_overage_payments:${err instanceof Error ? err.name : "error"}`);
      }
    }
  }

  if (details.length > 0) {
    return { ...base, readDetail: details.join(";") };
  }

  const matched = keepLedgerMatchedTransfers(rawAll, ledgerPayTos, ledger);
  const transfers = markLedgerOwn(mapRawToInbound(matched.kept, ownPayers), matched.ownTx);
  const daily = aggregateDaily(transfers);
  const totals = computeTotals(transfers);
  const activeBlind = dbConn ? await activeBlindOwnPayerAddressesBaseFromDb(dbConn) : new Set<string>();
  const transfersForStdout = transfers.filter((t) => !activeBlind.has(t.from.toLowerCase()));

  return {
    ...base,
    readStatus: "ok",
    source,
    readThroughUtc: Number.isFinite(readThroughSec) ? new Date(readThroughSec * 1000).toISOString() : null,
    periodComplete: Number.isFinite(readThroughSec) && readThroughSec * 1000 >= toEx.getTime(),
    daily,
    totals,
    transfers: transfersForStdout,
  };
}

/** テスト・買い手再計算用: 生の着金行から集計だけ行う。 */
export function buildX402RevenueFromRaw(
  periodStart: string,
  periodEndExclusive: string,
  raw: readonly RawInboundUsdc[],
  ownPayers: ReadonlySet<string>,
  source: "alchemy" | "public_rpc",
  readThroughUtc: string | null = null,
  ledger: readonly X402LedgerSettlement[] = [],
  env: NodeJS.ProcessEnv = process.env,
): X402RevenueAggregate {
  const ledgerPayTos = vet402LedgerMatchedPayToAddresses(env).map((a) => getAddress(a));
  const payTos = [...vet402BaseUsdcPayToAddresses().map((a) => getAddress(a)), ...ledgerPayTos];
  const matched = keepLedgerMatchedTransfers(raw, ledgerPayTos, ledger);
  const transfers = markLedgerOwn(mapRawToInbound(matched.kept, ownPayers), matched.ownTx);
  return {
    v: X402_REVENUE_V,
    readStatus: "ok",
    periodStart,
    periodEndExclusive,
    chainId: BASE_CHAIN_ID,
    asset: USDC,
    payToAddresses: payTos,
    ledgerMatchedPayToAddresses: ledgerPayTos,
    source,
    readThroughUtc,
    periodComplete:
      readThroughUtc !== null && Date.parse(readThroughUtc) >= Date.parse(`${periodEndExclusive}T00:00:00.000Z`),
    daily: aggregateDaily(transfers),
    totals: computeTotals(transfers),
    transfers,
  };
}