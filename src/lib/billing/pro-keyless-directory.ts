// ============================================================
// KeylessDirectory、KeylessEnsureRefusedError、keylessAccountEmail、recoveryMessageHash、createPgKeylessDirectory を export する。
// 入口: KeylessDirectory、KeylessEnsureRefusedError、keylessAccountEmail、recoveryMessageHash、createPgKeylessDirectory。
// ============================================================
import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { isProduction } from "@/lib/config/env";
import { generateApiKey, hashApiKey } from "@/lib/db/api-keys";
import { rowsOf } from "@/lib/settlements/upsert";

/**
 * 払った財布と、その口座の鍵。
 * 鍵の平文はここに置かない。api_keys.key_hash だけを書く。
 * 平文は issueFirstKey / replaceKey の戻り値のその 1 回だけ。
 */
export type KeylessDirectory = {
  /** 財布に口座が無ければ作る。鍵は作らない。 */
  ensure(payer: string): Promise<{ accountId: string }>;
  accountIdForPayer(payer: string): Promise<string | null>;
  /** pro_until が入っている口座だけが、鍵の取り戻しを受けられる。失敗した払いでは false。 */
  hasPaid(accountId: string): Promise<boolean>;
  /** 口座に鍵の行が 1 つも無いときだけ作る。既にあれば null（平文は捨てる）。 */
  issueFirstKey(accountId: string): Promise<{ id: string; key: string } | null>;
  /**
   * 取り戻し用。生きている鍵の hash を入れ替え、それ以外の生きている鍵は失効させる。
   * 生きている鍵が無ければ（まだ 1 本も出していない・全部失効した）新しく作る。払った人が鍵を持てないまま終わらない。
   */
  replaceKey(accountId: string): Promise<{ id: string; key: string } | null>;
  /** 同じ本文の署名は 1 回だけ。入れられたら true。 */
  claimRecovery(input: { messageHash: string; payer: string; purpose: string; issuedAt: string }): Promise<boolean>;
};

type Exec = { execute: (query: SQL) => Promise<unknown> };

export function keylessAccountEmail(payer: string): string {
  return `keyless+${payer.toLowerCase()}@wallet.vet402.invalid`;
}

export function recoveryMessageHash(message: string): string {
  return createHash("sha256").update(message, "utf8").digest("hex");
}

/** ensure が、その財布に結べない既存口座（鍵あり）を見つけた。支払いは確定してはならない。 */
export class KeylessEnsureRefusedError extends Error {
  constructor() {
    super("keyless_ensure_refused");
    this.name = "KeylessEnsureRefusedError";
  }
}

function requirePepper(): void {
  if (isProduction() && !process.env.API_KEY_PEPPER) {
    throw new Error("API_KEY_PEPPER is required in production");
  }
}

