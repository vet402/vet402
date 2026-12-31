// 売り手申し込みの購入が届いた直後に、その出品だけ L0 を 1 回回す（l1-purchase cron の末尾）。
import type { NeonHttpDatabase } from "drizzle-orm/neon-http";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type * as schema from "@/lib/db/schema";
import { rowsOf } from "@/lib/settlements/upsert";
import { publicPurchaseVisible } from "./blind";
import { notPathTemplateSql } from "./path-template";
import { loadProbeTargetFrom, writeProbeWithTransitionRow, type PriorityRetestDb } from "./priority-retest";
import type { probeEndpoint, ProbeResult } from "./l0-probe";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { L0_PROBE_DB_BUDGET_MS, L0_PROBE_REQUEST_LIMIT_MS } from "./l0-coverage7d";
import { withTotalLimit, TOTAL_LIMIT_EXCEEDED } from "./reprobe-priority";
import { DELIVERY_LEDGER_ENDPOINT_SOURCE } from "./delivery-ledger-source";
import {
  SELLER_RETEST_REQUEST_SOURCE,
  l0SellerRetestUnpaidHttp,
  sellerRetestRequestById,
  sellerRetestRequestCatalog,
} from "./seller-retest-requests";

/** runL1Batch の後に seller probe を始めてよい上限（ルート開始から）。 */
export const L1_PURCHASE_SELLER_PROBE_START_CUTOFF_MS = 240_000;
/** HTTP 応答の締め（ルート開始から。maxDuration 300 より短い）。 */
export const L1_PURCHASE_ROUTE_RETURN_DEADLINE_MS = 285_000;

export const SELLER_REQUEST_PROBE_MAX_PER_RUN = 10;
export const SELLER_REQUEST_PROBE_CONCURRENCY = 2;
export const SELLER_REQUEST_PROBE_SELECT_TIMEOUT_MS = 30_000;
const WINDOW_HOURS = 24;

type ObservatoryDb = NonNullable<ReturnType<typeof getDb>>;

async function executeWithLocalStatementTimeout(db: ObservatoryDb, timeoutMs: number, query: SQL) {
  const ms = Math.max(1, Math.floor(timeoutMs));
  const setCap = sql`SELECT set_config('statement_timeout', ${String(ms)}, true)`;
  if (typeof (db as { batch?: unknown }).batch === "function") {
    const neon = db as NeonHttpDatabase<typeof schema>;
    const [, result] = await neon.batch([neon.execute(setCap), neon.execute(query)]);
    return result;
  }
  return await (db as PostgresJsDatabase<typeof schema>).transaction(async (tx) => {
    await tx.execute(setCap);
    return await tx.execute(query);
  });
}

export type SellerRequestProbeRow = {
  endpointId: string;
  purchaseId: string;
  attemptedAt: Date;
  payer: string;
  sellerRequestId: string;
  source: string | null;
};

export type SellerRequestProbeSummary = {
  skipped: string | null;
  probed: number;
  failed: number;
  reason?: string;
};

export type SellerRequestProbeDeps = {
  db?: PriorityRetestDb | null;
  nowMs?: () => number;
  routeStartedAtMs?: number;
  routeReturnDeadlineMs?: number;
  laneHoldMs?: number;
  probeStartCutoffMs?: number;
  probe?: (target: Parameters<typeof probeEndpoint>[0]) => Promise<ProbeResult>;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  loadProbeTarget?: (endpointId: string) => Promise<Parameters<typeof probeEndpoint>[0] | null>;
  writeProbe?: (endpointId: string, result: ProbeResult, sellerRequestId: string) => Promise<void>;
  resolveProbeTarget?: (row: SellerRequestProbeRow, base: Parameters<typeof probeEndpoint>[0]) => Parameters<typeof probeEndpoint>[0] | null;
};

function sellerRequestCatalogSql(): SQL {
  const catalogIds = sellerRetestRequestCatalog().map((r) => r.id);
  return sql`ARRAY[${sql.join(catalogIds.map((id) => sql`${id}`), sql`, `)}]::text[]`;
}

