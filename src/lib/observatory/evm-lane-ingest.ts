// ============================================================
// vet402 EVM レーン（vet402-solana / vet402-delivery）の公開購入記録を
// Observatory L1 台帳（x402_l1_purchases）へ写す（2026-11-10・#20 Robinhood）。
//
// 購入の実行は vet402-solana の EVM レーン。正本は vet402-delivery の
//   data/evm/roots/<lane>.json
// の vet402-evm-purchase 葉。vouch の L1 ランナーは Base ほかのレーン用で、
// Robinhood（eip155:4663）はここで取り込む。
//
// 冪等: (network, lower(tx_hash)) の一意制約。tx が無い行は endpoint と時刻で
// 重複を避ける（11/08 の unconfirmed 1 件）。
// ============================================================
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { canonicalUrl, endpointHash, payeeId, resourceId } from "@/lib/ids/canonical";
import * as schema from "@/lib/db/schema";
import { x402Endpoints, x402L1Purchases } from "@/lib/db/schema";
import { isImportableResourceUrl, normalizeResourceKey } from "./catalog-source";
import { chainLabel, toCaip2 } from "./chains";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const LOG_TAG_EVM_LANE_INGEST_DB_SKIP = "observatory.evm-lane-ingest.db_skip";

type EvmLaneDbRowSkipKind = "listing_upsert" | "purchase_insert" | "endpoint_missing";

function logEvmLaneDbRowSkip(kind: EvmLaneDbRowSkipKind): void {
  logServerErrorSafe(LOG_TAG_EVM_LANE_INGEST_DB_SKIP, new Error(kind));
}

/** vet402-delivery の data/evm/roots/robinhood.json と同じ kind。 */
export const EVM_LANE_ROOTS_KIND = "vet402-evm-roots";

/** x402_endpoints.source — カタログ同期・L1 候補・公開掲載数の対象外。L0 は支払った購入がある行だけ（l0CoverageTierSourceSql）。 */
export const EVM_LANE_ENDPOINT_SOURCE = "vet402_evm_lane";

export const ROBINHOOD_CAIP2 = "eip155:4663";
/** Robinhood Chain 上の USDG（公開購入記録の asset）。 */
export const ROBINHOOD_USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";

export type EvmLaneVerdict = {
  status?: string;
  cause?: string;
  rule?: string;
};

export type EvmLanePurchaseRecord = {
  kind: "vet402-evm-purchase";
  version: number;
  lane: string;
  chain: string;
  agentId?: string;
  at: string;
  method: string;
  resource: string;
  payer: string;
  payTo: string;
  asset: string;
  amountAtomic: string;
  chainCheck?: string;
  settlementTx: string | null;
  httpStatus?: number;
  responseBytes?: number;
  bodyHash?: string;
  salt?: string;
};

export type EvmLaneRootLeaf = {
  record?: EvmLanePurchaseRecord | null;
  verdict?: EvmLaneVerdict | null;
  digest?: string;
};

export type EvmLaneRootsFile = {
  kind: string;
  lane: string;
  chain: string;
  days: { day: string; leaves: EvmLaneRootLeaf[] }[];
};

export type EvmLanePublicCounts = {
  /** 葉に record がある件数（公開 root の購入行）。 */
  published: number;
  /** verdict.status === delivered。 */
  delivered: number;
  /** delivered かつ settlementTx あり（L1 settled）。 */
  settled: number;
};

/** 公開 roots JSON を読み、購入 record だけ返す（無い葉は捨てる）。 */
export function evmLanePurchaseRecords(roots: EvmLaneRootsFile): EvmLanePurchaseRecord[] {
  if (roots.kind !== EVM_LANE_ROOTS_KIND) {
    throw new Error(`evm-lane-ingest: unexpected kind ${JSON.stringify(roots.kind)}`);
  }
  const out: EvmLanePurchaseRecord[] = [];
  for (const day of roots.days ?? []) {
    for (const leaf of day.leaves ?? []) {
      const rec = leaf.record;
      if (rec && rec.kind === "vet402-evm-purchase") out.push(rec);
    }
  }
  return out;
}

/** vet402-delivery の公開集計と突き合わせる件数（試験の期待値）。 */
export function evmLanePublicCounts(roots: EvmLaneRootsFile, leaves: readonly EvmLaneRootLeaf[]): EvmLanePublicCounts {
  let published = 0;
  let delivered = 0;
  let settled = 0;
  for (const leaf of leaves) {
    const rec = leaf.record;
    if (!rec) continue;
    published++;
    const st = leaf.verdict?.status;
    if (st === "delivered") {
      delivered++;
      if (rec.settlementTx) settled++;
    }
  }
  return { published, delivered, settled };
}

