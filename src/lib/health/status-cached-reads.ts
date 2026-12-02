// ============================================================
// /status の集計読み取りキャッシュ（2026-11-16 pmf85 PAGES・F1）。
// ルート layout の nonce で頁は動的のまま、DB 読みだけ Data Cache に載せる。
// unstable_cache は JSON なので Date は ISO 文字列で預け、取り出すときに Date へ戻す。
// ============================================================
import { cache } from "react";
import { unstable_cache } from "next/cache";
import { readChainFreshness, type ChainFreshness } from "@/lib/health/chain-freshness";
import {
  getStatusHistory,
  getStatusHistoryDays,
  getStatusHistoryShell,
  type DaySummary,
  type HealthStatus,
  type StatusHistory,
  type StatusHistoryShell,
} from "@/lib/health/snapshot";

/**
 * Seconds. /status is not an observatory total, so it does not share
 * PUBLIC_READ_REVALIDATE (300). 60s keeps a cold isolate from repeating the
 * 30-day snapshot read and the per-chain block reads on every request.
 * The page prints readAt. The HTML itself stays uncached: the CSP nonce is
 * per request (src/lib/observatory/cached-reads.ts).
 */
export const STATUS_PAGE_REVALIDATE_SECONDS = 60;

export type StatusHistoryRead = StatusHistory & { readAt: string };
export type StatusHistoryShellRead = StatusHistoryShell & { readAt: string };
export type StatusHistoryDaysRead = { days: DaySummary[]; unreadable?: true; readAt: string };
export type ChainFreshnessRead = { rows: ChainFreshness[] | null; readAt: string };

type CachedChainFreshness = Omit<ChainFreshness, "lastIndexedAt"> & { lastIndexedAt: string | null };
type ChainFreshnessCachedPayload = { rows: CachedChainFreshness[]; readAt: string };

export function chainFreshnessToCache(rows: ChainFreshness[]): CachedChainFreshness[] {
  return rows.map((r) => ({ ...r, lastIndexedAt: r.lastIndexedAt ? r.lastIndexedAt.toISOString() : null }));
}

export function chainFreshnessFromCache(rows: CachedChainFreshness[]): ChainFreshness[] {
  return rows.map((r) => ({ ...r, lastIndexedAt: r.lastIndexedAt ? new Date(r.lastIndexedAt) : null }));
}

type StoredStatusHistory = Omit<StatusHistory, "current" | "monitoringSince"> & {
  current: { status: HealthStatus; checkedAt: string } | null;
  monitoringSince: string | null;
};

function statusHistoryToStored(history: StatusHistory): StoredStatusHistory {
  return {
    days: history.days,
    unreadable: history.unreadable,
    current: history.current
      ? { status: history.current.status, checkedAt: history.current.checkedAt.toISOString() }
      : null,
    monitoringSince: history.monitoringSince ? history.monitoringSince.toISOString() : null,
  };
}

function statusHistoryFromStored(stored: StoredStatusHistory): StatusHistory {
  return {
    days: stored.days,
    unreadable: stored.unreadable,
    current: stored.current
      ? { status: stored.current.status, checkedAt: new Date(stored.current.checkedAt) }
      : null,
    monitoringSince: stored.monitoringSince ? new Date(stored.monitoringSince) : null,
  };
}

type StoredShell = {
  current: { status: HealthStatus; checkedAt: string } | null;
  monitoringSince: string | null;
  unreadable?: true;
};

function shellToStored(shell: StatusHistoryShell): StoredShell {
  return {
    unreadable: shell.unreadable,
    current: shell.current
      ? { status: shell.current.status, checkedAt: shell.current.checkedAt.toISOString() }
      : null,
    monitoringSince: shell.monitoringSince ? shell.monitoringSince.toISOString() : null,
  };
}

function shellFromStored(stored: StoredShell): StatusHistoryShell {
  return {
    unreadable: stored.unreadable,
    current: stored.current
      ? { status: stored.current.status, checkedAt: new Date(stored.current.checkedAt) }
      : null,
    monitoringSince: stored.monitoringSince ? new Date(stored.monitoringSince) : null,
  };
}