function eligibleSellerRequestPurchaseSql(): SQL {
  const catalog = sellerRequestCatalogSql();
  return sql`(
    e.source NOT IN (${SELLER_RETEST_REQUEST_SOURCE}, ${DELIVERY_LEDGER_ENDPOINT_SOURCE})
    OR (
      btrim(coalesce(pu.payer, '')) <> ''
      AND pu.raw_response_meta->>'sellerRequestId' = ANY(${catalog})
    )
  )`;
}

/** 候補 SELECT（1 文・statement_timeout 付き）。endpoint ごとに 1 購入行・attempted_at 新しい順・最大 10（失敗が続く古い行が、いま買った行の枠をふさがない）。 */
export async function selectSellerRequestProbeCandidates(db: PriorityRetestDb, limit = SELLER_REQUEST_PROBE_MAX_PER_RUN): Promise<SellerRequestProbeRow[]> {
  const rows = rowsOf<Record<string, unknown>>(
    await executeWithLocalStatementTimeout(
      db as ObservatoryDb,
      SELLER_REQUEST_PROBE_SELECT_TIMEOUT_MS,
      sql`
        SELECT endpoint_id, purchase_id, attempted_at, payer, seller_request_id, source
        FROM (
          SELECT DISTINCT ON (pu.endpoint_id)
            pu.endpoint_id::text AS endpoint_id,
            pu.id::text AS purchase_id,
            pu.attempted_at,
            pu.payer,
            pu.raw_response_meta->>'sellerRequestId' AS seller_request_id,
            e.source
          FROM x402_l1_purchases pu
          INNER JOIN x402_endpoints e ON e.id = pu.endpoint_id
          WHERE pu.raw_response_meta->>'sellerRequestId' IS NOT NULL
            AND pu.status IN ('settled', 'settle_claimed')
            AND ${sql.raw(publicPurchaseVisible("pu"))}
            AND pu.attempted_at > now() - make_interval(hours => ${WINDOW_HOURS})
            AND e.status = 'active'
            AND coalesce(e.automated_access_prohibited, false) = false
            AND ${notPathTemplateSql()}
            AND ${eligibleSellerRequestPurchaseSql()}
            AND NOT EXISTS (
              SELECT 1 FROM x402_l0_probes p
              WHERE p.endpoint_id = pu.endpoint_id
                AND p.probed_at > pu.attempted_at
            )
          ORDER BY pu.endpoint_id, pu.attempted_at DESC
        ) one_per_endpoint
        ORDER BY attempted_at DESC
        LIMIT ${limit}
      `,
    ),
  );
  return rows.map((r) => ({
    endpointId: String(r.endpoint_id),
    purchaseId: String(r.purchase_id),
    attemptedAt: new Date(r.attempted_at as string),
    payer: String(r.payer ?? ""),
    sellerRequestId: String(r.seller_request_id),
    source: r.source === null || r.source === undefined ? null : String(r.source),
  }));
}

async function defaultResolveProbeTarget(
  row: SellerRequestProbeRow,
  base: Parameters<typeof probeEndpoint>[0],
): Promise<Parameters<typeof probeEndpoint>[0] | null> {
  if (row.source !== SELLER_RETEST_REQUEST_SOURCE) return base;
  const req = sellerRetestRequestById(row.sellerRequestId);
  if (!req || !row.payer) return null;
  const unpaid = l0SellerRetestUnpaidHttp(req, row.payer);
  return {
    ...base,
    resourceUrl: unpaid.url,
    method: unpaid.method,
    sellerRetestPostBody: unpaid.postBody,
  };
}

