// ============================================================
// ApiKeyRecord、MAX_KEYS_PER_OWNER、hashApiKey、generateApiKey、normalizePlan、verifyApiKey、touchApiKeyUsage、createApiKey、ほか 7 個 を export する。
// 入口: ApiKeyRecord、MAX_KEYS_PER_OWNER、hashApiKey、generateApiKey、normalizePlan、verifyApiKey、touchApiKeyUsage、createApiKey、getApiKeyById、revokeApiKey、rotateApiKey、ensureOwnerUserId、ほか 3 個。
// ============================================================
import { createHash, createHmac, randomBytes } from "node:crypto";
import { and, count, desc, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import type { NeonHttpDatabase } from "drizzle-orm/neon-http";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { isProduction } from "@/lib/config/env";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { secureCompare } from "@/lib/util/secure-compare";
import { getDb } from "./client";
import * as schema from "./schema";
import { apiKeys } from "./schema";

export type ApiKeyRecord = {
  id: string;
  plan: string;
  name: string | null;
  /**
   * 鍵の持ち主（api_keys.user_id・無ければ鍵 id そのもの——ensureOwnerUserId と同じ規則）。createApiKey は
   * 失効していない鍵が MAX_KEYS_PER_OWNER 未満のときだけ挿れる（9 本ある口座で 2 本同時 → 成功 1・合計 10）。
   * 「別々の呼び手」を数えるのはこの単位（lookup-caller.ts・2026-09-29）。
   */
  ownerId: string;
};

const VALID_PLANS = new Set(["free", "pro", "scale"]);
export const MAX_KEYS_PER_OWNER = 10;

export function hashApiKey(key: string): string {
  const pepper = process.env.API_KEY_PEPPER;
  if (pepper) {
    return createHmac("sha256", pepper).update(key).digest("hex");
  }
  return createHash("sha256").update(key).digest("hex");
}

function hashApiKeyLegacy(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

function safeCompare(a: string, b: string): boolean {
  return secureCompare(a, b);
}

export function generateApiKey(): string {
  return `vouch_live_${randomBytes(24).toString("hex")}`;
}

export function normalizePlan(plan: string): string {
  return VALID_PLANS.has(plan) ? plan : "free";
}

export async function verifyApiKey(token: string): Promise<ApiKeyRecord | null> {
  const db = getDb();
  if (!db) return null;

  const primaryHash = hashApiKey(token);
  const legacyHash = hashApiKeyLegacy(token);

  const rows = await db
    .select({
      id: apiKeys.id,
      plan: apiKeys.plan,
      name: apiKeys.name,
      keyHash: apiKeys.keyHash,
      userId: apiKeys.userId,
    })
    .from(apiKeys)
    .where(
      and(
        or(eq(apiKeys.keyHash, primaryHash), eq(apiKeys.keyHash, legacyHash)),
        isNull(apiKeys.revokedAt),
      ),
    )
    .limit(1);

  const record = rows[0];

  if (!record) return null;

  if (
    process.env.API_KEY_PEPPER &&
    safeCompare(record.keyHash, legacyHash) &&
    !safeCompare(record.keyHash, primaryHash)
  ) {
    // 2026-12-08: 書き換えは、読んだ時の旧ハッシュのままの行だけ。間に rotateApiKey が走っていたら、古い鍵の
    // ハッシュで新しい鍵を上書きして失効を取り消してしまう。
    void db
      .update(apiKeys)
      .set({ keyHash: hashApiKey(token) })
      .where(and(eq(apiKeys.id, record.id), eq(apiKeys.keyHash, legacyHash), isNull(apiKeys.revokedAt)))
      .catch((error) => logServerErrorSafe("api_key_rehash", error));
  }

  const expected = record.keyHash;
  const candidate = safeCompare(expected, primaryHash)
    ? primaryHash
    : safeCompare(expected, legacyHash)
      ? legacyHash
      : null;

  if (!candidate) return null;

  void touchApiKeyUsage(record.id).catch((error) => logServerErrorSafe("api_key_last_used", error));

  return {
    id: record.id,
    plan: normalizePlan(record.plan),
    name: record.name,
    ownerId: record.userId ?? record.id,
  };
}

/**
 * 認証が通ったキーの「最後に使った時刻」と「初めて使った時刻」を 1 本の UPDATE で書く
 * （2026-09-28 PMF 計測: 外部キーが実際に使われ始めたかを数える列）。
 * first_used_at は NULL のときだけ入る（COALESCE）。ホットパスのクエリ本数は増やさない。
 * 列は scripts/sql/2026-09-28-api-keys-first-used.sql（デプロイより先に適用する）。
 */
export async function touchApiKeyUsage(id: string, now: Date = new Date()): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db
    .update(apiKeys)
    .set({ lastUsedAt: now, firstUsedAt: sql`COALESCE(${apiKeys.firstUsedAt}, ${now.toISOString()}::timestamptz)` })
    .where(eq(apiKeys.id, id));
}

export const OWNER_RELATIONS = ["self", "related", "external", "prezenti_grantee"] as const;
export type OwnerRelation = (typeof OWNER_RELATIONS)[number];

export function isOwnerRelation(value: unknown): value is OwnerRelation {
  return typeof value === "string" && (OWNER_RELATIONS as readonly string[]).includes(value);
}

export async function createApiKey(params: {
  plan?: string;
  name?: string;
  userId?: string;
  /** 運用者が明示する印（scripts/create-api-key.ts）。無ければ同じ口座の鍵から受け継ぐ。 */
  ownerRelation?: OwnerRelation;
}): Promise<{ id: string; key: string; plan: string }> {
  const db = getDb();
  if (!db) {
    throw new Error("DATABASE_URL is not configured");
  }

  if (isProduction() && !process.env.API_KEY_PEPPER) {
    throw new Error("API_KEY_PEPPER is required in production");
  }

  if (params.ownerRelation !== undefined && !isOwnerRelation(params.ownerRelation)) {
    throw new Error("invalid_owner_relation");
  }

  const key = generateApiKey();
  const plan = normalizePlan(params.plan ?? "free");

  if (params.userId) {
    const row = await insertKeyWithinLimit(db, {
      userId: params.userId,
      keyHash: hashApiKey(key),
      plan,
      name: params.name ?? null,
      ownerRelation: params.ownerRelation ?? inheritedOwnerRelationSql(params.userId),
    });
    if (!row) throw new Error("key_limit_reached");
    return { id: row.id, key, plan: normalizePlan(row.plan) };
  }

  const [row] = await db
    .insert(apiKeys)
    .values({
      keyHash: hashApiKey(key),
      plan,
      name: params.name ?? null,
      userId: null,
      ownerRelation: params.ownerRelation ?? null,
    })
    .returning();

  return { id: row.id, key, plan: normalizePlan(row.plan) };
}

/**
 * Adds one key when the account holds fewer than MAX_KEYS_PER_OWNER active keys, and returns null otherwise.
 * Creations for one account take turns: the lock is the first statement of the transaction, so the count in the
 * second statement sees every key committed before it. Production uses the Neon HTTP driver, which runs db.batch()
 * as one transaction. postgres-js (tests, local) has no batch and uses .transaction().
 */
async function insertKeyWithinLimit(
  db: NonNullable<ReturnType<typeof getDb>>,
  row: { userId: string; keyHash: string; plan: string; name: string | null; ownerRelation: string | SQL },
): Promise<{ id: string; plan: string } | null> {
  const lock = sql`SELECT pg_advisory_xact_lock(hashtextextended(${`api_keys:${row.userId}`}, 0))`;
  const insert = sql`
    INSERT INTO api_keys (key_hash, plan, name, user_id, owner_relation)
    SELECT ${row.keyHash}::text, ${row.plan}::text, ${row.name}::text, ${row.userId}::uuid, ${row.ownerRelation}
    WHERE (
      SELECT count(*) FROM api_keys WHERE user_id = ${row.userId}::uuid AND revoked_at IS NULL
    ) < ${MAX_KEYS_PER_OWNER}
    RETURNING id, plan`;
  let result: unknown;
  if (typeof (db as { batch?: unknown }).batch === "function") {
    const neon = db as NeonHttpDatabase<typeof schema>;
    [, result] = await neon.batch([neon.execute(lock), neon.execute(insert)]);
  } else {
    result = await (db as PostgresJsDatabase<typeof schema>).transaction(async (tx) => {
      await tx.execute(lock);
      return await tx.execute(insert);
    });
  }
  const rows = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as { id: string; plan: string }[];
  return rows[0] ?? null;
}

/**
 * 2026-12-14: 新しい鍵は、同じ口座（user_id）の鍵に付いた owner_relation を受け継ぐ。印の付け忘れで、
 * vet402 自身の鍵が外部として数えられるのを止める（docs/operations/api-key-owner-relation.md）。
 * - 失効した鍵の印も見る。試験鍵に印を付けて失効させた後の次の鍵が、外部に数えられないようにする（執行部 12/14）。
 * - 印（NULL 以外）が 1 種類だけのときその値。印が無い・食い違うときは NULL（未分類。推測しない）。
 * INSERT と同じ 1 文の中で読む（別の SELECT を挟まない）。同時に 2 本作っても、どちらも同じ規則で決まる。
 */
function inheritedOwnerRelationSql(userId: string) {
  return sql`(
    SELECT CASE WHEN count(DISTINCT k.owner_relation) = 1 THEN min(k.owner_relation) END
    FROM api_keys k
    WHERE k.user_id = ${userId}::uuid
      AND k.owner_relation IS NOT NULL
  )`;
}

export async function getApiKeyById(id: string) {
  const db = getDb();
  if (!db) return null;

  const rows = await db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      plan: apiKeys.plan,
      createdAt: apiKeys.createdAt,
      lastUsedAt: apiKeys.lastUsedAt,
      revokedAt: apiKeys.revokedAt,
      userId: apiKeys.userId,
    })
    .from(apiKeys)
    .where(eq(apiKeys.id, id))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  return { ...row, plan: normalizePlan(row.plan) };
}

