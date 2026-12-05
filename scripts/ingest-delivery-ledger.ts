#!/usr/bin/env npx tsx
// ============================================================
// vet402-solana の公開データの台帳（data/records/<日付>/obs_*.json）を Observatory L1 へ写す（既定は dry-run）。
// 写すのは、同じ canonical URL と method の出品が目録（他の source）に無い URL の記録だけ。
// 中身と写し方は src/lib/observatory/delivery-ledger-ingest.ts の冒頭。
//
//   npx tsx scripts/ingest-delivery-ledger.ts                          # dry-run（書かない・DB は読むだけ）
//   npx tsx scripts/ingest-delivery-ledger.ts --apply                  # 書く
//   npx tsx scripts/ingest-delivery-ledger.ts --url https://… [--apply] # 1 URL だけ
//   npx tsx scripts/ingest-delivery-ledger.ts --records /path/to/records
//
// DATABASE_URL が無いときの dry-run は、記録の読み取りと URL ごとの件数までを出す（目録との照合は DB が要る）。
// ============================================================
import { homedir } from "node:os";
import { join } from "node:path";
import { getDb } from "@/lib/db/client";
import {
  groupLedgerRecords,
  ingestDeliveryLedger,
  ledgerDataDirOf,
  loadLedgerRecords,
} from "@/lib/observatory/delivery-ledger-ingest";

function argValue(name: string): string | null {
  const i = process.argv.indexOf(name);
  if (i < 0) return null;
  const v = process.argv[i + 1];
  if (!v || v.startsWith("--")) throw new Error(`${name} needs a value`);
  return v;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const recordsDir = argValue("--records") ?? process.argv.find((a, i) => i >= 2 && !a.startsWith("--") && process.argv[i - 1] !== "--url" && process.argv[i - 1] !== "--records") ?? join(homedir(), "vet402-solana", "data", "records");
  const onlyUrl = argValue("--url");
  const verbose = process.argv.includes("--verbose");

  const loaded = loadLedgerRecords(recordsDir);
  const planned = groupLedgerRecords({ records: loaded.records, dataDir: ledgerDataDirOf(recordsDir), onlyUrl });
  const summary = {
    recordsDir,
    onlyUrl,
    recordsRead: loaded.records.length,
    unreadable: loaded.unreadable.length,
    malformed: loaded.malformed.length,
    problems: [...loaded.unreadable, ...loaded.malformed].slice(0, 20),
    filteredOutByUrl: planned.filteredOutByUrl,
    skippedRecords: planned.skipped,
    requestUrlEvidence: planned.requestUrlEvidence,
    urlGroups: planned.groups.length,
  };

  const db = getDb();
  if (!db) {
    if (apply) throw new Error("DATABASE_URL is not configured (--apply needs the database)");
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          db: "not configured: target URLs (not in the catalog) cannot be selected without the database",
          ...summary,
          perUrl: planned.groups.map((g) => ({ method: g.method, url: g.canonicalUrl, records: g.rows.length })),
        },
        null,
        2,
      ),
    );
    return;
  }
  const result = await ingestDeliveryLedger(db, planned.groups, { apply });
  const perUrl = verbose ? result.perUrl : result.perUrl.filter((u) => u.target);
  console.log(
    JSON.stringify(
      {
        dryRun: !apply,
        ...summary,
        targetUrls: result.targetUrls,
        inCatalogUrls: result.inCatalogUrls,
        recordsInTargets: result.recordsInTargets,
        recordsInCatalogUrls: result.recordsInCatalogUrls,
        toInsert: result.toInsert,
        alreadyPresent: result.alreadyPresent,
        inserted: result.inserted,
        perUrl,
        ...(apply ? {} : { hint: "Pass --apply to write" }),
      },
      null,
      2,
    ),
  );
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
