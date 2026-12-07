// ============================================================
// /commitments の指紋が、Base のどの錨定の取引に最初に刻まれたかを探す（2026-12-07）。
//
// 本番 DB には書かない。ledger_anchors（day・root_hash・anchored_tx）を読み、
// 公開日の2日前からの錨定済みの日を古い順に数件だけ RPC で読み、calldata の
// `:commitments:<sha256>` が指紋と合う最初の取引を返す。日と root と署名者も
// verifyAnchorBaseTx で確かめる（別の財布や別の日の取引を拾わない）。
// ============================================================
import { unstable_cache } from "next/cache";
import { isAddress, type Address, type Hex } from "viem";
import { sql } from "drizzle-orm";
import {
  ANCHOR_BASE_CHAIN_ID,
  createAnchorBaseRpc,
  parseAnchorCommitmentsHash,
  verifyAnchorBaseTx,
  type AnchorBaseRpc,
} from "@/lib/observatory/anchor-base";
import { getDb } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { COMMITMENTS_HISTORY, type CommitmentsHistoryEntry } from "@/lib/commitments/commitments-canon";

/** 日次の錨定の定時（Mac mini の launchd・20:15 JST）。封印は 10:30 UTC。 */
export const COMMITMENTS_ANCHOR_SCHEDULE_UTC = "11:15";
/** 1つの指紋について読む錨定の日の上限（RPC の呼び出しを有限にする）。 */
export const COMMITMENTS_ANCHOR_SCAN_LIMIT = 6;
const DEFAULT_RPC = "https://mainnet.base.org";

export type AnchoredDayRow = { day: string; rootHash: string; anchoredTx: string };

export type CommitmentsFirstAnchor = {
  chainId: number;
  day: string;
  txHash: string;
  txUrl: string;
};

export type CommitmentsHistoryRow = CommitmentsHistoryEntry & { firstAnchor: CommitmentsFirstAnchor | null };

export function addUtcDays(day: string, delta: number): string {
  const ms = Date.parse(`${day}T00:00:00.000Z`) + delta * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/** RPC で錨定の取引が読めなかった。unstable_cache に null を残さないために投げる。 */
export class CommitmentsAnchorUnreadable extends Error {
  constructor(txHash: string) {
    super(`anchor tx unreadable: ${txHash}`);
    this.name = "CommitmentsAnchorUnreadable";
  }
}

/** 錨定の取引が、この指紋を最初に刻んだものか。rows は day の昇順で渡す。 */
export async function findFirstCommitmentsAnchor(
  hash: string,
  rows: readonly AnchoredDayRow[],
  rpc: AnchorBaseRpc,
  signer: Address,
): Promise<CommitmentsFirstAnchor | null> {
  const want = hash.toLowerCase();
  for (const row of rows.slice(0, COMMITMENTS_ANCHOR_SCAN_LIMIT)) {
    const txHash = row.anchoredTx as Hex;
    const tx = await rpc.getTransaction(txHash);
    // ledger_anchors に入る tx は登録時に確かめてある。読めないのは RPC の失敗なので、「刻まれていない」として返さず投げる（null を cache に残さない）。
    if (!tx) throw new CommitmentsAnchorUnreadable(txHash);
    if (parseAnchorCommitmentsHash(tx.input) !== want) continue;
    const verified = await verifyAnchorBaseTx(txHash, row.day, row.rootHash, signer, rpc);
    if (!verified.ok && (verified.error === "anchor_tx_receipt_failed" || verified.error === "anchor_tx_not_found")) {
      throw new CommitmentsAnchorUnreadable(txHash);
    }
    if (!verified.ok) continue;
    return {
      chainId: ANCHOR_BASE_CHAIN_ID,
      day: row.day,
      txHash: row.anchoredTx,
      txUrl: `https://basescan.org/tx/${row.anchoredTx}`,
    };
  }
  return null;
}

async function anchoredDaysFrom(fromDay: string, limit: number): Promise<AnchoredDayRow[]> {
  const db = getDb();
  if (!db) return [];
  const raw = await db.execute(sql`
    SELECT day, root_hash, anchored_tx FROM ledger_anchors
    WHERE day >= ${fromDay} AND anchored_tx IS NOT NULL
    ORDER BY day ASC LIMIT ${limit}
  `);
  const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as Record<string, unknown>[];
  return rows.map((r) => ({ day: String(r.day), rootHash: String(r.root_hash), anchoredTx: String(r.anchored_tx) }));
}

async function readHistoryRows(): Promise<CommitmentsHistoryRow[]> {
  const signerRaw = (process.env.ANCHOR_BASE_SIGNER ?? "").trim();
  if (!isAddress(signerRaw)) return COMMITMENTS_HISTORY.map((e) => ({ ...e, firstAnchor: null }));
  const rpcUrl = (process.env.ANCHOR_BASE_RPC_URL ?? DEFAULT_RPC).trim() || DEFAULT_RPC;
  const rpc = createAnchorBaseRpc(rpcUrl);
  const out: CommitmentsHistoryRow[] = [];
  for (const entry of COMMITMENTS_HISTORY) {
    // その日の 11:15 UTC の錨定は前日（とそれ以前の残り）を刻むので、公開日の2日前から読む。
    const rows = await anchoredDaysFrom(addUtcDays(entry.publishedOn, -2), COMMITMENTS_ANCHOR_SCAN_LIMIT);
    out.push({ ...entry, firstAnchor: await findFirstCommitmentsAnchor(entry.hash, rows, rpc, signerRaw as Address) });
  }
  return out;
}

const cachedHistoryRows = unstable_cache(readHistoryRows, ["commitments-anchor-history-v1"], { revalidate: 600 });

/** 頁と API が読む。DB・RPC が読めないときは firstAnchor を null にして返す（指紋そのものは常に出す）。 */
export async function commitmentsHistoryWithAnchors(): Promise<{ rows: CommitmentsHistoryRow[]; anchorsReadable: boolean }> {
  try {
    return { rows: await cachedHistoryRows(), anchorsReadable: true };
  } catch (error) {
    logServerErrorSafe("commitments_anchor_history", error);
    return { rows: COMMITMENTS_HISTORY.map((e) => ({ ...e, firstAnchor: null })), anchorsReadable: false };
  }
}
