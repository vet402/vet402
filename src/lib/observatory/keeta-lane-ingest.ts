// ============================================================
// vet402 Keeta レーン（vet402-solana remeasure）の公開購入記録を
// Observatory L1 台帳（x402_l1_purchases）へ写す（2026-12-02）。
//
// 購入の実行は vet402-solana の keeta-lane（~/vet402-solana）。正本は
//   results/remeasure/keeta-YYYY-MM-DD.json
// の vet402-remeasure ファイル。vouch の L1 ランナー（/api/cron/l1-purchase）は
// Solana・XRPL 等を扱うが Keeta はここで取り込む（EVM Robinhood と同型）。
//
// 冪等: (network, lower(tx_hash)) の一意制約。tx が無い行は endpoint と時刻で重複を避ける。
// ============================================================
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { canonicalUrl, endpointHash, payeeId, resourceId } from "@/lib/ids/canonical";
import { x402Endpoints, x402L1Purchases } from "@/lib/db/schema";
import { normalizeResourceKey } from "./catalog-source";
import { chainLabel, publicChainLabel } from "./chains";

export const KEETA_REMEASURE_KIND = "vet402-remeasure";

export const KEETA_CAIP2 = "keeta:21378";

/** vet402-solana src/keeta/constants.ts と同じ Keeta mainnet USDC トークン識別子。 */
export const KEETA_USDC = "keeta_amnkge74xitii5dsobstldatv3irmyimujfjotftx7plaaaseam4bntb7wnna";

/** x402_endpoints.source — カタログ同期・L0/L1 候補・公開掲載数の対象外（vet402_evm_lane と同型）。 */
export const KEETA_LANE_ENDPOINT_SOURCE = "vet402_keeta_lane";

/** vet402-solana remeasure/constants の RM_NOTE と同じ（export の settlement_source 文脈用に raw にも残す）。 */
export const KEETA_REMEASURE_NOTE =
  "Repeat test purchase by vet402 from a seller it paid before. Not organic demand.";

export type KeetaRemeasureRow = {
  at: string;
  url: string;
  requestUrl?: string;
  payTo: string;
  expectedPayTo?: string;
  outcome: string;
  reason?: string;
  settled?: boolean;
  delivered?: boolean;
  httpStatus?: number;
  bodyBytes?: number;
  tx?: string;
  sellerTx?: string;
  priceUsdc?: string;
  key?: string;
};

export type KeetaRemeasureFile = {
  kind: string;
  version?: number;
  chain: string;
  network: string;
  date: string;
  payer: string;
  note: string;
  rows: KeetaRemeasureRow[];
};

export type KeetaLanePublicCounts = {
  /** outcome=sent の行（公開 remeasure の購入行）。 */
  published: number;
  /** sent かつ delivered 相当（http 2xx・本文あり）。 */
  delivered: number;
  /** delivered かつ tx あり（L1 settled）。 */
  settled: number;
};

function priceUsdcToAtomic(priceUsdc: string | undefined): string {
  if (!priceUsdc) return "0";
  const trimmed = priceUsdc.trim();
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(trimmed);
  if (!m) throw new Error(`keeta-lane-ingest: bad priceUsdc ${JSON.stringify(priceUsdc)}`);
  const whole = m[1] ?? "0";
  const frac = (m[2] ?? "").padEnd(6, "0").slice(0, 6);
  return `${whole}${frac}`.replace(/^0+(?=\d)/, "") || "0";
}

function rowDelivered(row: KeetaRemeasureRow, status: string): boolean {
  if (status !== "settled") return false;
  if (row.delivered === false) return false;
  const code = row.httpStatus;
  if (typeof code !== "number" || code < 200 || code > 299 || code === 202) return false;
  if (row.bodyBytes === 0) return false;
  return true;
}

function purchaseStatus(row: KeetaRemeasureRow): string {
  if (row.outcome !== "sent") return "settle_failed";
  if (row.settled && row.tx) return "settled";
  return "settle_failed";
}

export type KeetaLaneIngestRow = {
  file: KeetaRemeasureFile;
  row: KeetaRemeasureRow;
  status: string;
};

export function keetaLaneIngestRowsFromFile(file: KeetaRemeasureFile): KeetaLaneIngestRow[] {
  if (file.kind !== KEETA_REMEASURE_KIND) {
    throw new Error(`keeta-lane-ingest: unexpected kind ${JSON.stringify(file.kind)}`);
  }
  if (file.network !== KEETA_CAIP2) {
    throw new Error(`keeta-lane-ingest: unexpected network ${JSON.stringify(file.network)}`);
  }
  const out: KeetaLaneIngestRow[] = [];
  for (const row of file.rows ?? []) {
    if (row.outcome !== "sent") continue;
    out.push({ file, row, status: purchaseStatus(row) });
  }
  return out;
}

export function keetaLanePublicCounts(rows: readonly KeetaLaneIngestRow[]): KeetaLanePublicCounts {
  let published = 0;
  let delivered = 0;
  let settled = 0;
  for (const { row, status } of rows) {
    published++;
    if (rowDelivered(row, status)) delivered++;
    if (status === "settled") settled++;
  }
  return { published, delivered, settled };
}

export function loadKeetaRemeasureJson(path: string): KeetaRemeasureFile {
  return JSON.parse(readFileSync(path, "utf8")) as KeetaRemeasureFile;
}

