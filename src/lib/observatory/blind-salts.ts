// Published blind salts after blind_until passes (Integrity 1.3 PR3).
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { utcDayStartOf } from "@/lib/db/utc-day";
import { blindCommitment } from "@/lib/observatory/blind";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export type BlindSaltItem = {
  purchase_id: string;
  payer: string;
  tx_hash: string;
  blind_salt: string;
  blind_commitment: string;
};

export type BlindSaltsDay = {
  day: string;
  items: BlindSaltItem[];
};

export function isValidBlindSaltsDay(day: string): boolean {
  return DAY_RE.test(day) && !Number.isNaN(Date.parse(`${day}T00:00:00Z`));
}

type Db = NonNullable<ReturnType<typeof getDb>>;

export async function readBlindSaltsForDay(db: Pick<Db, "execute">, day: string, now: Date = new Date()): Promise<BlindSaltsDay> {
  if (!isValidBlindSaltsDay(day)) throw new Error("invalid_day");
  const raw = await db.execute(sql`
    SELECT pu.id::text AS purchase_id, pu.payer, pu.tx_hash, pu.blind_salt
    FROM x402_l1_purchases pu
    -- blind-allow: reads blind_salt only after blind_until has passed, for public verification
    WHERE pu.attempted_at >= ${utcDayStartOf(day)}
      AND pu.attempted_at < ${utcDayStartOf(day)} + interval '1 day'
      AND pu.blind_salt IS NOT NULL
      AND pu.blind_until IS NOT NULL
      AND pu.blind_until <= ${now.toISOString()}::timestamptz
      AND pu.payer IS NOT NULL
      AND pu.tx_hash IS NOT NULL
      AND trim(pu.tx_hash) <> ''
    ORDER BY pu.id ASC
  `);
  const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as {
    purchase_id: string;
    payer: string;
    tx_hash: string;
    blind_salt: string;
  }[];
  const items: BlindSaltItem[] = rows.map((r) => ({
    purchase_id: r.purchase_id,
    payer: r.payer,
    tx_hash: r.tx_hash,
    blind_salt: r.blind_salt,
    blind_commitment: blindCommitment(r.payer, r.tx_hash, r.blind_salt),
  }));
  return { day, items };
}