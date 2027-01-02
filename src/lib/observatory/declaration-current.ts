// ============================================================
// 「宣言が今のものでない」の定義（cdp_bazaar のみ・2026-12-10）。
//
// 出どころが cdp_bazaar の行について、その last_seen_at より後に始まり閉じた
// 強い周回（x402_catalog_passes・weak=false・source=cdp_bazaar）が
// DELIST_MIN_STRONG_PASSES 回以上なら、カタログに載っている宣言は更新されていないとみなす。
// cdp 以外・last_seen_at が無い行は常に「今のもの」。
//
// vet402_evm_lane の写しは、宣言そのものが無い（自分の購入の値）ので、照合だけを省く（attachDeclarationFreshness）。
//
// L0 の価格・payTo/network 照合の省略、旧規則測り直し（l0-rule-change.ts）の判定、
// プローブ対象の読み込みは、すべてここを参照する。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { DELIST_MIN_STRONG_PASSES } from "./catalog-cursor";
import { CATALOG_SOURCE } from "./catalog-source";
import { EVM_LANE_ENDPOINT_SOURCE } from "./evm-lane-ingest";
import type { ProbeTarget } from "./l0-probe";

export { DELIST_MIN_STRONG_PASSES as DECLARATION_NOT_CURRENT_MIN_STRONG_PASSES };

export type DeclarationNotCurrentMeta = {
  lastSeenAt: string;
  strongPassesSince: number;
  /** 売り手の宣言ではなく、vet402 の最後の購入の額と受取先である行。 */
  copiedFromPurchase?: true;
};

export type DeclarationFreshnessInput = {
  source: string | null | undefined;
  lastSeenAt: Date | string | null | undefined;
  strongPassesSinceLastSeen: number;
};

/** 宣言が今のものか。cdp 以外は常に true。 */
export function declarationIsCurrent(input: DeclarationFreshnessInput): boolean {
  if (input.source !== CATALOG_SOURCE) return true;
  if (input.lastSeenAt == null || input.lastSeenAt === "") return true;
  return input.strongPassesSinceLastSeen < DELIST_MIN_STRONG_PASSES;
}

/** not current ならメタ、current なら null。 */
export function declarationNotCurrentMeta(input: DeclarationFreshnessInput): DeclarationNotCurrentMeta | null {
  if (declarationIsCurrent(input)) return null;
  const lastSeenAt =
    input.lastSeenAt instanceof Date ? input.lastSeenAt.toISOString() : String(input.lastSeenAt);
  return { lastSeenAt, strongPassesSince: input.strongPassesSinceLastSeen };
}

/**
 * last_seen_at の後に閉じた強い周回の件数（e = x402_endpoints の別名）。
 * beforeProbe を渡すと、そのプローブ行（別名）の probed_at より前に閉じた周回だけ数える。
 */
export function strongPassesSinceLastSeenSql(e: string, beforeProbe?: string): SQL {
  const ep = sql.raw(e);
  const before =
    beforeProbe === undefined
      ? sql``
      : sql`AND cp.completed_at < ${sql.raw(beforeProbe)}.probed_at`;
  return sql`(
    SELECT count(*)::int
    FROM x402_catalog_passes cp
    WHERE cp.source = ${CATALOG_SOURCE}
      AND cp.weak = false
      AND ${ep}.source = ${CATALOG_SOURCE}
      AND ${ep}.last_seen_at IS NOT NULL
      AND cp.started_at > ${ep}.last_seen_at
      ${before}
  )`;
}

/** SQL: 宣言が今のものでない（boolean）。 */
export function declarationNotCurrentSql(e: string, beforeProbe?: string): SQL {
  const ep = sql.raw(e);
  return sql`(
    ${ep}.source = ${CATALOG_SOURCE}
    AND ${ep}.last_seen_at IS NOT NULL
    AND coalesce(${strongPassesSinceLastSeenSql(e, beforeProbe)}, 0) >= ${DELIST_MIN_STRONG_PASSES}
  )`;
}

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

/** DB 行から ProbeTarget の宣言付加情報を付ける（strong_passes_since 列があること）。 */
export function attachDeclarationFreshness(
  target: ProbeTarget,
  row: {
    source?: unknown;
    last_seen_at?: unknown;
    strong_passes_since?: unknown;
  },
): ProbeTarget {
  const source = (row.source as string | null | undefined) ?? target.source ?? null;
  const strongPassesSinceLastSeen = num(row.strong_passes_since);
  const lastSeenRaw = row.last_seen_at;
  const lastSeenAt =
    lastSeenRaw instanceof Date
      ? lastSeenRaw
      : lastSeenRaw === null || lastSeenRaw === undefined
        ? null
        : String(lastSeenRaw);
  // evm レーンの写しの額と受取先は、売り手の宣言ではなく自分の最後の購入。値上げや為替の計算し直しを売り手の fail にしない
  // （2027-01-02・本物の 28 件に当てて、払える店が price_mismatch になるのを見た）。受取先や網が違えば unverified。
  if (source === EVM_LANE_ENDPOINT_SOURCE) {
    const seen = lastSeenAt instanceof Date ? lastSeenAt.toISOString() : (lastSeenAt ?? "");
    return { ...target, source, declarationNotCurrent: { lastSeenAt: seen, strongPassesSince: 0, copiedFromPurchase: true } };
  }
  const notCurrent = declarationNotCurrentMeta({ source, lastSeenAt, strongPassesSinceLastSeen });
  if (!notCurrent) return { ...target, source };
  return { ...target, source, declarationNotCurrent: notCurrent };
}

/** SELECT に足す列（e = endpoints 別名）。 */
export function declarationFreshnessSelectSql(e: string): SQL {
  const ep = sql.raw(e);
  return sql`${ep}.last_seen_at, coalesce(${strongPassesSinceLastSeenSql(e)}, 0) AS strong_passes_since`;
}

type SqlExec = { execute: (query: SQL) => Promise<unknown> };

/** x402_endpoints から L0 の ProbeTarget を読む（宣言の鮮度付き）。 */
export async function loadProbeTargetForEndpoint(db: SqlExec, endpointId: string): Promise<ProbeTarget | null> {
  const raw = await db.execute(sql`
    SELECT e.resource_url, e.method, e.pay_to, e.network, e.price_amount, e.price_asset, e.source,
      ${declarationFreshnessSelectSql("e")}
    FROM x402_endpoints e
    WHERE e.id = ${endpointId}::uuid
  `);
  const rows = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
  const r = rows[0];
  if (!r || typeof r.resource_url !== "string") return null;
  const base: ProbeTarget = {
    resourceUrl: r.resource_url,
    method: str(r.method),
    payTo: str(r.pay_to),
    network: str(r.network),
    priceAmount: str(r.price_amount),
    priceAsset: str(r.price_asset),
    source: str(r.source),
  };
  return attachDeclarationFreshness(base, r);
}