export function evmLanePublicCountsFromRoots(roots: EvmLaneRootsFile): EvmLanePublicCounts {
  const leaves = roots.days.flatMap((d) => d.leaves ?? []);
  return evmLanePublicCounts(roots, leaves);
}

function purchaseStatus(rec: EvmLanePurchaseRecord, verdict: EvmLaneVerdict | null | undefined): string {
  if (verdict?.status === "delivered" && rec.settlementTx) return "settled";
  if (rec.settlementTx) return "settled";
  return "settle_failed";
}

function deliveredFlags(status: string, httpStatus: number | undefined): { http: number | null; payload: boolean } {
  if (status !== "settled") return { http: httpStatus ?? null, payload: false };
  const ok = httpStatus !== undefined && httpStatus >= 200 && httpStatus < 300;
  return { http: httpStatus ?? null, payload: ok };
}

export type EvmLaneIngestRow = {
  record: EvmLanePurchaseRecord;
  verdict: EvmLaneVerdict | null;
  status: string;
};

export function mapEvmLaneIngestRows(roots: EvmLaneRootsFile): EvmLaneIngestRow[] {
  const rows: EvmLaneIngestRow[] = [];
  for (const day of roots.days ?? []) {
    for (const leaf of day.leaves ?? []) {
      const rec = leaf.record;
      if (!rec) continue;
      rows.push({ record: rec, verdict: leaf.verdict ?? null, status: purchaseStatus(rec, leaf.verdict) });
    }
  }
  return rows;
}

export function loadEvmLaneRootsJson(path: string): EvmLaneRootsFile {
  return JSON.parse(readFileSync(path, "utf8")) as EvmLaneRootsFile;
}

export type EvmLaneIngestResult = {
  scanned: number;
  inserted: number;
  skipped: number;
  /** 形が壊れていて書かなかった record の件数。 */
  invalidSkipped: number;
};

const EVM_LANE_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const EVM_LANE_TX_RE = /^0x[0-9a-fA-F]{64}$/;
const EVM_LANE_AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

/** Strict ISO-8601 `Z` instant for lane records (`at`). */
export function evmLaneRecordInstantMs(at: string): number | null {
  if (!EVM_LANE_AT_RE.test(at)) return null;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? null : ms;
}

/** 1 件の vet402-evm-purchase record の形（URL・method・payTo・asset・額・tx・時刻）。 */
export function validateEvmLanePurchaseRecord(
  rec: unknown,
): { ok: true; record: EvmLanePurchaseRecord } | { ok: false } {
  if (typeof rec !== "object" || rec === null) return { ok: false };
  const r = rec as Record<string, unknown>;
  if (r.kind !== "vet402-evm-purchase") return { ok: false };
  if (typeof r.resource !== "string" || !isImportableResourceUrl(r.resource) || !r.resource.startsWith("https://")) {
    return { ok: false };
  }
  if (r.method !== "GET" && r.method !== "POST") return { ok: false };
  if (typeof r.payTo !== "string" || !EVM_LANE_ADDR_RE.test(r.payTo)) return { ok: false };
  if (typeof r.asset !== "string" || !EVM_LANE_ADDR_RE.test(r.asset)) return { ok: false };
  if (typeof r.amountAtomic !== "string" || !/^[1-9]\d*$/.test(r.amountAtomic)) return { ok: false };
  if (typeof r.at !== "string" || evmLaneRecordInstantMs(r.at) === null) return { ok: false };
  if (typeof r.payer !== "string" || !EVM_LANE_ADDR_RE.test(r.payer)) return { ok: false };
  if (r.settlementTx !== null && (typeof r.settlementTx !== "string" || !EVM_LANE_TX_RE.test(r.settlementTx))) {
    return { ok: false };
  }
  const network = toCaip2(typeof r.chain === "string" ? r.chain : "");
  if (network !== ROBINHOOD_CAIP2) return { ok: false };
  return { ok: true, record: rec as EvmLanePurchaseRecord };
}

type EvmLaneDb = NonNullable<ReturnType<typeof import("@/lib/db/client").getDb>>;

/** Per resource URL, pick the valid record with the strictly greatest instant (ties keep the first seen). */
export function listingWinnerByResourceKey(rows: EvmLaneIngestRow[]): Map<string, EvmLanePurchaseRecord> {
  const scratch = new Map<string, { ms: number; record: EvmLanePurchaseRecord }>();
  for (const { record: rec } of rows) {
    const key = normalizeResourceKey(rec.resource);
    const ms = evmLaneRecordInstantMs(rec.at)!;
    const prev = scratch.get(key);
    if (!prev || ms > prev.ms) scratch.set(key, { ms, record: rec });
  }
  return new Map([...scratch.entries()].map(([key, winner]) => [key, winner.record]));
}

