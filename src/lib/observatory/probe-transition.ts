// ============================================================
// L0 のプローブ行を書き、公開の判定語が変わったときは verdict_changed を同じコミットで書く。
// 入口: ProbeWriterDb, ProbeInsert, recordVerdictChangeOnCatalogStatus, insertProbeWithTransition, afterRuleChangeProbeInsert。
// 注意: プローブ行と変化の行は一緒に commit する。Neon の HTTP ドライバは batch、postgres-js は transaction。
// ============================================================
import { desc, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { NeonHttpDatabase } from "drizzle-orm/neon-http";
import * as schema from "@/lib/db/schema";
import { x402DelistingEvents, x402Endpoints, x402L0Probes } from "@/lib/db/schema";
import { publicProbeWord } from "@/lib/observatory/l0-verdict";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";
import { recordEndpointEventsAfterProbe } from "@/lib/observatory/endpoint-events";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export type ProbeWriterDb = NeonHttpDatabase<typeof schema> | PostgresJsDatabase<typeof schema>;
type Db = ProbeWriterDb;
export type ProbeInsert = typeof x402L0Probes.$inferInsert;

async function readNewestVerdicts(db: Db, endpointId: string, limit = 10): Promise<string[]> {
  const rows = await db
    .select({ verdict: x402L0Probes.verdict })
    .from(x402L0Probes)
    .where(eq(x402L0Probes.endpointId, endpointId))
    .orderBy(desc(x402L0Probes.probedAt), desc(x402L0Probes.id))
    .limit(limit);
  return rows.map((r) => r.verdict);
}

async function insertVerdictChangedIfNeeded(
  db: Db,
  endpointId: string,
  beforeVerdicts: readonly string[],
  afterVerdicts: readonly string[],
  probedAtIso: string,
): Promise<void> {
  const [ep] = await db
    .select({ status: x402Endpoints.status })
    .from(x402Endpoints)
    .where(eq(x402Endpoints.id, endpointId))
    .limit(1);
  const status = ep?.status ?? "active";
  const beforeWord = publicProbeWord(status, beforeVerdicts);
  const afterWord = publicProbeWord(status, afterVerdicts);
  if (beforeWord === afterWord) return;
  const detectedOn = probedAtIso.slice(0, 10);
  await db.insert(x402DelistingEvents).values({
    endpointId,
    eventType: "verdict_changed",
    detectedOn,
    prevValue: { word: beforeWord },
    newValue: { word: afterWord, probedAt: probedAtIso },
  });
}

async function writeProbeOnly(db: Db, probe: ProbeInsert): Promise<void> {
  await db.insert(x402L0Probes).values(probe);
  await afterProbeEndpointEvents(db, probe);
}

/**
 * プローブを書いた後の endpoint.* の行（A-L10）。旗が OFF なら何も読まない。失敗しても L0 の巡回を止めない
 * （プローブの行は既に書いてある。取引の外で呼ぶので、ここの失敗がプローブの行を巻き戻さない）。
 */
async function afterProbeEndpointEvents(db: Db, probe: ProbeInsert): Promise<void> {
  if (!paidChangeNotifyEnabled()) return;
  try {
    await recordAfterProbe(db, probe);
  } catch (error) {
    logServerErrorSafe("l0.endpoint_events", error);
  }
}

async function recordAfterProbe(db: Db, probe: ProbeInsert): Promise<void> {
  const [ep] = await db
    .select({ network: x402Endpoints.network, priceAmount: x402Endpoints.priceAmount })
    .from(x402Endpoints)
    .where(eq(x402Endpoints.id, probe.endpointId))
    .limit(1);
  await recordEndpointEventsAfterProbe(
    db,
    probe.endpointId,
    {
      verdict: probe.verdict,
      probedAt: probe.probedAt ?? new Date(),
      rawResponseMeta: probe.rawResponseMeta ?? null,
    },
    { network: ep?.network ?? null, priceAmount: ep?.priceAmount ?? null },
  );
}

async function verdictChangeRow(
  db: Db,
  endpointId: string,
  beforeVerdicts: readonly string[],
  afterVerdicts: readonly string[],
  probedAtIso: string,
): Promise<typeof x402DelistingEvents.$inferInsert | null> {
  const [ep] = await db
    .select({ status: x402Endpoints.status })
    .from(x402Endpoints)
    .where(eq(x402Endpoints.id, endpointId))
    .limit(1);
  const status = ep?.status ?? "active";
  const beforeWord = publicProbeWord(status, beforeVerdicts);
  const afterWord = publicProbeWord(status, afterVerdicts);
  if (beforeWord === afterWord) return null;
  return {
    endpointId,
    eventType: "verdict_changed",
    detectedOn: probedAtIso.slice(0, 10),
    prevValue: { word: beforeWord },
    newValue: { word: afterWord, probedAt: probedAtIso },
  };
}

async function writeProbeWithTransition(db: Db, probe: ProbeInsert): Promise<void> {
  const beforeVerdicts = await readNewestVerdicts(db, probe.endpointId);
  const probeRow = { ...probe, probedAt: probe.probedAt ?? new Date() };
  const afterVerdicts = [probeRow.verdict, ...beforeVerdicts];
  const probedAtIso = (probeRow.probedAt instanceof Date ? probeRow.probedAt : new Date(probeRow.probedAt)).toISOString();
  const change = await verdictChangeRow(db, probe.endpointId, beforeVerdicts, afterVerdicts, probedAtIso);
  if (!change) {
    await db.insert(x402L0Probes).values(probeRow);
    await afterProbeEndpointEvents(db, probeRow);
    return;
  }
  // The probe row and its change row commit together. Production uses the Neon
  // HTTP driver, which has no interactive transactions (its .transaction()
  // throws) but runs db.batch() as one transaction. postgres-js (tests, local)
  // has no batch and does have transactions.
  if (typeof (db as { batch?: unknown }).batch === "function") {
    const neon = db as NeonHttpDatabase<typeof schema>;
    await neon.batch([neon.insert(x402L0Probes).values(probeRow), neon.insert(x402DelistingEvents).values(change)]);
    await afterProbeEndpointEvents(db, probeRow);
    return;
  }
  await (db as PostgresJsDatabase<typeof schema>).transaction(async (tx) => {
    await tx.insert(x402L0Probes).values(probeRow);
    await tx.insert(x402DelistingEvents).values(change);
  });
  await afterProbeEndpointEvents(db, probeRow);
}

/** When catalog status flips, the public probe word can change without a new probe row. */
export async function recordVerdictChangeOnCatalogStatus(
  db: Db,
  endpointId: string,
  prevStatus: string,
  nextStatus: string,
  detectedOn: string,
): Promise<void> {
  if (!paidChangeNotifyEnabled() || prevStatus === nextStatus) return;
  const verdicts = await readNewestVerdicts(db, endpointId);
  const beforeWord = publicProbeWord(prevStatus, verdicts);
  const afterWord = publicProbeWord(nextStatus, verdicts);
  if (beforeWord === afterWord) return;
  await db.insert(x402DelistingEvents).values({
    endpointId,
    eventType: "verdict_changed",
    detectedOn,
    prevValue: { word: beforeWord },
    newValue: { word: afterWord },
  });
}

/** Single entry for L0 probe writes. Flag off: probe insert only (same as before). */
export async function insertProbeWithTransition(db: Db, probe: ProbeInsert): Promise<void> {
  if (!paidChangeNotifyEnabled()) {
    await writeProbeOnly(db, probe);
    return;
  }
  await writeProbeWithTransition(db, probe);
}

/** Rule-change path uses raw SQL; call immediately after the probe INSERT in the same flow. */
export async function afterRuleChangeProbeInsert(
  db: Db,
  endpointId: string,
  priorNewestFirst: readonly string[],
  newVerdict: string,
  probedAt: Date = new Date(),
): Promise<void> {
  if (!paidChangeNotifyEnabled()) return;
  const afterVerdicts = [newVerdict, ...priorNewestFirst];
  await insertVerdictChangedIfNeeded(
    db,
    endpointId,
    priorNewestFirst,
    afterVerdicts,
    probedAt.toISOString(),
  );
}