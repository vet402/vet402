// ============================================================
// IDENTITY_INDEX_LEASE、IDENTITY_INDEX_LEASE_TTL_SECONDS、identityIndexCaughtUp、IdentityIndexSkippedBody、IdentityIndexRunBody、runIdentityIndexes を export する。
// 入口: IDENTITY_INDEX_LEASE、IDENTITY_INDEX_LEASE_TTL_SECONDS、identityIndexCaughtUp、IdentityIndexSkippedBody、IdentityIndexRunBody、runIdentityIndexes。
// ============================================================
import { acquireLeaseFailClosed } from "@/lib/cron/lease-fail-closed";
import { redactSecretsForLog } from "@/lib/util/log-safe";
import { indexAgentWallets, type AgentWalletIndexResult } from "./agent-wallet-indexer";
import { indexOwnerAgents, type OwnerIndexResult } from "./owner-indexer";
import { indexErc8004StateChains, type Erc8004StateIndexResult, DEFAULT_STATE_TIME_BUDGET_MS } from "./erc8004-state-indexer";
import type { Erc8004ChainIndexResult } from "./erc8004-chain-indexer";

/**
 * `/api/cron/index-owners` の中身（2026-10-31）。所有者索引と WalletSet 索引を、同じ時計・同じ
 * 持ち時間で **並べて** 回す。
 *
 * 2026-11-17: Ethereum・BNB・Base wallet は eth_getLogs の代わりに状態読み（erc8004-state-indexer.ts）。
 * Base の owner はログ索引のまま。
 *
 * 2026-11-30: Base の WalletSet ログ索引（indexAgentWallets）を並べて回す形に戻す。11/17 に外したとき、
 * wallet→agent の逆引き（agent-resolver.ts planTailFromCheckpoints）が信じる checkpoint
 * `identity_registry_wallets` を進める物が無くなり、11/17 08:40 の 58,572,147 で止まった。tip との差が
 * 2 日（AGENT_RESOLVE_TAIL_MAX_DAYS）を超えた後は、素のウォレットの採点が全部 agent_resolve_unavailable
 * で落ちた（週次ベンチマークは 11/18・11/25 とも 500・記録 0 件）。状態読みの周回は、終わるたびに
 * 周回の開始ブロックまでこの checkpoint を進める（erc8004-state-indexer.ts）。ログ索引はそこから tip
 * までの短い尾を毎回埋める。
 */
export const IDENTITY_INDEX_LEASE = "index-owners";
export const IDENTITY_INDEX_LEASE_TTL_SECONDS = 330;

/**
 * Top-level caughtUp for index-owners and scripts/catch-up-owner-index.sh (2026-12-01).
 *
 * The resolver trusts identity_registry_wallets, which the WalletSet log index
 * (indexAgentWallets) advances block by block. The Base wallet state lap only
 * refreshes agents.wallet via getAgentWallet. Treating a finished lap as caught up
 * let catch-up stop while the log checkpoint was still days behind tip — the Nov 17
 * stall that froze bare-wallet scores until the log index caught up again.
 */
export function identityIndexCaughtUp(input: {
  ownerCaughtUp: boolean;
  walletLogCaughtUp: boolean;
}): boolean {
  return input.ownerCaughtUp && input.walletLogCaughtUp;
}

export type IdentityIndexSkippedBody = { ok: true; skipped: "lease_held" } | { ok: false; error: "lease_unverified" };

export type IdentityIndexRunBody = {
  ok: boolean;
  error?: string;
  /** Owner 索引と WalletSet ログ索引が tip に届いたときだけ true（catch-up スクリプトはこの 1 つでループを止める）。 */
  caughtUp: boolean;
  ownerCaughtUp: boolean;
  /** Base WalletSet ログ索引（identity_registry_wallets をブロック単位で進める側）が tip に届いたか。 */
  walletLogCaughtUp: boolean;
  /** どちらかが持ち時間（または壁時計の上限）で止まった回。 */
  stoppedByBudget: boolean;
  /** この回に checkpoint が進んだ量。wallet は WalletSet ログのブロック数、walletState は Base 状態読みの id 数。 */
  blocksAdvanced: { owner: number; wallet: number; walletState: number };
  walletIndex: AgentWalletIndexResult | { error: string };
  /** Base の WalletSet ログ索引（`identity_registry_wallets` を tip へ進める側）。 */
  walletLogIndex?: AgentWalletIndexResult | { error: string };
  /** Ethereum・BNB・Base wallet の状態読み索引。鎖ごとに ok・error。 */
  chainIndexes: Erc8004ChainIndexResult[] | Erc8004StateIndexResult[];
  stateIndexes?: Erc8004StateIndexResult[];
} & Omit<Partial<OwnerIndexResult>, "blocksAdvanced" | "caughtUp">;

const BUDGET_STOPS = new Set(["time_budget", "hard_stop", "write_deadline"]);

/** Goes into the cron answer: an RPC error carries the RPC URL and its key, so it is redacted like a log line. */
function message(reason: unknown): string {
  return redactSecretsForLog(reason instanceof Error ? reason.message : String(reason));
}

