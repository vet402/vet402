import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { billingPlanIdFromAuth, sellerChangeAlertsLimitFor, type BillingPlanId } from "@/lib/billing/plans";
import { planEnforcedForKey } from "@/lib/billing/enforced-plan";

// 1 本の鍵の売り手の通知（watchlist_entries の target_type='seller' かつ active）が、
// plan の上限（sellerChangeAlertsLimit）の 8 割に届いたら運営に非公開で知らせる日次の見張り（2026-12-14）。
//
// 知らせに載せるのは 鍵の内部 id の先頭 8 桁・件数・plan・上限・段 だけ。鍵の値・持ち主・メール・user_id は載せない。
// 段は 0（8 割未満）/ 80（8 割以上）/ 100（上限に達した）。同じ鍵の同じ段は 1 回だけ知らせる。
// 段が上がったときだけ知らせ、下がったときは段を戻すだけ（次にまた上がれば知らせる）。
//
// 段は indexer_checkpoints の 1 行（scope = "seller-watch-cap:<鍵の id>"、last_block = 段、
// last_cursor = "件数|plan|上限"）に置く。allowlist-notify と同じ置き場で、表は増やさない。
// 段の書き換えは「前の段がまだ同じなら」の条件つき upsert で、同時に 2 回走っても知らせは 1 回。
//
// 知らせの経路: Vercel の cron は応答を誰も読まないので、知らせは
//   (1) この回のサーバーログ（logServerInfoSafe）と
//   (2) GET /api/cron/seller-watch-cap/status（CRON_SECRET）の一覧
// に出す。payer-reconcile/status と同じく、手元の見張りがこの一覧を読んで ALERTS に書く。

export const SELLER_WATCH_CAP_SCOPE_PREFIX = "seller-watch-cap:";

export type SellerWatchCapStage = 0 | 80 | 100;

/** 件数と上限から段を出す。上限が 0 以下の plan は見張らない（常に 0）。 */
export function sellerWatchCapStage(count: number, limit: number): SellerWatchCapStage {
  if (!(limit > 0)) return 0;
  if (count >= limit) return 100;
  // 8 割 = count / limit >= 0.8。整数で比べる（500 なら 400、50 なら 40）。
  if (count * 5 >= limit * 4) return 80;
  return 0;
}

export type SellerWatchCapNotice = {
  /** 鍵の内部 id（uuid）の先頭 8 桁。 */
  key: string;
  count: number;
  plan: BillingPlanId;
  limit: number;
  stage: 80 | 100;
};

/** 知らせの 1 行。鍵の値・持ち主・メールは引数に無いので載りようがない。 */
export function formatSellerWatchCapNotice(n: SellerWatchCapNotice): string {
  const what = n.stage === 100 ? "上限に達した" : "上限の8割を越えた";
  return `売り手の通知の登録が${what}: key=${n.key} count=${n.count} plan=${n.plan} limit=${n.limit}`;
}

export function keyPrefix8(apiKeyId: string): string {
  return apiKeyId.replace(/-/g, "").slice(0, 8);
}

type Db = NonNullable<ReturnType<typeof getDb>>;

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}

export type SellerWatchCapRunSummary = {
  examined: number;
  notices: SellerWatchCapNotice[];
};

export type SellerWatchCapDeps = {
  db?: Db | null;
  /** 鍵が今どの plan として動くか。既定は認証と同じ planEnforcedForKey。 */
  planFor?: (storedPlan: string, ownerId: string) => Promise<string>;
  now?: () => Date;
};