type EvmLaneIsolate = (body: (rowTx: EvmLaneDb) => Promise<void>) => Promise<boolean>;

async function withEvmLaneWriteTransaction(
  db: EvmLaneDb,
  run: (tx: EvmLaneDb, isolate: EvmLaneIsolate) => Promise<void>,
): Promise<void> {
  if (typeof (db as { batch?: unknown }).batch === "function") {
    const isolate: EvmLaneIsolate = async (body) => {
      try {
        await body(db);
        return true;
      } catch {
        return false;
      }
    };
    await run(db, isolate);
    return;
  }
  await (db as PostgresJsDatabase<typeof schema>).transaction(async (tx) => {
    const isolate: EvmLaneIsolate = async (body) => {
      try {
        await tx.transaction(async (rowTx) => {
          await body(rowTx as unknown as EvmLaneDb);
        });
        return true;
      } catch {
        return false;
      }
    };
    await run(tx as unknown as EvmLaneDb, isolate);
  });
}

async function evmLaneEndpointIdForKey(db: EvmLaneDb, resourceKey: string): Promise<string | null> {
  const existing = await db.execute(sql`
    SELECT id::text FROM x402_endpoints
    WHERE resource_key = ${resourceKey} AND source = ${EVM_LANE_ENDPOINT_SOURCE}
    LIMIT 1
  `);
  const row = (Array.isArray(existing) ? existing[0] : (existing as unknown as { rows?: { id: string }[] }).rows?.[0]) as
    | { id: string }
    | undefined;
  return row?.id ?? null;
}

