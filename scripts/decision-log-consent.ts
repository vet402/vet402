/**
 * Register or revoke decision log consent for one API key.
 * Default is dry-run. Pass --apply to write.
 *
 *   npx tsx scripts/decision-log-consent.ts --add --key-id <uuid> --evidence-url <https://...> [--apply]
 *   npx tsx scripts/decision-log-consent.ts --revoke --key-id <uuid> [--apply]
 */
import { sql } from "drizzle-orm";
import { getDb } from "../src/lib/db/client";
import { DECISION_LOG_CHAIN } from "../src/lib/api/decision-log";
import { UUID_RE } from "../src/lib/validation/uuid";

function usage(): never {
  console.error("Usage:");
  console.error("  --add --key-id <uuid> --evidence-url <url> [--apply]");
  console.error("  --revoke --key-id <uuid> [--apply]");
  process.exit(1);
}

async function main() {
  const args = process.argv.slice(2);
  let mode: "add" | "revoke" | null = null;
  let keyId: string | null = null;
  let evidenceUrl: string | null = null;
  let apply = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--add") mode = "add";
    else if (a === "--revoke") mode = "revoke";
    else if (a === "--apply") apply = true;
    else if (a === "--key-id" && args[i + 1]) keyId = args[++i];
    else if (a === "--evidence-url" && args[i + 1]) evidenceUrl = args[++i];
  }
  if (!mode || !keyId || !UUID_RE.test(keyId)) usage();
  if (mode === "add" && (!evidenceUrl || evidenceUrl.trim() === "")) usage();

  const db = getDb();
  if (!db) {
    console.error("DATABASE_URL is not configured");
    process.exit(1);
  }

  if (mode === "add") {
    const url = evidenceUrl!.trim();
    if (!apply) {
      console.log(`dry-run: would INSERT consent for key ${keyId} chain ${DECISION_LOG_CHAIN} evidence ${url}`);
      return;
    }
    await db.execute(sql`
      INSERT INTO decision_log_consents (api_key_id, chain, consented_at, evidence_url)
      VALUES (${keyId}::uuid, ${DECISION_LOG_CHAIN}, now(), ${url})
      ON CONFLICT (api_key_id) DO UPDATE SET
        chain = EXCLUDED.chain,
        consented_at = EXCLUDED.consented_at,
        evidence_url = EXCLUDED.evidence_url
    `);
    console.log(`consent registered for key ${keyId}`);
    return;
  }

  if (!apply) {
    console.log(`dry-run: would DELETE consent (entries cascade) for key ${keyId}`);
    return;
  }
  await db.execute(sql`DELETE FROM decision_log_consents WHERE api_key_id = ${keyId}::uuid`);
  console.log(`consent and entries deleted for key ${keyId}`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });