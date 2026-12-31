// ============================================================
// ENDPOINT_DB_EVENT_TYPES の出来事を x402DelistingEvents に insert する。
// 入口: EndpointEventsDb, endpointDownFailThreshold, ENDPOINT_DB_EVENT_TYPES, DELIVERY_DB_EVENT_TYPES, EndpointDbEventType, recordEndpointEventsAfterProbe, recordDeliveryFailedEvent, recordDeliveryRefundedEvent。
// ============================================================
import { desc, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { NeonHttpDatabase } from "drizzle-orm/neon-http";
import * as schema from "@/lib/db/schema";
import { x402DelistingEvents, x402L0Probes } from "@/lib/db/schema";
import { offeredPayToFromProbeMeta } from "@/lib/decision/payto-change";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";
import { toCaip2 } from "@/lib/observatory/chains";

export type EndpointEventsDb = NeonHttpDatabase<typeof schema> | PostgresJsDatabase<typeof schema>;

/** Consecutive L0 fails before endpoint.down (env override, default 3). */
export function endpointDownFailThreshold(): number {
  const raw = process.env.ENDPOINT_DOWN_CONSECUTIVE_FAILS;
  const n = raw ? Number(raw) : 3;
  return Number.isFinite(n) && n >= 2 ? Math.floor(n) : 3;
}

export const ENDPOINT_DB_EVENT_TYPES = [
  "payto_changed",
  "endpoint_down",
  "endpoint_recovered",
  "price_changed",
  "delivery_failed",
  "delivery_refunded",
] as const;

export const DELIVERY_DB_EVENT_TYPES = ["delivery_failed", "delivery_refunded"] as const;
export type EndpointDbEventType = (typeof ENDPOINT_DB_EVENT_TYPES)[number];

function normAmount(meta: unknown, catalogAmount: string | null): string | null {
  if (!meta || typeof meta !== "object") return catalogAmount;
  const offered = (meta as { offered?: { amount?: string }[] }).offered;
  const first = Array.isArray(offered) ? offered[0]?.amount : null;
  if (typeof first === "string" && first.trim() !== "") return first;
  return catalogAmount;
}

type MatchedTerms = { payTo: string | null; amount: string | null; asset: string | null };

/** The accept a passing probe matched against the listing (raw_response_meta.matched). Null on probes without it. */
function matchedTerms(meta: unknown, catalogNetwork: string | null): MatchedTerms | null {
  const matched = jsonRecord(jsonRecord(meta).matched);
  const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
  if (Object.keys(matched).length === 0) return null;
  return {
    payTo: offeredPayToFromProbeMeta({ offered: [matched] }, catalogNetwork),
    amount: text(matched.amount),
    asset: text(matched.asset)?.toLowerCase() ?? null,
  };
}

/** matched: null means the 402 named more than one set of terms for this listing, so there is no single payTo or price to compare. */
function termsUndecided(meta: unknown): boolean {
  return jsonRecord(meta).matched === null;
}

async function insertEndpointEvent(
  db: EndpointEventsDb,
  row: typeof x402DelistingEvents.$inferInsert,
): Promise<void> {
  await db.insert(x402DelistingEvents).values(row);
}

type JsonRec = Record<string, unknown>;

function jsonRecord(v: unknown): JsonRec {
  if (v && typeof v === "object" && !Array.isArray(v)) return v as JsonRec;
  return {};
}

async function latestEvent(
  db: EndpointEventsDb,
  endpointId: string,
  eventType: string,
): Promise<{ newValue: unknown } | null> {
  const [row] = await db
    .select({ newValue: x402DelistingEvents.newValue })
    .from(x402DelistingEvents)
    .where(sql`${x402DelistingEvents.endpointId} = ${endpointId}::uuid AND ${x402DelistingEvents.eventType} = ${eventType}`)
    .orderBy(desc(x402DelistingEvents.createdAt), desc(x402DelistingEvents.id))
    .limit(1);
  return row ?? null;
}

async function downOpen(db: EndpointEventsDb, endpointId: string): Promise<boolean> {
  const [down] = await db
    .select({ id: x402DelistingEvents.id, createdAt: x402DelistingEvents.createdAt })
    .from(x402DelistingEvents)
    .where(sql`${x402DelistingEvents.endpointId} = ${endpointId}::uuid AND ${x402DelistingEvents.eventType} = 'endpoint_down'`)
    .orderBy(desc(x402DelistingEvents.createdAt))
    .limit(1);
  if (!down) return false;
  const [recover] = await db
    .select({ createdAt: x402DelistingEvents.createdAt })
    .from(x402DelistingEvents)
    .where(sql`${x402DelistingEvents.endpointId} = ${endpointId}::uuid AND ${x402DelistingEvents.eventType} = 'endpoint_recovered'`)
    .orderBy(desc(x402DelistingEvents.createdAt))
    .limit(1);
  if (!recover) return true;
  return down.createdAt! > recover.createdAt!;
}

/** After a new L0 probe row is committed, record payTo / price / up-down transitions once each. */
export async function recordEndpointEventsAfterProbe(
  db: EndpointEventsDb,
  endpointId: string,
  probe: {
    verdict: string;
    probedAt: Date | string;
    rawResponseMeta: unknown;
  },
  catalog: { network: string | null; priceAmount: string | null },
): Promise<void> {
  if (!paidChangeNotifyEnabled()) return;
  const detectedOn = (probe.probedAt instanceof Date ? probe.probedAt : new Date(probe.probedAt)).toISOString().slice(0, 10);
  const net = catalog.network ? (toCaip2(catalog.network) ?? catalog.network) : null;

  const prior = await db
    .select({ verdict: x402L0Probes.verdict, meta: x402L0Probes.rawResponseMeta })
    .from(x402L0Probes)
    .where(eq(x402L0Probes.endpointId, endpointId))
    .orderBy(desc(x402L0Probes.probedAt), desc(x402L0Probes.id))
    .limit(endpointDownFailThreshold() + 1);
  const prev = prior[1];
  const curMeta = probe.rawResponseMeta;
  // payTo と価格は、間に fail を挟んでも直前の pass と比べる（判定の paytoChangeSignalsOf と同じ相手）。
  const comparable = probe.verdict === "pass" && !termsUndecided(curMeta);
  const prevPasses =
    comparable
      ? (await db
          .select({ meta: x402L0Probes.rawResponseMeta })
          .from(x402L0Probes)
          .where(sql`${x402L0Probes.endpointId} = ${endpointId}::uuid AND ${x402L0Probes.verdict} = 'pass'`)
          .orderBy(desc(x402L0Probes.probedAt), desc(x402L0Probes.id))
          .offset(1)
          .limit(20)).filter((p) => !termsUndecided(p.meta))
      : [];
  // payTo の読めない pass は飛ばし、読める直前の pass と比べる。
  // 掲載と一致した accept の控えがある pass どうしは、その控えで比べる。無い頃の行とは offered どうしで比べる。
  const curMatched = matchedTerms(curMeta, catalog.network);
  const prevMatched = curMatched
    ? (prevPasses.map((p) => matchedTerms(p.meta, catalog.network)).find((m) => m !== null) ?? null)
    : null;
  const byMatched = curMatched !== null && prevMatched !== null;
  const prevPass = prevPasses.find((p) => offeredPayToFromProbeMeta(p.meta, catalog.network) !== null) ?? prevPasses[0];
  const prevMeta = prevPass?.meta ?? null;

  const curPay = byMatched ? curMatched.payTo : offeredPayToFromProbeMeta(curMeta, catalog.network);
  const prevPay = byMatched ? prevMatched.payTo : prevPass ? offeredPayToFromProbeMeta(prevMeta, catalog.network) : null;
  if (curPay && prevPay && curPay !== prevPay && probe.verdict === "pass") {
    const last = await latestEvent(db, endpointId, "payto_changed");
    const lastPay = typeof jsonRecord(last?.newValue).payTo === "string" ? jsonRecord(last?.newValue).payTo : null;
    if (lastPay !== curPay) {
      await insertEndpointEvent(db, {
        endpointId,
        eventType: "payto_changed",
        detectedOn,
        prevValue: { payTo: prevPay, network: net },
        newValue: { payTo: curPay, network: net, probedAt: probe.probedAt },
      });
    }
  }

  // 価格はプローブが読んだ値どうしだけで比べる（カタログの値を混ぜると、読めなかった回が値上げに見える）。
  const sameAsset = !byMatched || curMatched.asset === prevMatched.asset;
  const curAmt = byMatched ? curMatched.amount : normAmount(curMeta, null);
  const prevAmt = !sameAsset ? null : byMatched ? prevMatched.amount : prevPass ? normAmount(prevMeta, null) : null;
  if (curAmt && prevAmt && curAmt !== prevAmt && probe.verdict === "pass") {
    const last = await latestEvent(db, endpointId, "price_changed");
    const lastAmt = typeof jsonRecord(last?.newValue).amount === "string" ? jsonRecord(last?.newValue).amount : null;
    if (lastAmt !== curAmt) {
      await insertEndpointEvent(db, {
        endpointId,
        eventType: "price_changed",
        detectedOn,
        prevValue: { amount: prevAmt, network: net },
        newValue: { amount: curAmt, network: net, probedAt: probe.probedAt },
      });
    }
  }

  const failsNeeded = endpointDownFailThreshold();
  const newestVerdicts = prior.map((p) => p.verdict);
  const failStreak = newestVerdicts.slice(0, failsNeeded);
  if (failStreak.length >= failsNeeded && failStreak.every((v) => v === "fail")) {
    const open = await downOpen(db, endpointId);
    if (!open) {
      await insertEndpointEvent(db, {
        endpointId,
        eventType: "endpoint_down",
        detectedOn,
        prevValue: { consecutiveFails: failsNeeded },
        newValue: { verdict: "fail", probedAt: probe.probedAt },
      });
    }
  }

  // down が開いている（直近の down より新しい recovered が無い）間に pass が来たら recovered。
  // 間に unverified（rate_limited・tls など測れなかった回）が挟まっても閉じる。
  if (probe.verdict === "pass" && (await downOpen(db, endpointId))) {
    await insertEndpointEvent(db, {
      endpointId,
      eventType: "endpoint_recovered",
      detectedOn,
      prevValue: { consecutiveFails: failsNeeded },
      newValue: { verdict: "pass", probedAt: probe.probedAt },
    });
  }
}

/** L1: seller-side failure confirmed on this purchase row (delivery.failed webhook source). */
export async function recordDeliveryFailedEvent(
  db: EndpointEventsDb,
  endpointId: string,
  purchaseId: string,
  attemptedAt: string,
): Promise<void> {
  if (!paidChangeNotifyEnabled()) return;
  const detectedOn = attemptedAt.slice(0, 10);
  const last = await latestEvent(db, endpointId, "delivery_failed");
  const lastPid = typeof jsonRecord(last?.newValue).purchaseId === "string" ? jsonRecord(last?.newValue).purchaseId : null;
  if (lastPid === purchaseId) return;
  await insertEndpointEvent(db, {
    endpointId,
    eventType: "delivery_failed",
    detectedOn,
    prevValue: null,
    newValue: { purchaseId, attemptedAt },
  });
}

/** Refund transfer indexed from a payTo vet402 paid (delivery.refunded webhook source). */
export async function recordDeliveryRefundedEvent(
  db: EndpointEventsDb,
  endpointId: string,
  payload: {
    refundTxHash: string;
    logIndex: number;
    amount: string;
    blockTime: string;
    payTo: string;
    network: string;
  },
): Promise<void> {
  if (!paidChangeNotifyEnabled()) return;
  const detectedOn = payload.blockTime.slice(0, 10);
  const last = await latestEvent(db, endpointId, "delivery_refunded");
  const lastTx =
    typeof jsonRecord(last?.newValue).refundTxHash === "string" ? jsonRecord(last?.newValue).refundTxHash : null;
  const lastLog = last?.newValue && typeof jsonRecord(last.newValue).logIndex === "number" ? jsonRecord(last.newValue).logIndex : null;
  if (lastTx === payload.refundTxHash && lastLog === payload.logIndex) return;
  await insertEndpointEvent(db, {
    endpointId,
    eventType: "delivery_refunded",
    detectedOn,
    prevValue: null,
    newValue: payload,
  });
}