async function upsertListingWinner(
  db: EvmLaneDb,
  rec: EvmLanePurchaseRecord,
  accepts: { scheme: string; network: string; amount: string; asset: string; payTo: string }[],
  listingFields: {
    resourceKey: string;
    resourceUrl: string;
    method: "GET" | "POST";
    network: string;
    ids: ReturnType<typeof canonicalUrl>;
    rid: string;
    ehash: string;
    pid: string;
  },
): Promise<void> {
  const { resourceKey, resourceUrl, method, network, ids, rid, ehash, pid } = listingFields;
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"evm-lane:" + resourceKey}, 0))`);
  await db
    .insert(x402Endpoints)
    .values({
      resourceKey,
      resourceUrl,
      source: EVM_LANE_ENDPOINT_SOURCE,
      method,
      network,
      payTo: rec.payTo,
      priceAmount: rec.amountAtomic,
      priceAsset: rec.asset,
      rawAccepts: accepts,
      status: "active",
      delistedAt: null,
      canonicalUrl: ids?.url ?? null,
      resourceId: rid,
      endpointHash: ehash,
      payeeId: pid,
    })
    .onConflictDoUpdate({
      target: [x402Endpoints.resourceKey, x402Endpoints.source],
      set: {
        resourceUrl,
        method,
        network,
        payTo: rec.payTo,
        priceAmount: rec.amountAtomic,
        priceAsset: rec.asset,
        rawAccepts: accepts,
        status: "active",
        delistedAt: null,
        lastSeenAt: sql`now()`,
        canonicalUrl: ids?.url ?? null,
        resourceId: rid,
        endpointHash: ehash,
        payeeId: pid,
      },
      setWhere: sql`(
        SELECT COALESCE(max(p.attempted_at), '-infinity'::timestamptz)
        FROM x402_l1_purchases p
        WHERE p.endpoint_id = ${x402Endpoints.id}
      ) < ${rec.at}::timestamptz`,
    });
}

export async function ingestEvmLaneRobinhood(
  db: NonNullable<ReturnType<typeof import("@/lib/db/client").getDb>>,
  roots: EvmLaneRootsFile,
): Promise<EvmLaneIngestResult> {
  if (roots.lane !== "robinhood" || toCaip2(roots.chain) !== ROBINHOOD_CAIP2) {
    throw new Error(`evm-lane-ingest: roots lane/chain mismatch (lane=${roots.lane} chain=${roots.chain})`);
  }
  const mapped = mapEvmLaneIngestRows(roots);
  const rows: EvmLaneIngestRow[] = [];
  let invalidSkipped = 0;
  for (const row of mapped) {
    const v = validateEvmLanePurchaseRecord(row.record);
    if (!v.ok) {
      invalidSkipped++;
      continue;
    }
    rows.push({ ...row, record: v.record });
  }
  rows.sort((a, b) => evmLaneRecordInstantMs(a.record.at)! - evmLaneRecordInstantMs(b.record.at)!);
  const winners = listingWinnerByResourceKey(rows);
  let inserted = 0;
  let skipped = 0;

  const acceptFor = (rec: EvmLanePurchaseRecord, network: string) => [
    {
      scheme: "exact" as const,
      network,
      amount: rec.amountAtomic,
      asset: rec.asset,
      payTo: rec.payTo,
    },
  ];

  await withEvmLaneWriteTransaction(db, async (tx, isolate) => {
    const listingFailed = new Set<string>();
    for (const [resourceKey, rec] of winners) {
      const network = toCaip2(rec.chain) ?? ROBINHOOD_CAIP2;
      const resourceUrl = rec.resource;
      const method = rec.method === "POST" ? "POST" : "GET";
      const ids = canonicalUrl(resourceUrl);
      const rid = resourceId(method, resourceUrl);
      const ehash = endpointHash(resourceUrl);
      const pid = payeeId(network, rec.payTo);
      const ok = await isolate(async (rowTx) => {
        await upsertListingWinner(rowTx, rec, acceptFor(rec, network), {
          resourceKey,
          resourceUrl,
          method,
          network,
          ids,
          rid,
          ehash,
          pid,
        });
      });
      if (!ok) {
        invalidSkipped++;
        listingFailed.add(resourceKey);
        logEvmLaneDbRowSkip("listing_upsert");
      }
    }

    for (const { record: rec, verdict, status } of rows) {
      const network = toCaip2(rec.chain) ?? ROBINHOOD_CAIP2;
      const resourceKey = normalizeResourceKey(rec.resource);
      const endpointId = await evmLaneEndpointIdForKey(tx, resourceKey);
      if (!endpointId) {
        if (!listingFailed.has(resourceKey)) {
          invalidSkipped++;
          logEvmLaneDbRowSkip("endpoint_missing");
        }
        continue;
      }

      const { http, payload } = deliveredFlags(status, rec.httpStatus);
      const spent = status === "settled" ? rec.amountAtomic : "0";
      const txHash = rec.settlementTx;
      /** chain check で見つけた tx。売り手レシートではないので lateSettlement で vet402_index にする。 */
      const lateSettlement =
        txHash && rec.chainCheck
          ? { source: "chain_read" as const, txHash, linkedAt: rec.at, matchedBy: "evm_lane_public_record" as const }
          : undefined;
      const dedupeKey =
        txHash ??
        createHash("sha256")
          .update(`${network}\n${resourceKey}\n${rec.at}\n${rec.payTo}`)
          .digest("hex");

      const existing = txHash
        ? await tx.execute(sql`
            SELECT id::text FROM x402_l1_purchases
            WHERE network = ${network} AND lower(tx_hash) = lower(${txHash})
            LIMIT 1
          `)
        : await tx.execute(sql`
            SELECT id::text FROM x402_l1_purchases
            WHERE network = ${network} AND endpoint_id = ${endpointId}::uuid
              AND attempted_at = ${rec.at}::timestamptz AND tx_hash IS NULL
            LIMIT 1
          `);
      const exists = (Array.isArray(existing) ? existing : (existing as { rows?: unknown[] }).rows ?? []).length > 0;
      if (exists) {
        skipped++;
        continue;
      }

      const ok = await isolate(async (rowTx) => {
        await rowTx.insert(x402L1Purchases).values({
          endpointId,
          attemptedAt: new Date(rec.at),
          status,
          network,
          asset: rec.asset.toLowerCase(),
          payTo: rec.payTo.toLowerCase(),
          amountUnits: rec.amountAtomic,
          spentUnits: spent,
          payer: rec.payer.toLowerCase(),
          txHash,
          authNonce: null,
          httpStatusPaid: http,
          latencyMs: null,
          payloadNonEmpty: payload,
          contentTypeMatch: null,
          l2Schema: "no_declaration",
          rawResponseMeta: {
            evmLane: rec.lane,
            evmLaneIngest: true,
            verdictStatus: verdict?.status ?? null,
            chainCheck: rec.chainCheck ?? null,
            dedupeKey,
            ...(lateSettlement ? { lateSettlement } : {}),
          },
          settlementVerified:
            status === "settled" && rec.chainCheck === "transfer_found" ? true : status === "settled" ? true : null,
          settlementVerifiedAt: status === "settled" ? new Date(rec.at) : null,
          settlementVerifyReason: status === "settled" ? "evm_lane_public_record" : (verdict?.rule ?? null),
        });
      });
      if (!ok) {
        invalidSkipped++;
        logEvmLaneDbRowSkip("purchase_insert");
      } else inserted++;
    }
  });

  return { scanned: rows.length, inserted, skipped, invalidSkipped };
}

/** l1.byChain の結合キー（chainLabel → chainIdentity と同じ系列）。 */
export function robinhoodChainLabelForByChain(): string {
  return chainLabel(ROBINHOOD_CAIP2);
}