export async function revokeApiKey(id: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;

  const result = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt)))
    .returning();

  return result.length > 0;
}

/**
 * 2026-12-08 監査 r2 B（鍵を失くしたらサポートへメール、だった）: 鍵の秘密だけを新しくする。古い秘密はこの UPDATE の時点で
 * 照合に通らなくなり（verifyApiKey は key_hash で引く）、新しい秘密を 1 回だけ返す。
 * 鍵の id・user_id・plan は変えない。月の枠（owner_usage・user_id）、前払い（prepaid_*・user_id）、Stripe（accounts）、
 * 鍵ごとの行（api_usage・watchlist・webhooks・customer_lists・decision_usage_daily・x402_payments は api_key_id）が
 * どれも同じ鍵に付いたままなので、課金も設定もずれない。失効済みの鍵は null（作り直さない）。
 */
export async function rotateApiKey(id: string): Promise<{ id: string; key: string; plan: string } | null> {
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");
  if (isProduction() && !process.env.API_KEY_PEPPER) {
    throw new Error("API_KEY_PEPPER is required in production");
  }
  const key = generateApiKey();
  const rows = await db
    .update(apiKeys)
    .set({ keyHash: hashApiKey(key) })
    .where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt)))
    .returning();
  const row = rows[0];
  if (!row) return null;
  return { id: row.id, key, plan: normalizePlan(row.plan) };
}