export function createPgKeylessDirectory(db: Exec): KeylessDirectory {
  return {
    async ensure(payer) {
      const existing = await this.accountIdForPayer(payer);
      if (existing) return { accountId: existing };
      const email = keylessAccountEmail(payer);
      const orphan = rowsOf<{ id: string }>(
        await db.execute(sql`SELECT id::text AS id FROM accounts WHERE email = ${email} LIMIT 1`),
      )[0];
      if (orphan?.id) {
        const keyCount = rowsOf<{ n: number }>(
          await db.execute(sql`
            SELECT count(*)::int AS n FROM api_keys WHERE user_id = ${orphan.id}::uuid
          `),
        )[0];
        if ((keyCount?.n ?? 0) > 0) {
          const rebound = await this.accountIdForPayer(payer);
          if (rebound) return { accountId: rebound };
          throw new KeylessEnsureRefusedError();
        }
        await db.execute(sql`
          INSERT INTO pro_keyless_wallets (payer, account_id)
          VALUES (${payer}, ${orphan.id}::uuid)
          ON CONFLICT DO NOTHING
        `);
        const bound = await this.accountIdForPayer(payer);
        if (!bound) throw new Error("keyless_wallet_missing");
        return { accountId: bound };
      }
      await db.execute(sql`
        INSERT INTO accounts (email, plan)
        VALUES (${email}, 'free')
        ON CONFLICT (email) DO NOTHING
      `);
      const acc = rowsOf<{ id: string }>(
        await db.execute(sql`SELECT id::text AS id FROM accounts WHERE email = ${email} LIMIT 1`),
      )[0];
      if (!acc?.id) throw new Error("keyless_account_missing");
      // 初回の同時 2 本は、payer より先に account_id の一意（pro_keyless_wallets_account_id_unique）でぶつかることがある。
      await db.execute(sql`
        INSERT INTO pro_keyless_wallets (payer, account_id)
        VALUES (${payer}, ${acc.id}::uuid)
        ON CONFLICT DO NOTHING
      `);
      const bound = await this.accountIdForPayer(payer);
      if (!bound) throw new Error("keyless_wallet_missing");
      return { accountId: bound };
    },

    async accountIdForPayer(payer) {
      const row = rowsOf<{ account_id: string }>(
        await db.execute(sql`
          SELECT account_id::text AS account_id FROM pro_keyless_wallets WHERE payer = ${payer} LIMIT 1
        `),
      )[0];
      return row?.account_id ?? null;
    },

    async hasPaid(accountId) {
      const row = rowsOf<{ paid: boolean }>(
        await db.execute(sql`
          SELECT pro_until IS NOT NULL AS paid FROM accounts WHERE id = ${accountId}::uuid LIMIT 1
        `),
      )[0];
      return row?.paid === true;
    },

    async issueFirstKey(accountId) {
      requirePepper();
      const key = generateApiKey();
      const keyHash = hashApiKey(key);
      const row = rowsOf<{ new_id: string | null }>(
        await db.execute(sql`
          WITH lock AS (
            SELECT id FROM accounts WHERE id = ${accountId}::uuid FOR UPDATE
          ),
          existing AS (
            SELECT id FROM api_keys WHERE user_id = (SELECT id FROM lock) LIMIT 1
          ),
          ins AS (
            INSERT INTO api_keys (user_id, name, key_hash, plan)
            SELECT ${accountId}::uuid, 'pro-keyless', ${keyHash}, 'pro'
            WHERE EXISTS (SELECT 1 FROM lock) AND NOT EXISTS (SELECT 1 FROM existing)
            RETURNING id
          )
          SELECT (SELECT id::text FROM ins) AS new_id
        `),
      )[0];
      if (!row?.new_id) return null;
      return { id: row.new_id, key };
    },

    async replaceKey(accountId) {
      requirePepper();
      const key = generateApiKey();
      const keyHash = hashApiKey(key);
      const row = rowsOf<{ id: string | null }>(
        await db.execute(sql`
          WITH lock AS (
            SELECT id FROM accounts WHERE id = ${accountId}::uuid FOR UPDATE
          ),
          target AS (
            SELECT id FROM api_keys
            WHERE user_id = (SELECT id FROM lock) AND revoked_at IS NULL
            ORDER BY created_at ASC
            LIMIT 1
          ),
          rot AS (
            UPDATE api_keys SET key_hash = ${keyHash}
            WHERE id = (SELECT id FROM target)
            RETURNING id
          ),
          rev AS (
            UPDATE api_keys SET revoked_at = now()
            WHERE user_id = ${accountId}::uuid
              AND revoked_at IS NULL
              AND id IS DISTINCT FROM (SELECT id FROM target)
            RETURNING id
          ),
          ins AS (
            INSERT INTO api_keys (user_id, name, key_hash, plan)
            SELECT id, 'pro-keyless', ${keyHash}, 'pro' FROM lock
            WHERE NOT EXISTS (SELECT 1 FROM target)
            RETURNING id
          ),
          sess AS (
            DELETE FROM dashboard_sessions
            WHERE api_key_id IN (SELECT id FROM api_keys WHERE user_id = ${accountId}::uuid)
            RETURNING 1
          )
          SELECT COALESCE((SELECT id::text FROM rot), (SELECT id::text FROM ins)) AS id
        `),
      )[0];
      if (!row?.id) return null;
      return { id: row.id, key };
    },

    async claimRecovery(input) {
      const inserted = rowsOf<{ message_hash: string }>(
        await db.execute(sql`
          INSERT INTO pro_keyless_recovery_uses (message_hash, payer, purpose, issued_at)
          VALUES (${input.messageHash}, ${input.payer}, ${input.purpose}, ${input.issuedAt}::timestamptz)
          ON CONFLICT DO NOTHING
          RETURNING message_hash
        `),
      );
      return inserted.length === 1;
    },
  };
}
