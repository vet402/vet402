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
import { approvalCeloEnabled } from "../src/lib/approve/config";
import { mandateVerifyEnabled } from "../src/lib/mandate/config";
import { priceReferenceEnabled } from "../src/lib/price-reference/config";
import { protectDeclarationV2Enabled } from "../src/lib/protect/config";
import { protectTermsDisplayEnabled, protectTermsFetchEnabled } from "../src/lib/protect-terms/config";
import { invoicePagesEnabled } from "../src/lib/invoices/config";

export type Need =
  | { kind: "table"; name: string }
  | { kind: "column"; table: string; column: string }
  | { kind: "index"; name: string; contains?: string }
  | { kind: "primary_key"; table: string; columns: string[] }
  | { kind: "check"; name: string; contains: string }
  | { kind: "foreign_key"; name: string; table: string; references: string; onDelete?: "cascade" }
  /** public schema の関数。pg_get_functiondef の本文に contains があるか。 */
  | { kind: "function"; name: string; contains: string };

export type Env = Readonly<Record<string, string | undefined>>;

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

/**
 * 旗の当たり方は、アプリがその旗を読む関数をそのまま使う（読み方を二重に書かない）。
 * どれも server-only などを import しないので、写しは要らない。
 */
export const FLAG_READERS: Readonly<Record<string, () => boolean>> = {
  PRICE_REFERENCE_ENABLED: priceReferenceEnabled,
  MANDATE_VERIFY_ENABLED: mandateVerifyEnabled,
  PROTECT_DECLARATION_V2_ENABLED: protectDeclarationV2Enabled,
  PROTECT_TERMS_FETCH_ENABLED: protectTermsFetchEnabled,
  INVOICE_PAGES_ENABLED: invoicePagesEnabled,
  PROTECT_TERMS_ENABLED: protectTermsDisplayEnabled,
  APPROVAL_CELO_ENABLED: approvalCeloEnabled,
};

/** アプリの読み手は process.env を読むので、その旗だけを env の値に一時的に差し替えて呼ぶ。 */
export function flagOn(name: string, env: Env = process.env): boolean {
  const reader = FLAG_READERS[name];
  if (!reader) throw new Error(`db-required: no app reader for flag ${name}`);
  if (env === process.env) return reader();
  const had = Object.prototype.hasOwnProperty.call(process.env, name);
  const prev = process.env[name];
  try {
    if (env[name] === undefined) delete process.env[name];
    else process.env[name] = env[name];
    return reader();
  } finally {
    if (had) process.env[name] = prev;
    else delete process.env[name];
  }
}

export function whenApplies(when: When, env: Env = process.env): boolean {
  if (when === "always") return true;
  if (when.value !== "true") {
    throw new Error(`db-required: when.value must be "true" (${when.env})`);
  }
  return flagOn(when.env, env);
}

function safeDecode(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

export function redactSecrets(text: string, url: string | undefined): string {
  let out = text;
  if (url) {
    out = out.split(url).join("[redacted]");
    try {
      const parsed = new URL(url);
      // 消す語を集め、長い順に消す。短い語（パスワード等）を先に消すと、それを含む長い語（ホスト名等）が崩れた形で残る。
      // ホスト名も消す（getaddrinfo ENOTFOUND <host> などでホスト名だけが残らないように）。
      const words = new Set<string>();
      for (const part of [parsed.password, parsed.username, parsed.hostname]) {
        if (!part) continue;
        words.add(part);
        const decoded = safeDecode(part);
        if (decoded) words.add(decoded);
      }
      for (const word of [...words].sort((a, b) => b.length - a.length)) {
        out = out.split(word).join("[redacted]");
      }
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
    case "foreign_key":
      return need.onDelete
        ? `foreign_key ${need.name} on ${need.table} -> ${need.references} ON DELETE ${need.onDelete}`
        : `foreign_key ${need.name} on ${need.table} -> ${need.references}`;
    case "function":
      return `function ${need.name} contains ${need.contains}`;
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
  if (need.kind === "function") {
    // 同じ名前が別の schema にあっても public だけを見る。public に複数（多重定義）あれば、どれか1つが持てばよい。
    const rows = await sql<{ def: string | null }[]>`
      SELECT pg_get_functiondef(p.oid) AS def
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = ${need.name} AND p.prokind = 'f'
    `;
    return rows.some((r) => Boolean(r.def && r.def.includes(need.contains)));
  }
  if (need.kind === "foreign_key") {
    const [row] = await sql<{ ok: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
          FROM pg_constraint con
          JOIN pg_class c ON c.oid = con.conrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          JOIN pg_class ref ON ref.oid = con.confrelid
          JOIN pg_namespace refn ON refn.oid = ref.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname = ${need.table}
           AND refn.nspname = 'public'
           AND ref.relname = ${need.references}
           AND con.contype = 'f'
           AND con.conname = ${need.name}
           ${need.onDelete === "cascade" ? sql`AND con.confdeltype = 'c'` : sql``}
      ) AS ok
    `;
    return row?.ok === true;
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
  env: Env = process.env,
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

/** needs が空で、旗で外れていない SQL。関門は当たったかを確かめていない。 */
export function unverifiedFiles(manifest: RequiredManifest, env: Env = process.env): string[] {
  return manifest.entries
    .filter((entry) => entry.needs.length === 0 && whenApplies(entry.when, env))
    .map((entry) => entry.file);
}

function printUnverified(files: string[]): void {
  if (files.length === 0) return;
  console.log(`db-required: 確かめていない SQL ${files.length} 本: ${files.join(", ")}`);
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
    printUnverified(unverifiedFiles(manifest, process.env));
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