export async function ensureOwnerUserId(apiKeyId: string): Promise<string> {
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");

  const key = await getApiKeyById(apiKeyId);
  if (!key) throw new Error("api_key_not_found");
  if (key.userId) return key.userId;

  await db.update(apiKeys).set({ userId: apiKeyId }).where(eq(apiKeys.id, apiKeyId));
  return apiKeyId;
}

export async function listApiKeysForOwner(apiKeyId: string) {
  const db = getDb();
  if (!db) return [];

  const userId = await ensureOwnerUserId(apiKeyId);

  const rows = await db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      plan: apiKeys.plan,
      createdAt: apiKeys.createdAt,
      lastUsedAt: apiKeys.lastUsedAt,
      revokedAt: apiKeys.revokedAt,
    })
    .from(apiKeys)
    .where(eq(apiKeys.userId, userId))
    .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id));

  return rows.map((row) => ({ ...row, plan: normalizePlan(row.plan) }));
}

export async function canManageApiKey(actorKeyId: string, targetKeyId: string): Promise<boolean> {
  const actor = await getApiKeyById(actorKeyId);
  const target = await getApiKeyById(targetKeyId);
  if (!actor || !target || target.revokedAt) return false;
  if (!actor.userId || !target.userId) return actorKeyId === targetKeyId;
  return actor.userId === target.userId;
}

export async function countActiveKeysForOwner(userId: string): Promise<number> {
  const db = getDb();
  if (!db) return 0;

  const rows = await db
    .select({ value: count() })
    .from(apiKeys)
    .where(and(eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)));

  return rows[0]?.value ?? 0;
}