function stateToWalletResult(r: Erc8004StateIndexResult): AgentWalletIndexResult | { error: string } {
  if (r.status !== "ok" || r.chain !== "eip155:8453") return { error: r.status === "error" ? r.error : "no_base_state" };
  return {
    fromBlock: r.fromId,
    toBlock: r.toId,
    walletSetEvents: 0,
    upserted: r.walletsWritten,
    caughtUp: r.caughtUp,
    blocksAdvanced: r.idsRead,
    segments: 1,
    partial: r.partial,
    ...(r.stoppedBy ? { stoppedBy: r.stoppedBy } : {}),
  };
}

export async function runIdentityIndexes(input: {
  maxBlocks: bigint;
  segmentBlocks?: bigint;
  timeBudgetMs?: number;
  hardStopMs?: number;
  writeDeadlineMs?: number;
  now?: () => number;
}): Promise<{ status: number; body: IdentityIndexRunBody | IdentityIndexSkippedBody; failures: unknown[] }> {
  const lease = await acquireLeaseFailClosed(IDENTITY_INDEX_LEASE, IDENTITY_INDEX_LEASE_TTL_SECONDS);
  if (!lease.acquired) {
    return lease.reason === "held"
      ? { status: 200, body: { ok: true, skipped: "lease_held" }, failures: [] }
      : { status: 503, body: { ok: false, error: "lease_unverified" }, failures: [] };
  }
  try {
    return await runHoldingLease(input);
  } finally {
    await lease.release();
  }
}

async function runHoldingLease(input: {
  maxBlocks: bigint;
  segmentBlocks?: bigint;
  timeBudgetMs?: number;
  hardStopMs?: number;
  writeDeadlineMs?: number;
  now?: () => number;
}): Promise<{ status: number; body: IdentityIndexRunBody; failures: unknown[] }> {
  const now = input.now ?? Date.now;
  const startedAt = now();
  const stateTimeBudget = Math.min(input.timeBudgetMs ?? DEFAULT_STATE_TIME_BUDGET_MS, DEFAULT_STATE_TIME_BUDGET_MS);
  const ownerShared = {
    maxBlocks: input.maxBlocks,
    segmentBlocks: input.segmentBlocks,
    timeBudgetMs: input.timeBudgetMs,
    hardStopMs: input.hardStopMs,
    writeDeadlineMs: input.writeDeadlineMs,
    startedAt,
    deps: { now },
  };
  const stateShared = {
    timeBudgetMs: stateTimeBudget,
    startedAt,
    deps: { now, env: process.env },
  };

  const [owner, states, walletLog] = await Promise.allSettled([
    indexOwnerAgents(ownerShared),
    indexErc8004StateChains(stateShared),
    indexAgentWallets(ownerShared),
  ]);

  const ownerResult = owner.status === "fulfilled" ? owner.value : null;
  const walletLogResult = walletLog.status === "fulfilled" ? walletLog.value : null;
  const stateResults = states.status === "fulfilled" ? states.value : [];
  const baseState = stateResults.find((r) => r.chain === "eip155:8453");
  const walletResult = baseState ? stateToWalletResult(baseState) : { error: message(states.status === "rejected" ? states.reason : "state_index_missing") };
  const walletLogCaughtUp = walletLogResult?.caughtUp ?? false;

  const errors = [
    owner.status === "rejected" ? `owner: ${message(owner.reason)}` : null,
    states.status === "rejected" ? `state: ${message(states.reason)}` : null,
    walletLog.status === "rejected" ? `walletLog: ${message(walletLog.reason)}` : null,
  ].filter((e): e is string => e !== null);

  const body: IdentityIndexRunBody = {
    ok: errors.length === 0,
    ...(errors.length > 0 ? { error: errors.join("; ") } : {}),
    ...(ownerResult ?? {}),
    caughtUp: identityIndexCaughtUp({
      ownerCaughtUp: ownerResult?.caughtUp ?? false,
      walletLogCaughtUp,
    }),
    ownerCaughtUp: ownerResult?.caughtUp ?? false,
    walletLogCaughtUp,
    stoppedByBudget: [
      ownerResult?.stoppedBy,
      walletLogResult?.stoppedBy,
      "stoppedBy" in walletResult ? walletResult.stoppedBy : undefined,
      ...stateResults.map((s) => (s.status === "ok" ? s.stoppedBy : undefined)),
    ].some((s) => s !== undefined && BUDGET_STOPS.has(s)),
    blocksAdvanced: {
      owner: ownerResult?.blocksAdvanced ?? 0,
      wallet: walletLogResult?.blocksAdvanced ?? 0,
      walletState: "blocksAdvanced" in walletResult ? walletResult.blocksAdvanced : 0,
    },
    walletIndex: walletResult,
    walletLogIndex: walletLog.status === "fulfilled" ? walletLog.value : { error: message(walletLog.reason) },
    chainIndexes: stateResults,
    stateIndexes: stateResults,
  };

  return {
    status: errors.length === 0 ? 200 : 500,
    body,
    failures: [owner, states, walletLog].flatMap((r) => (r.status === "rejected" ? [r.reason] : [])),
  };
}