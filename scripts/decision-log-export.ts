/**
 * Read decision_log_entries for one UTC day and key hash. Prints JSON Lines, per-row fingerprints, and the day fingerprint.
 *
 *   npx tsx scripts/decision-log-export.ts --day YYYY-MM-DD --key-hash <sha256 hex>
 */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "../src/lib/db/client";

function usage(): never {
  console.error("Usage: npx tsx scripts/decision-log-export.ts --day YYYY-MM-DD --key-hash <hex>");
  process.exit(1);
}

function rowFingerprint(line: string): string {
  return createHash("sha256").update(line, "utf8").digest("hex");
}

async function main() {
  const args = process.argv.slice(2);
  let day: string | null = null;
  let keyHash: string | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--day" && args[i + 1]) day = args[++i];
    else if (args[i] === "--key-hash" && args[i + 1]) keyHash = args[++i];
  }
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !keyHash || !/^[a-f0-9]{64}$/i.test(keyHash)) usage();

  const db = getDb();
  if (!db) {
    console.error("DATABASE_URL is not configured");
    process.exit(1);
  }

  const start = `${day}T00:00:00.000Z`;
  const endDay = new Date(`${day}T00:00:00.000Z`);
  endDay.setUTCDate(endDay.getUTCDate() + 1);
  const end = endDay.toISOString();

  type Row = {
    id: string;
    decided_at: string;
    api_key_id: string;
    key_hash: string;
    chain: string;
    seller_url: string;
    pay_to: string | null;
    verdict: string;
    entry: string;
    tx_hash: string | null;
  };

  const raw = await db.execute(sql`
    SELECT id::text AS id,
           to_char(decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS decided_at,
           api_key_id::text AS api_key_id,
           key_hash, chain, seller_url, pay_to, verdict, entry, tx_hash
      FROM decision_log_entries
     WHERE key_hash = ${keyHash}
       AND decided_at >= ${start}::timestamptz
       AND decided_at < ${end}::timestamptz
     ORDER BY id
  `);
  const rows = (Array.isArray(raw) ? raw : ((raw as unknown as { rows?: Row[] }).rows ?? [])) as Row[];

  const fingerprints: string[] = [];
  for (const row of rows) {
    const { id, decided_at, api_key_id, key_hash, chain, seller_url, pay_to, verdict, entry, tx_hash } = row;
    const line = JSON.stringify({
      id,
      decided_at,
      api_key_id,
      key_hash,
      chain,
      seller_url,
      pay_to,
      verdict,
      entry,
      tx_hash,
    });
    console.log(line);
    fingerprints.push(rowFingerprint(line));
  }

  for (const fp of fingerprints) {
    console.error(`row-fingerprint ${fp}`);
  }

  const dayFingerprint = createHash("sha256")
    .update(fingerprints.join(""), "utf8")
    .digest("hex");
  console.error(`day-fingerprint ${dayFingerprint}`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });