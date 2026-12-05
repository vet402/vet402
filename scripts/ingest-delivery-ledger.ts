#!/usr/bin/env npx tsx
// ============================================================
// vet402-solana の公開データの台帳（data/records/<日付>/obs_*.json）を Observatory L1 へ写す（既定は dry-run）。
// 写すのは、同じ canonical URL と method の出品が目録（他の source）に無い URL の記録だけ。
// 中身と写し方は src/lib/observatory/delivery-ledger-ingest.ts の冒頭。
//
// 本番への適用は psql だけで済む形（この環境では本番の DATABASE_URL を node / tsx に渡せない）:
//
//   # 1. 目録の鍵を read-only の SELECT で取る（PROD_DB はシェル変数）
//   psql "$PROD_DB" -At -F$'\t' -c "SELECT coalesce(canonical_url, resource_url) AS url, coalesce(method, 'GET') AS method, coalesce(resource_id, '') AS rid FROM x402_endpoints WHERE source <> 'vet402_delivery_ledger'" > keys.tsv
//   # 2. 書き込む SQL を作る（DB に繋がない）。--url で 1 URL に絞れる
//   env -u DATABASE_URL npx tsx scripts/ingest-delivery-ledger.ts --catalog-keys keys.tsv --emit-sql ledger.sql
//   # 3. 中身を確かめて流す（BEGIN; … COMMIT; で包んである・何度流しても同じ）
//   psql "$PROD_DB" -v ON_ERROR_STOP=1 -f ledger.sql
//
// ドライバ経由（試験 DB・DATABASE_URL を渡せる環境）:
//   npx tsx scripts/ingest-delivery-ledger.ts                          # dry-run（書かない・DB は読むだけ）
//   npx tsx scripts/ingest-delivery-ledger.ts --apply                  # 書く
//   npx tsx scripts/ingest-delivery-ledger.ts --url https://… [--apply] # 1 URL だけ
//   npx tsx scripts/ingest-delivery-ledger.ts --records /path/to/records
//
// --catalog-keys を渡すと、目録との照合は DB ではなくそのファイルで行う（DB 無しの dry-run でも対象 URL が出る）。
// 上の SELECT は src/lib/observatory/delivery-ledger-ingest.ts の CATALOG_KEYS_SQL と同じ文（試験が一致を確かめる）。
// ============================================================
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getDb } from "@/lib/db/client";
import {
  emitDeliveryLedgerSql,
  groupLedgerRecords,
  ingestDeliveryLedger,
  ledgerDataDirOf,
  loadLedgerRecords,
  parseCatalogKeys,
  catalogKeysContain,
} from "@/lib/observatory/delivery-ledger-ingest";

const VALUE_FLAGS = new Set(["--url", "--records", "--catalog-keys", "--emit-sql"]);

function argValue(name: string): string | null {
  const i = process.argv.indexOf(name);
  if (i < 0) return null;
  const v = process.argv[i + 1];
  if (!v || v.startsWith("--")) throw new Error(`${name} needs a value`);
  return v;
}

function positional(): string | null {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (VALUE_FLAGS.has(a)) {
      i++;
      continue;
    }
    if (!a.startsWith("--")) return a;
  }
  return null;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const recordsDir = argValue("--records") ?? positional() ?? join(homedir(), "vet402-solana", "data", "records");
  const onlyUrl = argValue("--url");
  const keysPath = argValue("--catalog-keys");
  const emitPath = argValue("--emit-sql");
  const verbose = process.argv.includes("--verbose");
  if (emitPath && apply) throw new Error("--emit-sql writes a file and does not connect; do not combine it with --apply");
  if (emitPath && !keysPath) throw new Error("--emit-sql needs --catalog-keys (target URLs are chosen against the catalog keys)");

  const loaded = loadLedgerRecords(recordsDir);
  const planned = groupLedgerRecords({ records: loaded.records, dataDir: ledgerDataDirOf(recordsDir), onlyUrl });
  const keys = keysPath ? parseCatalogKeys(readFileSync(keysPath, "utf8")) : null;
  if (keys && keys.lines === 0) throw new Error(`${keysPath}: no catalog keys read (an empty file would make every URL a target)`);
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
    ...(keys ? { catalogKeys: { path: keysPath, lines: keys.lines, badLines: keys.badLines } } : {}),
  };

  if (emitPath && keys) {
    const emitted = emitDeliveryLedgerSql(planned.groups, keys, { note: onlyUrl ? `--url ${onlyUrl}` : undefined });
    writeFileSync(emitPath, emitted.sql);
    console.log(
      JSON.stringify(
        {
          emitSql: emitPath,
          ...summary,
          targetUrls: emitted.targetUrls,
          inCatalogUrls: emitted.inCatalogUrls,
          purchaseInserts: emitted.purchaseInserts,
          note: "rows whose (network, lower(tx_hash)) already exist are skipped by the SQL itself",
          perUrl: verbose ? emitted.perUrl : emitted.perUrl.filter((u) => u.target),
        },
        null,
        2,
      ),
    );
    return;
  }

  const db = getDb();
  if (!db) {
    if (apply) throw new Error("DATABASE_URL is not configured (--apply needs the database; use --emit-sql for psql)");
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          db: keys ? "not configured: targets from --catalog-keys; rows already in the ledger are not counted" : "not configured: pass --catalog-keys to select target URLs without the database",
          ...summary,
          perUrl: planned.groups
            .map((g) => ({ method: g.method, url: g.canonicalUrl, records: g.rows.length, target: keys ? !catalogKeysContain(keys, g) : null }))
            .filter((u) => verbose || u.target !== false),
        },
        null,
        2,
      ),
    );
    return;
  }
  const result = await ingestDeliveryLedger(db, planned.groups, { apply, catalogKeys: keys });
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
