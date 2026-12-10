// ============================================================
// 同じ resource_id（同じ URL と method）に出品が複数あるときの決め手（D2 設計書 §2.3.5・§8 (b)）。
// identify・resolve・find が、ここの並びだけを使う。
//   network を名乗らない問い: SDK の既定の網（CHAIN_PROFILES.base）の掲載中を PICK の手前に 1 段。
//   network を名乗った問い: その網の掲載中の PICK 先頭。無ければ組全体の PICK 先頭（network_unmatched は answer 層）。
//   それ以外の同点: 掲載中（active）→ 最初に載った時刻 first_seen_at（古い方。NULL は後ろ）→ id（昇順）。
// 同期のたびに書き換わる last_seen_at は使わない（D07）。
// ============================================================
import { sql } from "drizzle-orm";
import { usageChainOf } from "@/lib/api/decision-usage";
import { CHAIN_PROFILES } from "../../../packages/sdk/src/chain-profile.js";

/** SDK pay() / safePay() の既定レール（packages/sdk/src/chain-profile.ts の base）。サーバに CAIP-2 を直書きしない。 */
export const SDK_DEFAULT_PAYMENT_NETWORK = CHAIN_PROFILES.base.network;

/** x402_endpoints を 1 行に決める ORDER BY（表の別名なしで書く）。 */
export const ENDPOINT_PICK_ORDER = sql`status = 'active' DESC, first_seen_at ASC NULLS LAST, id ASC`;

/** JS の決め手が読む first_seen_at の形（UTC・固定幅）。接続の TimeZone に左右されない。 */
export const FIRST_SEEN_KEY_SQL = sql.raw(`to_char(first_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')`);

function codeUnitCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export type EndpointPickKey = { status: string; first_seen_key?: string | null; observatory_id: string };

export type PrimaryPickRow = EndpointPickKey & { network: string | null };

function listingMatchesNetwork(listingNetwork: string | null, targetCaip: string): boolean {
  if (listingNetwork === null || listingNetwork === "") return false;
  return usageChainOf(listingNetwork) === targetCaip;
}

export type PrimaryPickOpts = { /** CAIP-2（usageChainOf 済み）。無いときは §8 (b) の SDK 既定の網を先にする。 */ network?: string };

/**
 * 兄弟の組（または同点の候補）から主を 1 行選ぶ。PICK の前段に network / SDK 既定の網を挟む（§8）。
 */
export function pickPrimaryListing<R extends PrimaryPickRow>(rows: readonly R[], opts: PrimaryPickOpts = {}): R | null {
  if (rows.length === 0) return null;
  const active = rows.filter((r) => r.status === "active");
  if (opts.network) {
    const onNet = active.filter((r) => listingMatchesNetwork(r.network, opts.network!));
    const picked = pickBestEndpointRow(onNet);
    if (picked) return picked;
    return pickBestEndpointRow(rows);
  }
  const onDefault = active.filter((r) => listingMatchesNetwork(r.network, SDK_DEFAULT_PAYMENT_NETWORK));
  const pickedDefault = pickBestEndpointRow(onDefault);
  if (pickedDefault) return pickedDefault;
  return pickBestEndpointRow(rows);
}

/** ENDPOINT_PICK_ORDER と同じ順の比較（負なら a が先）。 */
export function compareEndpointRowsForResourcePick(a: EndpointPickKey, b: EndpointPickKey): number {
  const aActive = a.status === "active" ? 1 : 0;
  const bActive = b.status === "active" ? 1 : 0;
  if (bActive !== aActive) return bActive - aActive;
  const aFirst = a.first_seen_key ?? null;
  const bFirst = b.first_seen_key ?? null;
  if (aFirst !== bFirst) {
    if (aFirst === null) return 1;
    if (bFirst === null) return -1;
    return codeUnitCompare(aFirst, bFirst);
  }
  return codeUnitCompare(a.observatory_id, b.observatory_id);
}

export function pickBestEndpointRow<R extends EndpointPickKey>(rows: readonly R[]): R | null {
  if (rows.length === 0) return null;
  return [...rows].sort(compareEndpointRowsForResourcePick)[0] ?? null;
}

/** pickPrimaryListing と同じ順で 2 行を比較（負なら a が先）。 */
export function compareRowsForPrimaryPick(a: PrimaryPickRow, b: PrimaryPickRow, opts: PrimaryPickOpts = {}): number {
  const winner = pickPrimaryListing([a, b], opts);
  if (winner === a) return -1;
  if (winner === b) return 1;
  return 0;
}

export function activeEndpointIsResourcePick(alias: string) {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error(`invalid sql alias: ${alias}`);
  const e = sql.raw(alias);
  return sql`NOT EXISTS (
      SELECT 1 FROM x402_endpoints pick_o
      WHERE ${e}.resource_id IS NOT NULL
        AND pick_o.resource_id = ${e}.resource_id
        AND pick_o.id <> ${e}.id
        AND pick_o.status = 'active'
        AND (
          (pick_o.first_seen_at IS NOT NULL AND ${e}.first_seen_at IS NULL)
          OR pick_o.first_seen_at < ${e}.first_seen_at
          OR (pick_o.first_seen_at IS NOT DISTINCT FROM ${e}.first_seen_at AND pick_o.id < ${e}.id)
        )
    )`;
}