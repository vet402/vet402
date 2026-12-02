#!/usr/bin/env npx tsx
// ============================================================
// Keeta レーン（vet402-solana remeasure）の公開購入記録を Observatory L1 へ写す（既定 dry-run）。
//
//   VET402_KEETA_REMEASURE_DIR=/path/to/results/remeasure \
//     npx tsx scripts/ingest-keeta-lane.ts
//
//   VET402_KEETA_REMEASURE_DIR=... npx tsx scripts/ingest-keeta-lane.ts --execute
// ============================================================
import { getDb } from "@/lib/db/client";
import {
  ingestKeetaLaneRemeasure,
  keetaLanePublicCounts,
  loadKeetaRemeasureDir,
} from "@/lib/observatory/keeta-lane-ingest";

async function main() {
  const execute = process.argv.includes("--execute");
  const dir = process.env.VET402_KEETA_REMEASURE_DIR;
  if (!dir) {
    throw new Error("VET402_KEETA_REMEASURE_DIR is required");
  }
  const rows = loadKeetaRemeasureDir(dir);
  const counts = keetaLanePublicCounts(rows);
  if (!execute) {
    console.log(
      JSON.stringify({
        dryRun: true,
        dir,
        counts,
        hint: "Pass --execute to write",
      }),
    );
    return;
  }
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");
  const result = await ingestKeetaLaneRemeasure(db, rows);
  console.log(JSON.stringify({ ok: true, counts, ...result }));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});