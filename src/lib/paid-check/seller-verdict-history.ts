// ============================================================
// PAID_CHECK_SELLER_HISTORY_WINDOW_DAYS、PAID_CHECK_SELLER_HISTORY_MAX_CHANGES、PAID_CHECK_SELLER_HISTORY_DEDUP_WINDOW_MS、PaidCheckSellerHistoryChange、PaidCheckSellerHistory、dedupePaidCheckSellerHistoryChanges、readPaidCheckSellerVerdictHistory を export する。
// 入口: PAID_CHECK_SELLER_HISTORY_WINDOW_DAYS、PAID_CHECK_SELLER_HISTORY_MAX_CHANGES、PAID_CHECK_SELLER_HISTORY_DEDUP_WINDOW_MS、PaidCheckSellerHistoryChange、PaidCheckSellerHistory、dedupePaidCheckSellerHistoryChanges、readPaidCheckSellerVerdictHistory。
// ============================================================
import { desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import { SITE_URL } from "@/lib/site-url";
import { parseSellerHostParam, sellerHostResourceKeyWhere, sellerHostSql } from "@/lib/sellers/host";
import { publicDeliveryEventVisible } from "@/lib/observatory/delivery-feed";
import { toPublicChange } from "@/lib/observatory/public-change";
import { x402DelistingEvents, x402Endpoints } from "@/lib/db/schema";

/** How far back paid /check history reads published verdict transitions and corrections. */
export const PAID_CHECK_SELLER_HISTORY_WINDOW_DAYS = 366;

/** Cap on history rows returned on a settled paid /check answer (newest first). */
export const PAID_CHECK_SELLER_HISTORY_MAX_CHANGES = 20;

/**
 * Same endpoint, same from/to, one verdict_changed row and one correction_log row
 * inside this window are one transition. The correction row is kept.
 * correct-path-template-fails writes the probe event and the correction in one pass.
 */
export const PAID_CHECK_SELLER_HISTORY_DEDUP_WINDOW_MS = 60_000;

export type PaidCheckSellerHistoryChange = {
  id?: string;
  at: string;
  from: string;
  to: string;
  reason: string;
  evidenceUrl?: string;
};

export type PaidCheckSellerHistory = {
  changes: PaidCheckSellerHistoryChange[];
  window: { days: number };
  asOf: string;
};

function verdictWordFromJson(v: unknown): string | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.word === "string") return o.word;
  if (typeof o.publishedVerdict === "string") return o.publishedVerdict;
  if (typeof o.recommendation === "string") return o.recommendation;
  return null;
}

function rowToHistoryChange(input: {
  id: string;
  at: string;
  from: unknown;
  to: unknown;
  reason: string;
  evidenceUrl?: string;
}): PaidCheckSellerHistoryChange | null {
  const from = verdictWordFromJson(input.from);
  const to = verdictWordFromJson(input.to);
  if (!from || !to || from === to) return null;
  const out: PaidCheckSellerHistoryChange = { id: input.id, at: input.at, from, to, reason: input.reason };
  if (input.evidenceUrl) out.evidenceUrl = input.evidenceUrl;
  return out;
}

async function listVerdictTransitionsForHost(host: string, limit: number): Promise<PaidCheckSellerHistoryChange[]> {
  const db = getDb();
  if (!db) return [];
  const rk = sql`${x402Endpoints.resourceKey}`;
  try {
    const rows = await db
      .select({
        id: x402DelistingEvents.id,
        endpointId: x402DelistingEvents.endpointId,
        eventType: x402DelistingEvents.eventType,
        detectedOn: x402DelistingEvents.detectedOn,
        prevValue: x402DelistingEvents.prevValue,
        newValue: x402DelistingEvents.newValue,
        createdAt: x402DelistingEvents.createdAt,
        resourceKey: x402Endpoints.resourceKey,
      })
      .from(x402DelistingEvents)
      .innerJoin(x402Endpoints, eq(x402DelistingEvents.endpointId, x402Endpoints.id))
      .where(
        sql`${sellerHostSql(rk)} = ${host}::text
            AND ${x402DelistingEvents.eventType} = 'verdict_changed'
            AND ${x402DelistingEvents.createdAt} >= now() - make_interval(days => ${PAID_CHECK_SELLER_HISTORY_WINDOW_DAYS})
            AND ${sql.raw(publicDeliveryEventVisible("x402_delisting_events"))}`,
      )
      .orderBy(desc(x402DelistingEvents.createdAt), desc(x402DelistingEvents.id))
      .limit(limit);

    const out: PaidCheckSellerHistoryChange[] = [];
    for (const row of rows) {
      const change = toPublicChange({
        id: row.id,
        endpointId: row.endpointId,
        eventType: row.eventType,
        detectedOn: row.detectedOn,
        prevValue: row.prevValue,
        newValue: row.newValue,
        createdAt: row.createdAt,
        resourceKey: row.resourceKey,
      });
      if (!change || change.type !== "seller.verdict_changed") continue;
      const mapped = rowToHistoryChange({
        id: row.id,
        at: change.publishedAt,
        from: change.before,
        to: change.after,
        reason: "verdict_changed",
        evidenceUrl: change.recordUrl,
      });
      if (mapped) out.push(mapped);
    }
    return out;
  } catch (error) {
    if (isMissingSchemaError(error)) return [];
    throw error;
  }
}

