// ============================================================
// 掲載の受取先が、何 host の有効掲載で使われているか（check の事実欄だけ。判定には使わない）。
// 全体集計は重いのでプロセス内の表に載せ、読み取りは待たせない（alternatives/cache.ts と同型）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { acquireExportSlot } from "@/lib/api/export-guard";
import { getDb } from "@/lib/db/client";
import { payToNormSql } from "@/lib/observatory/l1-priority";
import { keepAliveUntilSettled } from "@/lib/util/after-response";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";

export const PAYTO_HOSTS_CACHE_MS = 6 * 60 * 60 * 1000;
/** 失敗直後はこの間隔を空ける（同時呼び出しは 1 本の集計にまとめる）。 */
export const PAYTO_HOSTS_RETRY_MS = 5 * 60 * 1000;
/** 古い表でもこの間は読み取りに出す（裏で作り直す）。 */
export const PAYTO_HOSTS_MAX_STALE_MS = 12 * 60 * 60 * 1000;

export type PayToHostsFact = { hosts: number; as_of: string };

type PayToHostsTable = {
  as_of: string;
  hostsByPayTo: Map<string, number>;
};

type Db = NonNullable<ReturnType<typeof getDb>>;

/** resource_url の authority（小文字・ポート付きのまま）。 */
export const resourceUrlHostSql = (urlCol: SQL) =>
  sql`lower(split_part(split_part(${urlCol}, '://', 2), '/', 1))`;

let cached: { at: number; data: PayToHostsTable } | null = null;
let inflight: Promise<void> | null = null;
let lastFailedAt = 0;
let nowMs = () => Date.now();
let loader: (db: Db) => Promise<PayToHostsTable | null> = load;

export function resetPayToHostsCacheForTest(): void {
  cached = null;
  inflight = null;
  lastFailedAt = 0;
  nowMs = () => Date.now();
  loader = load;
}

export function seedPayToHostsCacheForTest(data: PayToHostsTable, ageMs: number): void {
  cached = { at: nowMs() - ageMs, data };
  inflight = null;
}

export function setPayToHostsLoaderForTest(fn: ((db: Db) => Promise<PayToHostsTable | null>) | null): void {
  loader = fn ?? load;
}

export function setPayToHostsClockForTest(fn: (() => number) | null): void {
  nowMs = fn ?? (() => Date.now());
}

export function payToHostsRefreshInflightForTest(): Promise<void> | null {
  return inflight;
}

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

export async function computePayToHostsTable(db: Db): Promise<PayToHostsTable | null> {
  const as_of = new Date().toISOString();
  const raw = await db.execute(sql`
    WITH act AS (
      SELECT ${payToNormSql(sql`e.pay_to`)} AS pay_to_key,
             ${resourceUrlHostSql(sql`e.resource_url`)} AS host
      FROM x402_endpoints e
      WHERE e.status = 'active'
        AND e.pay_to IS NOT NULL
        AND e.pay_to <> ''
        AND lower(e.resource_url) LIKE 'https://%'
        AND (e.on_temporary_host IS DISTINCT FROM TRUE)
    ),
    by_payto AS (
      SELECT pay_to_key, count(DISTINCT host)::int AS hosts
      FROM act
      WHERE host IS NOT NULL AND host <> ''
      GROUP BY pay_to_key
      HAVING count(DISTINCT host) >= 2
    )
    SELECT pay_to_key, hosts FROM by_payto
  `);
  const hostsByPayTo = new Map<string, number>();
  for (const r of rowsOf(raw)) {
    const key = r.pay_to_key;
    const hosts = r.hosts;
    if (typeof key === "string" && key.length > 0 && typeof hosts === "number" && Number.isInteger(hosts) && hosts >= 2) {
      hostsByPayTo.set(key, hosts);
    }
  }
  return { as_of, hostsByPayTo };
}

async function load(db: Db): Promise<PayToHostsTable | null> {
  const slot = await acquireExportSlot();
  if (!slot.ok) return null;
  try {
    return await computePayToHostsTable(db);
  } finally {
    await slot.release();
  }
}

function startRefresh(db: Db): void {
  if (inflight) return;
  if (nowMs() - lastFailedAt < PAYTO_HOSTS_RETRY_MS) return;
  inflight = loader(db)
    .then((data) => {
      if (data) cached = { at: nowMs(), data };
      else lastFailedAt = nowMs();
    })
    .catch((error: unknown) => {
      lastFailedAt = nowMs();
      logServerErrorSafe("payto_hosts.refresh", error);
    })
    .finally(() => {
      inflight = null;
    });
  keepAliveUntilSettled(inflight);
}

function tableForRead(): PayToHostsTable | null {
  if (!cached) return null;
  const age = nowMs() - cached.at;
  if (age >= PAYTO_HOSTS_MAX_STALE_MS) return null;
  return cached.data;
}

/** 表の準備と裏の更新だけ（待たない）。 */
export function ensurePayToHostsTable(dbOverride?: Db | null): void {
  const db = dbOverride ?? getDb();
  if (!db) return;
  const age = cached ? nowMs() - cached.at : Infinity;
  if (age >= PAYTO_HOSTS_CACHE_MS) startRefresh(db);
}

/** 同期 lookup。表がまだ無い・1 host・載っていないときは null（0 や 1 は書かない）。 */
export function payToHostsFor(payTo: string): PayToHostsFact | null {
  const table = tableForRead();
  if (!table) return null;
  const key = /^0x/i.test(payTo) ? payTo.toLowerCase() : payTo;
  const hosts = table.hostsByPayTo.get(key);
  if (hosts === undefined || hosts < 2) return null;
  return { hosts, as_of: table.as_of };
}

/** check の答えが掲載の受取先として使っている pay_to。 */
export function listingPayToFromCheckAnswer(
  out: Pick<CheckSellerOutput, "not_in_catalog" | "verified_terms" | "listed_terms">,
): string | null {
  if (out.not_in_catalog) return null;
  const listed = out.listed_terms?.pay_to;
  const verified = out.verified_terms?.pay_to;
  if (typeof verified === "string" && verified.length > 0) return verified;
  if (typeof listed === "string" && listed.length > 0) return listed;
  return null;
}

/** check の共通の組み立ての最後に 1 回だけ呼ぶ。 */
export function withPayToHostsOnCheckSeller<T extends CheckSellerOutput>(seller: T): T {
  ensurePayToHostsTable();
  const payTo = listingPayToFromCheckAnswer(seller);
  if (!payTo) return seller;
  const fact = payToHostsFor(payTo);
  if (!fact) return seller;
  return { ...seller, pay_to_hosts: fact };
}