type StoredDays = { days: DaySummary[]; unreadable?: true };

const statusHistoryShellCached = unstable_cache(
  async (): Promise<{ stored: StoredShell; readAt: string }> => {
    const readAt = new Date().toISOString();
    const shell = await getStatusHistoryShell(30);
    if (shell.unreadable) throw new Error("status-history-shell-unreadable");
    return { stored: shellToStored(shell), readAt };
  },
  ["health:status-history:shell:v4"],
  { revalidate: STATUS_PAGE_REVALIDATE_SECONDS, tags: ["health"] },
);

export async function getStatusHistoryShellCached(_windowDays = 30): Promise<StatusHistoryShellRead> {
  void _windowDays;
  try {
    const { stored, readAt } = await statusHistoryShellCached();
    return { ...shellFromStored(stored), readAt };
  } catch {
    const readAt = new Date().toISOString();
    const shell = await getStatusHistoryShell(30);
    return { ...shell, readAt };
  }
}

const statusHistoryDaysCached = unstable_cache(
  async (): Promise<{ stored: StoredDays; readAt: string }> => {
    const readAt = new Date().toISOString();
    const part = await getStatusHistoryDays(30);
    if (part.unreadable) throw new Error("status-history-days-unreadable");
    return { stored: { days: part.days, unreadable: part.unreadable }, readAt };
  },
  ["health:status-history:days:30d:v4"],
  { revalidate: STATUS_PAGE_REVALIDATE_SECONDS, tags: ["health"] },
);

export async function getStatusHistoryDaysCached(_windowDays = 30): Promise<StatusHistoryDaysRead> {
  void _windowDays;
  try {
    const { stored, readAt } = await statusHistoryDaysCached();
    return { days: stored.days, unreadable: stored.unreadable, readAt };
  } catch {
    const readAt = new Date().toISOString();
    const part = await getStatusHistoryDays(30);
    return { days: part.days, unreadable: part.unreadable, readAt };
  }
}

const statusHistoryCached = unstable_cache(
  async (): Promise<{ stored: StoredStatusHistory; readAt: string }> => {
    const readAt = new Date().toISOString();
    const history = await getStatusHistory(30);
    if (history.unreadable) throw new Error("status-history-unreadable");
    return { stored: statusHistoryToStored(history), readAt };
  },
  ["health:status-history:30d:v3"],
  { revalidate: STATUS_PAGE_REVALIDATE_SECONDS, tags: ["health"] },
);

export async function getStatusHistoryCached(_windowDays = 30): Promise<StatusHistoryRead> {
  void _windowDays;
  try {
    const { stored, readAt } = await statusHistoryCached();
    return { ...statusHistoryFromStored(stored), readAt };
  } catch {
    const readAt = new Date().toISOString();
    const history = await getStatusHistory(30);
    return { ...history, readAt };
  }
}

const chainFreshnessCached = unstable_cache(
  async (): Promise<ChainFreshnessCachedPayload> => {
    const readAt = new Date().toISOString();
    const rows = await readChainFreshness();
    if (rows === null) throw new Error("chain-freshness-unreadable");
    return { rows: chainFreshnessToCache(rows), readAt };
  },
  ["health:chain-freshness:v3"],
  { revalidate: STATUS_PAGE_REVALIDATE_SECONDS, tags: ["health"] },
);

async function getChainFreshnessCachedInner(): Promise<ChainFreshnessRead> {
  try {
    const cached = await chainFreshnessCached();
    return {
      rows: cached.rows ? chainFreshnessFromCache(cached.rows) : null,
      readAt: cached.readAt,
    };
  } catch {
    const readAt = new Date().toISOString();
    const rows = await readChainFreshness();
    return { rows, readAt };
  }
}

/** One call per request from CurrentIndexFreshness and FreshnessTable. */
export const getChainFreshnessCached = cache(getChainFreshnessCachedInner);

/**
 * Cold /status: the shell and chain reads start together while Suspense carries
 * the 30-day window and per-chain RPCs.
 */
export function primeStatusPageReads(): void {
  void getStatusHistoryDaysCached();
  void getChainFreshnessCached();
}