/** 購入の答えを待たせない: DB の待ちも含めて、返す締め切りが来たらそこまでの数で返す。 */
export async function probeRecentSellerRequests(deps: SellerRequestProbeDeps = {}): Promise<SellerRequestProbeSummary> {
  const nowMs = deps.nowMs ?? Date.now;
  const routeStartedAtMs = deps.routeStartedAtMs ?? nowMs();
  const returnDeadline = deps.routeReturnDeadlineMs ?? routeStartedAtMs + L1_PURCHASE_ROUTE_RETURN_DEADLINE_MS;
  const counts = { probed: 0, failed: 0 };
  const work = runSellerRequestProbes({ ...deps, routeStartedAtMs, routeReturnDeadlineMs: returnDeadline }, counts);
  const done = await withTotalLimit(work, returnDeadline - nowMs());
  if (done !== TOTAL_LIMIT_EXCEEDED) return done;
  work.catch(() => {});
  return { skipped: null, ...counts, reason: "route_return_deadline" };
}

async function runSellerRequestProbes(
  deps: SellerRequestProbeDeps & { routeStartedAtMs: number; routeReturnDeadlineMs: number },
  counts: { probed: number; failed: number },
): Promise<SellerRequestProbeSummary> {
  const db = deps.db === undefined ? getDb() : deps.db;
  if (!db) return { skipped: "no_db", probed: 0, failed: 0, reason: undefined };
  const nowMs = deps.nowMs ?? Date.now;
  const returnDeadline = deps.routeReturnDeadlineMs;
  const probeCutoff = deps.probeStartCutoffMs ?? deps.routeStartedAtMs + L1_PURCHASE_SELLER_PROBE_START_CUTOFF_MS;
  if (nowMs() >= probeCutoff) {
    return { skipped: null, probed: 0, failed: 0, reason: "route_probe_cutoff" };
  }

  let candidates: SellerRequestProbeRow[];
  try {
    candidates = await selectSellerRequestProbeCandidates(db);
  } catch (error) {
    logServerErrorSafe("seller-request-probe.select", error);
    return { skipped: "select_failed", probed: 0, failed: 0, reason: undefined };
  }

  const probeFn = deps.probe ?? (async (t) => (await import("./l0-probe")).probeEndpoint(t, { fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs }));
  const loadTarget = deps.loadProbeTarget ?? ((id: string) => loadProbeTargetFrom(db, id));
  const writeProbe =
    deps.writeProbe ??
    ((endpointId: string, result: ProbeResult, sellerRequestId: string) =>
      writeProbeWithTransitionRow(db, endpointId, result, { trigger: "seller_request", sellerRequestId }));
  const resolveTarget = deps.resolveProbeTarget ?? defaultResolveProbeTarget;

  const laneHoldMs = deps.laneHoldMs ?? L0_PROBE_REQUEST_LIMIT_MS + L0_PROBE_DB_BUDGET_MS;
  let next = 0;

  const outOfTime = () => nowMs() >= returnDeadline;
  const canStartAnother = () => nowMs() + laneHoldMs < returnDeadline && nowMs() < probeCutoff;

  async function worker(): Promise<void> {
    for (;;) {
      if (!canStartAnother()) return;
      const i = next++;
      if (i >= candidates.length) return;
      const row = candidates[i]!;
      try {
        const base = await loadTarget(row.endpointId);
        if (!base) {
          counts.failed++;
          continue;
        }
        const target = await resolveTarget(row, base);
        if (!target) {
          counts.failed++;
          continue;
        }
        // 読み込みを待つ間に開始の締め切りを過ぎたら、新しい HTTP は始めない。
        if (!canStartAnother()) return;
        const request = probeFn(target);
        const limited = await withTotalLimit(request, L0_PROBE_REQUEST_LIMIT_MS);
        if (limited === TOTAL_LIMIT_EXCEEDED) {
          request.catch(() => {});
          counts.failed++;
          continue;
        }
        await writeProbe(row.endpointId, limited, row.sellerRequestId);
        counts.probed++;
      } catch (error) {
        counts.failed++;
        logServerErrorSafe("seller-request-probe.item", error);
      }
    }
  }

  const workers = Math.min(SELLER_REQUEST_PROBE_CONCURRENCY, candidates.length);
  if (workers > 0 && !outOfTime()) {
    await Promise.all(Array.from({ length: workers }, () => worker()));
  }

  return { skipped: null, ...counts };
}
