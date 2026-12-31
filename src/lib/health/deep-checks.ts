// ============================================================
// DeepHealthStatus、deepFailureIsCritical、DeepHealthResult、runDeepHealthChecks を export する。
// 入口: DeepHealthStatus、deepFailureIsCritical、DeepHealthResult、runDeepHealthChecks。
// ============================================================
import { sql } from "drizzle-orm";
import { AGENT_RESOLVE_TAIL_MAX_DAYS } from "@/lib/chain/agent-resolve-window";
import { SECONDS_PER_DAY } from "@/lib/chain/block-clock";
import { chainClock, DEFAULT_CHAIN_ID } from "@/lib/chain/chains";
import { FEEDBACK_TAIL_MAX_DAYS } from "@/lib/chain/feedback-window";
import { getProductionEnvErrors } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { getFeedbackIndexerStatus } from "@/lib/db/feedback-index";
import {
  AGENT_WALLET_INDEX_CHECKPOINT,
  getIndexerCheckpoint,
  getOwnerIndexerLagThreshold,
  getOwnerIndexerStatus,
} from "@/lib/db/owner-index";
import { isSpendingHalted } from "@/lib/observatory/kill-switch";
import { runScoringProbe } from "./scoring-probe";
import { blockScheduleVerdict, indexLag, SETTLEMENTS_INDEX_MAX_LAG_SECONDS } from "./index-lag";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export type DeepHealthStatus = "ok" | "degraded";

/**
 * Which deep-check results are fatal (HTTP 503 on `?deep=1`).
 *
 * A missing input that still produced a score (`scoring=degraded`), an indexer
 * that is behind, and a chain read that failed to report lag are warnings.
 * They do not take the poller down. `scoring=error` (no score) does.
 * `settlements_index=error` (the checkpoint read threw) stays a warning: the
 * 2026-09-04 alert is for a lag past one day, which is `lagging`.
 */
export function deepFailureIsCritical(check: string, value: string): boolean {
  if (check === "env" && value === "error") return true;
  if (check === "database" && (value === "unconfigured" || value === "error")) return true;
  if (check === "rpc" && value === "error") return true;
  if (check === "block_schedule" && value === "drift") return true;
  if (check === "scoring" && value === "error") return true;
  if (check === "settlements_index" && value === "lagging") return true;
  if (check === "protect_terms_fetch" && value === "stale") return true;
  return false;
}

export type DeepHealthResult = {
  status: DeepHealthStatus;
  /** True only when env / DB / RPC critical checks fail — drives HTTP 503. */
  criticalFailure: boolean;
  checks: Record<string, string>;
  /** Opaque flag for clients; details stay in server logs. */
  env?: { ok: false };
  indexer?: {
    scope: string;
    lastBlock: string | null;
    chainTipAtRun: string | null;
    liveTip: string | null;
    blocksBehind: string | null;
    lagThreshold: string;
    caughtUp: boolean;
    indexedAgentRows: number;
  };
};

