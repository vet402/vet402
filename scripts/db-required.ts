// ============================================================
// 公開の前に、要る SQL が当たっているかを読むだけ（SELECT）。
// DATABASE_URL の DB を read only transaction・statement_timeout 5s で見る。
// 終了コード: 全部そろう 0 / 足りない 1 / 読めない 2。
// --enforce が無ければ、足りない・読めないときも表示だけして 0（observe）。
// 接続文字列と鍵は出さない。
// ============================================================
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";

export type Need =
  | { kind: "table"; name: string }
  | { kind: "column"; table: string; column: string }
  | { kind: "index"; name: string; contains?: string }
  | { kind: "primary_key"; table: string; columns: string[] }
  | { kind: "check"; name: string; contains: string };

export type When = "always" | { env: string; value: string };

export type RequiredEntry = {
  file: string;
  needs: Need[];
  when: When;
  reason?: string;
};

export type RequiredManifest = {
  since: string;
  entries: RequiredEntry[];
};

export type Missing = {
  file: string;
  need: Need;
};

const MANIFEST_PATH = join(process.cwd(), "scripts/sql/required.json");

export function loadManifest(path = MANIFEST_PATH): RequiredManifest {
  return JSON.parse(readFileSync(path, "utf8")) as RequiredManifest;
}

function envBoolOn(raw: string | undefined): boolean {
  const v = (raw ?? "").trim().toLowerCase();
  return v === "true" || v === "1" || v === "on" || v === "yes";
}

/** 旗の当たり方は、その旗を読むコードと同じにする。 */
export function whenApplies(when: When, env: NodeJS.ProcessEnv = process.env): boolean {
  if (when === "always") return true;
  const raw = env[when.env];
  if (when.env === "PRICE_REFERENCE_ENABLED") {
    return (raw ?? "").trim().toLowerCase() === "true";
  }
  if (when.value.trim().toLowerCase() === "true") {
    return envBoolOn(raw);
  }
  return (raw ?? "").trim() === when.value;
}

export function redactSecrets(text: string, url: string | undefined): string {
  let out = text;
  if (url) {
    out = out.split(url).join("[redacted]");
    try {
      const parsed = new URL(url);
      if (parsed.password) out = out.split(parsed.password).join("[redacted]");
      if (parsed.username) out = out.split(decodeURIComponent(parsed.username)).join("[redacted]");
    } catch {
      /* URL でなければそのまま */
    }
  }
  return out.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[redacted]");
}

function needLabel(need: Need): string {
  switch (need.kind) {
    case "table":
      return `table ${need.name}`;
    case "column":
      return `column ${need.table}.${need.column}`;
    case "index":
      return need.contains ? `index ${need.name} contains ${need.contains}` : `index ${need.name}`;
    case "primary_key":
      return `primary_key ${need.table}(${need.columns.join(",")})`;
    case "check":
      return `check ${need.name} contains ${need.contains}`;
  }
}

async function needPresent(sql: postgres.TransactionSql, need: Need): Promise<boolean> {
  if (need.kind === "table") {
    const [row] = await sql<{ ok: boolean }[]>`
      SELECT to_regclass(${"public." + need.name}) IS NOT NULL AS ok
    `;
    return row?.ok === true;
  }
  if (need.kind === "column") {
    const [row] = await sql<{ ok: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ${need.table} AND column_name = ${need.column}
      ) AS ok
    `;
    return row?.ok === true;
  }
  if (need.kind === "index") {
    const [row] = await sql<{ def: string | null }[]>`
      SELECT pg_get_indexdef(c.oid) AS def
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'i' AND c.relname = ${need.name}
    `;
    if (!row?.def) return false;
    if (need.contains && !row.def.includes(need.contains)) return false;
    return true;
  }
  if (need.kind === "primary_key") {
    const rows = await sql<{ column: string }[]>`
      SELECT a.attname AS column
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
      WHERE n.nspname = 'public' AND c.relname = ${need.table} AND con.contype = 'p'
      ORDER BY k.ord
    `;
    const got = rows.map((r) => r.column);
    return got.length === need.columns.length && got.every((c, i) => c === need.columns[i]);
  }
  const [row] = await sql<{ def: string | null }[]>`
    SELECT pg_get_constraintdef(con.oid) AS def
    FROM pg_constraint con
    JOIN pg_namespace n ON n.oid = con.connamespace
    WHERE n.nspname = 'public' AND con.conname = ${need.name} AND con.contype = 'c'
  `;
  return Boolean(row?.def && row.def.includes(need.contains));
}

export async function findMissing(
  sql: postgres.Sql,
  manifest: RequiredManifest,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Missing[]> {
  const missing: Missing[] = [];
  await sql.begin("read only", async (tx) => {
    await tx`SELECT set_config('statement_timeout', '5s', true)`;
    for (const entry of manifest.entries) {
      if (!whenApplies(entry.when, env)) continue;
      for (const need of entry.needs) {
        if (!(await needPresent(tx, need))) missing.push({ file: entry.file, need });
      }
    }
  });
  return missing;
}

function printMissing(missing: Missing[]): void {
  console.log(`db-required: missing ${missing.length}`);
  for (const row of missing) {
    console.log(`  apply ${row.file}  (${needLabel(row.need)})`);
  }
}

async function main(): Promise<number> {
  const enforce = process.argv.includes("--enforce");
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("db-required: unreadable — DATABASE_URL is not set");
    return enforce ? 2 : 0;
  }

  let manifest: RequiredManifest;
  try {
    manifest = loadManifest();
  } catch (err) {
    console.error(`db-required: unreadable — ${redactSecrets(err instanceof Error ? err.message : String(err), url)}`);
    return enforce ? 2 : 0;
  }

  const sql = postgres(url, { max: 1, connect_timeout: 5 });
  try {
    const missing = await findMissing(sql, manifest, process.env);
    if (missing.length === 0) {
      console.log("db-required: ok");
      return 0;
    }
    printMissing(missing);
    return enforce ? 1 : 0;
  } catch (err) {
    const message = redactSecrets(err instanceof Error ? err.message : String(err), url);
    console.error(`db-required: unreadable — ${message}`);
    return enforce ? 2 : 0;
  } finally {
    await sql.end({ timeout: 2 });
  }
}

if (process.argv[1] && /db-required\.ts$/.test(process.argv[1])) {
  main().then((code) => {
    process.exit(code);
  });
}