async function listVerdictCorrectionsForHost(host: string, limit: number): Promise<PaidCheckSellerHistoryChange[]> {
  const db = getDb();
  if (!db) return [];
  try {
    const rows = rowsOf<{
      id: string;
      subject_id: string;
      before: unknown;
      after: unknown;
      reason: string;
      created_at: string;
    }>(
      await db.execute(sql`
        SELECT cl.id::text AS id, cl.subject_id, cl.before, cl.after, cl.reason, cl.created_at::text AS created_at
        FROM correction_log cl
        INNER JOIN x402_endpoints ep ON cl.subject_type = 'endpoint' AND cl.subject_id = ep.id::text
        WHERE cl.reason <> 'settlement_backfill'
          AND cl.created_at >= now() - make_interval(days => ${PAID_CHECK_SELLER_HISTORY_WINDOW_DAYS})
          AND ${sellerHostResourceKeyWhere(sql`ep.resource_key`, host)}
        ORDER BY cl.created_at DESC, cl.id DESC
        LIMIT ${limit}
      `),
    );
    const out: PaidCheckSellerHistoryChange[] = [];
    for (const row of rows) {
      const mapped = rowToHistoryChange({
        id: row.id,
        at: new Date(row.created_at).toISOString(),
        from: row.before,
        to: row.after,
        reason: row.reason,
        evidenceUrl: `${SITE_URL}/observatory/e/${row.subject_id}`,
      });
      if (mapped) out.push(mapped);
    }
    return out;
  } catch (error) {
    if (isMissingSchemaError(error)) return [];
    throw error;
  }
}

function isVerdictChangedEcho(reason: string): boolean {
  return reason === "verdict_changed";
}

function sameCloseTransition(a: PaidCheckSellerHistoryChange, b: PaidCheckSellerHistoryChange): boolean {
  if (a.from !== b.from || a.to !== b.to) return false;
  if (!a.evidenceUrl || a.evidenceUrl !== b.evidenceUrl) return false;
  if (isVerdictChangedEcho(a.reason) === isVerdictChangedEcho(b.reason)) return false;
  const dt = Math.abs(Date.parse(a.at) - Date.parse(b.at));
  return Number.isFinite(dt) && dt <= PAID_CHECK_SELLER_HISTORY_DEDUP_WINDOW_MS;
}

/** Drops the verdict_changed echo when a correction_log row records the same transition. */
export function dedupePaidCheckSellerHistoryChanges(
  changes: readonly PaidCheckSellerHistoryChange[],
): PaidCheckSellerHistoryChange[] {
  const sorted = [...changes].sort((a, b) => {
    const t = b.at.localeCompare(a.at);
    if (t !== 0) return t;
    const r = b.reason.localeCompare(a.reason);
    if (r !== 0) return r;
    const evidence = (b.evidenceUrl ?? "").localeCompare(a.evidenceUrl ?? "");
    if (evidence !== 0) return evidence;
    return String(a.id).localeCompare(String(b.id));
  });
  const kept: PaidCheckSellerHistoryChange[] = [];
  for (const row of sorted) {
    // 同じ出品で直前（時刻が一つ新しい）に残した行とだけ比べる。間に別の遷移（逆向きなど）があれば別の遷移として残す。
    let idx = -1;
    for (let i = kept.length - 1; i >= 0; i--) {
      if (kept[i]!.evidenceUrl && kept[i]!.evidenceUrl === row.evidenceUrl) {
        idx = sameCloseTransition(kept[i]!, row) ? i : -1;
        break;
      }
    }
    if (idx === -1) {
      kept.push(row);
      continue;
    }
    const prev = kept[idx]!;
    if (isVerdictChangedEcho(prev.reason) && !isVerdictChangedEcho(row.reason)) kept[idx] = row;
  }
  return kept;
}

export async function readPaidCheckSellerVerdictHistory(
  sellerHost: string,
  asOf: Date = new Date(),
): Promise<PaidCheckSellerHistory> {
  const host = parseSellerHostParam(sellerHost);
  const empty: PaidCheckSellerHistory = {
    changes: [],
    window: { days: PAID_CHECK_SELLER_HISTORY_WINDOW_DAYS },
    asOf: asOf.toISOString(),
  };
  if (!host) return empty;

  const fetchLimit = PAID_CHECK_SELLER_HISTORY_MAX_CHANGES + 5;
  const [transitions, corrections] = await Promise.all([
    listVerdictTransitionsForHost(host, fetchLimit),
    listVerdictCorrectionsForHost(host, fetchLimit),
  ]);

  const merged = dedupePaidCheckSellerHistoryChanges([...transitions, ...corrections])
    .sort((a, b) => {
      const t = b.at.localeCompare(a.at);
      if (t !== 0) return t;
      const r = b.reason.localeCompare(a.reason);
      if (r !== 0) return r;
      const evidence = (b.evidenceUrl ?? "").localeCompare(a.evidenceUrl ?? "");
      if (evidence !== 0) return evidence;
      return String(a.id).localeCompare(String(b.id));
    })
    .slice(0, PAID_CHECK_SELLER_HISTORY_MAX_CHANGES)
    // The row id only settles the order. It is not part of the answer.
    .map((change) => {
      const shown = { ...change };
      delete shown.id;
      return shown;
    });

  return { changes: merged, window: { days: PAID_CHECK_SELLER_HISTORY_WINDOW_DAYS }, asOf: asOf.toISOString() };
}
