// ============================================================
// 長い待ちの売り手の測り直し（2026-12-06・SAFE_PAY C1）。/api/cron/l1-long-wait が呼ぶ。
//
// L1_LONG_WAIT_SELLERS の掲載を、1 回 L1_LONG_WAIT_MAX_PER_RUN 件まで、runL1Batch の 1 件指定（onlyEndpointId）で買う。
// 支払い付きの要求の待ちは L1_LONG_WAIT_PAID_TIMEOUT_MS。1 件指定の経路なので、L0 の pass・自分の除外・掃引の窓・
// 日次の予算の予約・売り手ごとの上限は毎日のバッチと同じものが掛かる（上限も署名も変えない）。
//
// 時間: 予算 L1_LONG_WAIT_BATCH_BUDGET_MS を、この呼び出しの開始から数える。次の 1 件は、残りが 1 件の最悪
// （worstCasePurchaseMs(20 秒, 60 秒) = 103 秒）以上あるときだけ始め、runL1Batch にも残りだけを予算として渡す。
// どの 1 件も予算の内で終わるので、190 秒 + 103 秒 = 293 秒 < maxDuration 300 秒。
// 一覧が 3 件以上のときは日ごとに先頭をずらし、全部に順番が回るようにする。
// ============================================================
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { x402Endpoints } from "@/lib/db/schema";
import {
  L1_LONG_WAIT_BATCH_BUDGET_MS,
  L1_LONG_WAIT_MAX_PER_RUN,
  L1_LONG_WAIT_PAID_TIMEOUT_MS,
  L1_REQUEST_TIMEOUT_MS,
} from "./l1-timing";
import { L1_LONG_WAIT_SELLERS, type LongWaitSeller } from "./l1-long-wait-sellers";
import { runL1Batch, worstCasePurchaseMs, type L1BatchSummary } from "./l1-runner";

export type LongWaitItemResult = {
  id: string;
  endpointId: string | null;
  outcome: "ran" | "not_listed" | "deadline";
  attempted?: number;
  settled?: number;
  settleFailed?: number;
  skipped?: number;
  stoppedForDeadline?: boolean;
  disabledReason?: string | null;
};

export type LongWaitRunSummary = {
  listed: number;
  ran: number;
  items: LongWaitItemResult[];
  elapsedMs: number;
  budgetMs: number;
  paidTimeoutMs: number;
};

type RunBatch = (options: Parameters<typeof runL1Batch>[0]) => Promise<L1BatchSummary>;

export type LongWaitDeps = {
  list?: readonly LongWaitSeller[];
  /** 掲載の id（active のときだけ）。無ければ null。 */
  resolveEndpointId?: (seller: LongWaitSeller) => Promise<string | null>;
  runBatch?: RunBatch;
  now?: () => number;
  /** 試験の差し込み（本番は定数）。 */
  timeoutMs?: number;
  paidTimeoutMs?: number;
  budgetMs?: number;
  maxPerRun?: number;
  /** runBatch へそのまま渡す追加の試験の差し込み（fetchImpl など）。 */
  batchExtras?: Omit<NonNullable<Parameters<typeof runL1Batch>[0]>, "onlyEndpointId" | "limit" | "longWaitPaidTimeoutMs" | "batchBudgetMs" | "timeoutMs">;
};

async function resolveActiveEndpointId(seller: LongWaitSeller): Promise<string | null> {
  const db = getDb();
  if (!db) return null;
  const rows = await db
    .select({ id: x402Endpoints.id })
    .from(x402Endpoints)
    .where(
      and(
        eq(x402Endpoints.resourceUrl, seller.resourceUrl),
        eq(sql`upper(coalesce(nullif(${x402Endpoints.method}, ''), 'GET'))`, seller.method.toUpperCase()),
        eq(x402Endpoints.status, "active"),
      ),
    )
    .limit(1);
  return rows[0]?.id ?? null;
}

/** 日ごとに先頭をずらした順（UTC の日の通し番号で回す）。 */
export function rotateForDay<T>(list: readonly T[], dayIndex: number): T[] {
  if (list.length === 0) return [];
  const start = ((dayIndex % list.length) + list.length) % list.length;
  return [...list.slice(start), ...list.slice(0, start)];
}

export async function runL1LongWait(deps: LongWaitDeps = {}): Promise<LongWaitRunSummary> {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const list = deps.list ?? L1_LONG_WAIT_SELLERS;
  const timeoutMs = deps.timeoutMs ?? L1_REQUEST_TIMEOUT_MS;
  const paidTimeoutMs = deps.paidTimeoutMs ?? L1_LONG_WAIT_PAID_TIMEOUT_MS;
  const budgetMs = deps.budgetMs ?? L1_LONG_WAIT_BATCH_BUDGET_MS;
  const maxPerRun = deps.maxPerRun ?? L1_LONG_WAIT_MAX_PER_RUN;
  const resolve = deps.resolveEndpointId ?? resolveActiveEndpointId;
  const runBatch: RunBatch = deps.runBatch ?? runL1Batch;
  const worst = worstCasePurchaseMs(timeoutMs, paidTimeoutMs);

  const items: LongWaitItemResult[] = [];
  let ran = 0;
  const ordered = rotateForDay(list, Math.floor(startedAt / 86_400_000));
  for (const seller of ordered) {
    if (ran >= maxPerRun) break;
    const remaining = budgetMs - (now() - startedAt);
    if (remaining < worst) {
      items.push({ id: seller.id, endpointId: null, outcome: "deadline" });
      break;
    }
    const endpointId = await resolve(seller);
    if (!endpointId) {
      items.push({ id: seller.id, endpointId: null, outcome: "not_listed" });
      continue;
    }
    const left = budgetMs - (now() - startedAt);
    if (left < worst) {
      items.push({ id: seller.id, endpointId, outcome: "deadline" });
      break;
    }
    const s = await runBatch({
      ...(deps.batchExtras ?? {}),
      onlyEndpointId: endpointId,
      limit: 1,
      timeoutMs,
      longWaitPaidTimeoutMs: paidTimeoutMs,
      batchBudgetMs: left,
    });
    ran++;
    items.push({
      id: seller.id,
      endpointId,
      outcome: "ran",
      attempted: s.attempted,
      settled: s.settled,
      settleFailed: s.settleFailed,
      skipped: s.skipped,
      stoppedForDeadline: s.stoppedForDeadline,
      disabledReason: s.disabledReason ?? null,
    });
  }
  return { listed: list.length, ran, items, elapsedMs: now() - startedAt, budgetMs, paidTimeoutMs };
}