/** 1 回の見張り。段が上がった鍵だけ notices に入る。 */
export async function runSellerWatchCapWatch(deps: SellerWatchCapDeps = {}): Promise<SellerWatchCapRunSummary> {
  const db = deps.db !== undefined ? deps.db : getDb();
  if (!db) throw new Error("seller_watch_cap_db_unavailable");
  const planFor = deps.planFor ?? ((p: string, owner: string) => planEnforcedForKey(p, owner));
  const now = (deps.now ?? (() => new Date()))();

  const counted = rowsOf<{ api_key_id: string; plan: string; owner_id: string; n: number }>(
    await db.execute(sql`
      SELECT w.api_key_id::text AS api_key_id,
             k.plan AS plan,
             COALESCE(k.user_id, k.id)::text AS owner_id,
             count(*)::int AS n
      FROM watchlist_entries w
      JOIN api_keys k ON k.id = w.api_key_id
      WHERE w.target_type = 'seller' AND w.active AND k.revoked_at IS NULL
      GROUP BY w.api_key_id, k.plan, COALESCE(k.user_id, k.id)
    `),
  );
  const prior = rowsOf<{ scope: string; last_block: string | number }>(
    await db.execute(sql`
      SELECT scope, last_block
      FROM indexer_checkpoints
      WHERE scope LIKE ${SELLER_WATCH_CAP_SCOPE_PREFIX + "%"}
    `),
  );
  const priorStage = new Map<string, number>();
  for (const r of prior) priorStage.set(r.scope.slice(SELLER_WATCH_CAP_SCOPE_PREFIX.length), Number(r.last_block));

  const current = new Map<string, { count: number; plan: BillingPlanId; limit: number; stage: SellerWatchCapStage }>();
  for (const r of counted) {
    const plan = billingPlanIdFromAuth(await planFor(r.plan, r.owner_id));
    const limit = sellerChangeAlertsLimitFor(plan);
    const count = Number(r.n);
    current.set(r.api_key_id, { count, plan, limit, stage: sellerWatchCapStage(count, limit) });
  }
  // 前に段を持っていたが、今は登録が無い・鍵が消えた鍵は 0 に戻す。
  for (const id of priorStage.keys()) {
    if (!current.has(id)) current.set(id, { count: 0, plan: "free", limit: 0, stage: 0 });
  }

  const notices: SellerWatchCapNotice[] = [];
  for (const [apiKeyId, c] of current) {
    const prev = priorStage.get(apiKeyId) ?? 0;
    if (c.stage === prev) continue;
    const scope = SELLER_WATCH_CAP_SCOPE_PREFIX + apiKeyId;
    const cursor = `${c.count}|${c.plan}|${c.limit}`;
    // 前の段のままなら書く。別の回が先に書いていれば 0 行で、知らせない。
    const written = rowsOf<{ scope: string }>(
      await db.execute(sql`
        INSERT INTO indexer_checkpoints (scope, last_block, last_cursor, updated_at)
        VALUES (${scope}, ${c.stage}, ${cursor}, ${now.toISOString()}::timestamptz)
        ON CONFLICT (scope) DO UPDATE
          SET last_block = excluded.last_block,
              last_cursor = excluded.last_cursor,
              updated_at = excluded.updated_at
          WHERE indexer_checkpoints.last_block = ${prev}
        RETURNING scope
      `),
    );
    if (written.length === 0) continue;
    if (c.stage > prev) {
      notices.push({ key: keyPrefix8(apiKeyId), count: c.count, plan: c.plan, limit: c.limit, stage: c.stage as 80 | 100 });
    }
  }
  notices.sort((a, b) => b.stage - a.stage || a.key.localeCompare(b.key));
  return { examined: counted.length, notices };
}

export type SellerWatchCapStatusRow = SellerWatchCapNotice & { at: string };

/** 今 8 割以上にある鍵（段を書いた時刻つき）。手元の見張りが読む。 */
export async function listSellerWatchCapStatus(db: Db | null = getDb()): Promise<SellerWatchCapStatusRow[]> {
  if (!db) throw new Error("seller_watch_cap_db_unavailable");
  try {
    const rows = rowsOf<{ scope: string; last_block: string | number; last_cursor: string | null; updated_at: Date | string | null }>(
      await db.execute(sql`
        SELECT scope, last_block, last_cursor, updated_at
        FROM indexer_checkpoints
        WHERE scope LIKE ${SELLER_WATCH_CAP_SCOPE_PREFIX + "%"} AND last_block > 0
        ORDER BY updated_at DESC
      `),
    );
    return rows.map((r) => {
      const [count, plan, limit] = (r.last_cursor ?? "").split("|");
      return {
        key: keyPrefix8(r.scope.slice(SELLER_WATCH_CAP_SCOPE_PREFIX.length)),
        count: Number(count) || 0,
        plan: billingPlanIdFromAuth(plan ?? ""),
        limit: Number(limit) || 0,
        stage: Number(r.last_block) >= 100 ? 100 : 80,
        at: r.updated_at ? new Date(r.updated_at).toISOString() : "",
      };
    });
  } catch (error) {
    if (isMissingSchemaError(error)) return [];
    throw error;
  }
}