/** ディレクトリ内の keeta-*.json を日付順に読み、購入行を平坦化する。 */
export function loadKeetaRemeasureDir(dir: string): KeetaLaneIngestRow[] {
  const names = readdirSync(dir)
    .filter((n) => n.startsWith("keeta-") && n.endsWith(".json"))
    .sort();
  const out: KeetaLaneIngestRow[] = [];
  for (const name of names) {
    const file = loadKeetaRemeasureJson(join(dir, name));
    out.push(...keetaLaneIngestRowsFromFile(file));
  }
  return out;
}

export type KeetaLaneIngestResult = {
  scanned: number;
  inserted: number;
  skipped: number;
};

export async function ingestKeetaLaneRemeasure(
  db: NonNullable<ReturnType<typeof import("@/lib/db/client").getDb>>,
  rows: readonly KeetaLaneIngestRow[],
): Promise<KeetaLaneIngestResult> {
  let inserted = 0;
  let skipped = 0;

  for (const { file, row, status } of rows) {
    const network = file.network;
    const resourceUrl = row.url;
    const method = "GET";
    const resourceKey = normalizeResourceKey(resourceUrl);
    const ids = canonicalUrl(resourceUrl);
    const rid = resourceId(method, resourceUrl);
    const ehash = endpointHash(resourceUrl);
    const payTo = row.payTo;
    const pid = payeeId(network, payTo);
    const amountAtomic = priceUsdcToAtomic(row.priceUsdc);
    const accepts = [
      {
        scheme: "exact",
        network,
        amount: amountAtomic,
        asset: KEETA_USDC,
        payTo,
      },
    ];

    const ep = await db
      .insert(x402Endpoints)
      .values({
        resourceKey,
        resourceUrl,
        source: KEETA_LANE_ENDPOINT_SOURCE,
        method,
        network,
        payTo,
        priceAmount: amountAtomic,
        priceAsset: KEETA_USDC,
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
          payTo,
          priceAmount: amountAtomic,
          priceAsset: KEETA_USDC,
          rawAccepts: accepts,
          status: "active",
          delistedAt: null,
          lastSeenAt: sql`now()`,
          canonicalUrl: ids?.url ?? null,
          resourceId: rid,
          endpointHash: ehash,
          payeeId: pid,
        },
      })
      .returning();

    const endpointId = ep[0]?.id;
    if (!endpointId) throw new Error("keeta-lane-ingest: endpoint insert returned no id");

    const http = typeof row.httpStatus === "number" ? row.httpStatus : null;
    const payload =
      status === "settled" && http !== null && http >= 200 && http < 300 && http !== 202 && (row.bodyBytes ?? 0) > 0;
    const spent = status === "settled" ? amountAtomic : "0";
    const blockHash = row.tx?.trim() || null;
    /** settle_failed など未確定行のブロック hash は tx_hash に載せない（seller_claim に見えないようにする）。 */
    const tx = status === "settled" ? blockHash : null;
    const remeasureNote = file.note?.trim() || KEETA_REMEASURE_NOTE;
    const lateSettlement =
      status === "settled" && tx
        ? {
            source: "chain_read" as const,
            txHash: tx,
            linkedAt: row.at,
            matchedBy: "keeta_lane_public_record" as const,
          }
        : undefined;
    const dedupeKey =
      blockHash ??
      createHash("sha256")
        .update(`${network}\n${resourceKey}\n${row.at}\n${payTo}`)
        .digest("hex");

    const existing = tx
      ? await db.execute(sql`
          SELECT id::text FROM x402_l1_purchases
          WHERE network = ${network} AND lower(tx_hash) = lower(${tx})
          LIMIT 1
        `)
      : await db.execute(sql`
          SELECT id::text FROM x402_l1_purchases
          WHERE network = ${network} AND endpoint_id = ${endpointId}::uuid
            AND attempted_at = ${row.at}::timestamptz AND tx_hash IS NULL
          LIMIT 1
        `);
    const exists = (Array.isArray(existing) ? existing : (existing as { rows?: unknown[] }).rows ?? []).length > 0;
    if (exists) {
      skipped++;
      continue;
    }

    await db.insert(x402L1Purchases).values({
      endpointId,
      attemptedAt: new Date(row.at),
      status,
      network,
      asset: KEETA_USDC,
      payTo,
      amountUnits: amountAtomic,
      spentUnits: spent,
      payer: file.payer,
      txHash: tx,
      authNonce: null,
      httpStatusPaid: http,
      latencyMs: null,
      payloadNonEmpty: payload,
      contentTypeMatch: null,
      l2Schema: "no_declaration",
      rawResponseMeta: {
        keetaLaneIngest: true,
        remeasureNote,
        remeasureNotOrganicDemand: true,
        sellerTx: row.sellerTx ?? null,
        dedupeKey,
        ...(status !== "settled" && blockHash ? { unlinkedBlockHash: blockHash } : {}),
        ...(lateSettlement ? { lateSettlement } : {}),
      },
      settlementVerified: status === "settled" ? true : null,
      settlementVerifiedAt: status === "settled" ? new Date(row.at) : null,
      settlementVerifyReason: status === "settled" ? "keeta_lane_public_record" : row.reason ?? null,
    });
    inserted++;
  }

  return { scanned: rows.length, inserted, skipped };
}

/** l1.byChain の結合キー（chainLabel → chainIdentity と同じ系列）。 */
export function keetaChainLabelForByChain(): string {
  return chainLabel(KEETA_CAIP2);
}

export function keetaPublicChainLabel(): string {
  return publicChainLabel(KEETA_CAIP2);
}