export async function runDeepHealthChecks(): Promise<DeepHealthResult> {
  const checks: Record<string, string> = {};
  let criticalFailure = false;

  const envErrors = getProductionEnvErrors();
  if (envErrors.length > 0) {
    checks.env = "error";
    if (deepFailureIsCritical("env", checks.env)) criticalFailure = true;
    for (const message of envErrors) {
      logServerErrorSafe("deep-health env", message);
    }
  } else {
    checks.env = "ok";
  }

  try {
    const db = getDb();
    if (!db) {
      checks.database = "unconfigured";
      if (deepFailureIsCritical("database", checks.database)) criticalFailure = true;
    } else {
      await db.execute(sql`SELECT 1`);
      checks.database = "ok";
    }
  } catch {
    checks.database = "error";
    if (deepFailureIsCritical("database", checks.database)) criticalFailure = true;
  }

  let liveTip: bigint | undefined;
  // 2026-11-07: every lag below is judged in chain time through this clock (Base: exact schedule).
  const clock = chainClock(DEFAULT_CHAIN_ID);
  let scheduleDrift = false;
  try {
    const { getPublicClient } = await import("@/lib/chain/client");
    const client = getPublicClient();
    liveTip = await client.getBlockNumber();
    checks.rpc = "ok";
    // The schedule is only right until Base changes its block time again. One
    // real block tells us; a drift means every day-window is the wrong length,
    // which no other check would notice (the 2026-11-05 change went unnoticed for ~32 h).
    try {
      const latest = await client.getBlock({ blockTag: "latest" });
      const verdict = blockScheduleVerdict(latest.number, Number(latest.timestamp));
      checks.block_schedule_drift_s = String(verdict.driftSeconds);
      scheduleDrift = verdict.drift;
      checks.block_schedule = scheduleDrift ? "drift" : "ok";
      // Critical, not just degraded: a degraded 200 passes smoke-production.sh and
      // monitor-health, and a wrong schedule silently mis-sizes every day-window.
      if (deepFailureIsCritical("block_schedule", checks.block_schedule)) {
        criticalFailure = true;
        logServerErrorSafe("deep-health block_schedule", `Base block time no longer matches BASE_BLOCK_TIME_SCHEDULE: ${verdict.driftSeconds}s at ${latest.number}`);
      }
    } catch {
      checks.block_schedule = "unknown";
    }
  } catch {
    checks.rpc = "error";
    if (deepFailureIsCritical("rpc", checks.rpc)) criticalFailure = true;
  }

  // The check that actually matters. `rpc` above only proves the endpoint can
  // answer eth_getBlockNumber — it stayed green throughout the 2026-08-12
  // outage, while eth_getLogs failed and every score on the site timed out.
  // Probing the real scoreAgentById() path is the only way this endpoint can
  // tell the truth about the product's core capability.
  const scoring = await runScoringProbe();
  checks.scoring = scoring.status;
  checks.scoring_latency_ms = String(scoring.latencyMs);
  if (deepFailureIsCritical("scoring", scoring.status)) {
    criticalFailure = true;
  } else if (scoring.unavailable.length > 0) {
    checks.scoring_unavailable = scoring.unavailable.join(",");
  }

  const indexerStatus = await getOwnerIndexerStatus(
    liveTip !== undefined ? { liveTip } : undefined,
  );
  const lagThreshold = getOwnerIndexerLagThreshold(liveTip);
  let indexerPayload: DeepHealthResult["indexer"];

  if (!indexerStatus) {
    checks.owner_indexer = "unconfigured";
    // Missing checkpoint during cold start is informational, not a critical outage.
  } else {
    indexerPayload = {
      scope: indexerStatus.scope,
      lastBlock: indexerStatus.lastBlock?.toString() ?? null,
      chainTipAtRun: indexerStatus.chainTipAtRun?.toString() ?? null,
      liveTip: indexerStatus.liveTip?.toString() ?? null,
      blocksBehind: indexerStatus.blocksBehind?.toString() ?? null,
      lagThreshold: lagThreshold.toString(),
      caughtUp: indexerStatus.caughtUp,
      indexedAgentRows: indexerStatus.indexedAgentRows,
    };

    if (indexerStatus.blocksBehind !== null && indexerStatus.blocksBehind > lagThreshold) {
      checks.owner_indexer = "lagging";
    } else if (!indexerStatus.caughtUp) {
      checks.owner_indexer = "partial";
    } else {
      checks.owner_indexer = "ok";
    }
  }

  // The feedback index is now load-bearing for a verdict: when it stops
  // advancing, the unindexed tail eventually exceeds what the request path is
  // allowed to scan, `fetchRecentFeedbackStats` degrades, and every agent goes
  // back to BLOCK — the exact outage this indexer was built to end. That
  // failure is loud in the verdicts but silent in the infrastructure, so the
  // lag is reported here where a human is already looking.
  try {
    const feedbackStatus = await getFeedbackIndexerStatus(
      liveTip !== undefined ? { liveTip } : undefined,
    );
    if (!feedbackStatus) {
      checks.feedback_indexer = "unconfigured";
    } else {
      const behind = feedbackStatus.blocksBehind;
      checks.feedback_indexer_blocks_behind = behind?.toString() ?? "unknown";
      // Past this the tail is wider than the live scan will attempt, so the
      // signal is unavailable rather than merely stale. Measured in time (2 days).
      if (behind !== null && liveTip !== undefined) {
        const lag = indexLag(clock, liveTip - behind, liveTip, FEEDBACK_TAIL_MAX_DAYS * SECONDS_PER_DAY);
        checks.feedback_indexer_seconds_behind = String(lag.secondsBehind);
        checks.feedback_indexer = lag.lagging ? "lagging" : "ok";
      } else {
        checks.feedback_indexer = "ok";
      }
    }
  } catch {
    checks.feedback_indexer = "error";
  }

  // WalletSet 索引（2026-08-13）。wallet→agent の逆引きはここが本体で、遅れが
  // tail の上限を超えた瞬間に resolveAgentIdByWallet は unavailable を返す
  // ——つまり素のウォレット採点が全部落ちる。デプロイ直後は FROM_BLOCK からの
  // backfill 中なので "lagging" が正常であり、その進み具合をここで見る。
  try {
    const walletCheckpoint = await getIndexerCheckpoint(AGENT_WALLET_INDEX_CHECKPOINT);
    if (walletCheckpoint === null) {
      checks.agent_wallet_index = "unconfigured";
    } else {
      const lag =
        liveTip !== undefined
          ? indexLag(clock, walletCheckpoint, liveTip, AGENT_RESOLVE_TAIL_MAX_DAYS * SECONDS_PER_DAY)
          : null;
      checks.agent_wallet_index_blocks_behind = lag?.blocksBehind.toString() ?? "unknown";
      if (lag) checks.agent_wallet_index_seconds_behind = String(lag.secondsBehind);
      checks.agent_wallet_index = lag?.lagging ? "lagging" : "ok";
    }
  } catch {
    checks.agent_wallet_index = "error";
  }

  // 決済索引（§7.2）の停滞。2026-09-04 監査 D: 9/2 20:43 UTC から 17 回連続で失敗していたのに
  // ルートも launchd も ok:true を返し、deep health も見ていなかったので 39 時間素通りした。
  // 1 日分を超えて遅れていたら degraded。2026-11-07: 「1 日」はブロック数（43,200）ではなく
  // チェーンの時間で測る。Base は 0.2 秒ブロックになり、43,200 ブロックは 2.4 時間しかない。
  try {
    const settlementsCheckpoint = await getIndexerCheckpoint("settlements:eip155:8453");
    if (settlementsCheckpoint === null) {
      checks.settlements_index = "unconfigured";
    } else {
      const lag =
        liveTip !== undefined
          ? indexLag(clock, settlementsCheckpoint, liveTip, SETTLEMENTS_INDEX_MAX_LAG_SECONDS)
          : null;
      checks.settlements_index_blocks_behind = lag?.blocksBehind.toString() ?? "unknown";
      if (lag) checks.settlements_index_seconds_behind = String(lag.secondsBehind);
      checks.settlements_index = lag?.lagging ? "lagging" : "ok";
      if (deepFailureIsCritical("settlements_index", checks.settlements_index)) criticalFailure = true;
    }
  } catch {
    checks.settlements_index = "error";
  }

  // 2026-11-08: every indexed chain's block interval, measured from two real blocks, against the
  // number its windows assume. Not critical (a changed interval is not an outage, and /api/health
  // must not move): scripts/uptime-cron.sh reads this value and writes ALERTS once per change.
  try {
    const { readChainFreshness } = await import("@/lib/health/chain-freshness");
    const freshness = await readChainFreshness();
    if (freshness === null) {
      checks.block_interval = "unknown";
    } else {
      const drifted = freshness.filter((r) => r.interval === "drift").map((r) => r.label);
      checks.block_interval = drifted.length > 0 ? `drift:${drifted.join("+")}` : "ok";
    }
  } catch {
    checks.block_interval = "unknown";
  }

  // 実行時の支出停止スイッチの現在値（2026-09-05 監査 P0・kill-switch.ts）。
  // **degraded にはしない**——停止は障害ではなく運用者の意思決定で、正常な
  // 状態のひとつ。だが「なぜ L1 が 1 件も買っていないのか」を調べる人が
  // 最初に見る場所なので、ここに出す。理由の文言は載せない（このボディは
  // admin 越しでも本文が広く回覧されうる）。
  try {
    const halt = await isSpendingHalted();
    checks.spending_halt = halt.halted ? "halted" : "off";
  } catch {
    checks.spending_halt = "unknown";
  }

  const { protectTermsFetchEnabled } = await import("@/lib/protect-terms/config");
  if (protectTermsFetchEnabled()) {
    try {
      const { protectTermsMonitorStale } = await import("@/lib/protect-terms/store");
      const terms = await protectTermsMonitorStale();
      checks.protect_terms_fetch = terms;
      if (deepFailureIsCritical("protect_terms_fetch", checks.protect_terms_fetch)) criticalFailure = true;
    } catch {
      checks.protect_terms_fetch = "error";
    }
  }

  return {
    // A cautious-but-working score is not "ok" — it means an upstream is down
    // and every verdict it produces is being forced conservative.
    status: criticalFailure || scoring.status !== "ok" ? "degraded" : "ok",
    criticalFailure,
    checks,
    ...(envErrors.length > 0 ? { env: { ok: false as const } } : {}),
    ...(indexerPayload ? { indexer: indexerPayload } : {}),
  };
}
