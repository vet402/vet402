// required.json の抜けを防ぐ。scripts/sql/ に 2026-12-12 以降の日付つき SQL を足して
// 行を書かないと落ちる。needs の各項目がその SQL の本文に無いと落ちる。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const SQL_DIR = join(process.cwd(), "scripts/sql");
const MANIFEST = join(SQL_DIR, "required.json");
const SINCE = "2026-12-12";
const DATED = /^(\d{4}-\d{2}-\d{2})-.+\.sql$/;

type Need = {
  kind: "table" | "column" | "index" | "primary_key" | "check" | "function";
  name?: string;
  table?: string;
  column?: string;
  columns?: string[];
  contains?: string;
};

type When = "always" | { env: string; value: string };

type Entry = {
  file: string;
  needs: Need[];
  when: When;
  reason?: string;
};

function datedSqlSince(since: string): string[] {
  return readdirSync(SQL_DIR)
    .filter((name) => {
      const m = DATED.exec(name);
      return m !== null && m[1] >= since;
    })
    .sort()
    .map((name) => `scripts/sql/${name}`);
}

function tokensOf(need: Need): string[] {
  const out: string[] = [];
  if (need.name) out.push(need.name);
  if (need.table) out.push(need.table);
  if (need.column) out.push(need.column);
  if (need.contains) out.push(need.contains);
  if (need.columns) out.push(...need.columns);
  return out;
}

test("required.json がある", () => {
  assert.equal(existsSync(MANIFEST), true, "scripts/sql/required.json");
});

test("2026-12-12 以降の日付つき SQL は required.json に1行ずつある", () => {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { entries: Entry[] };
  const listed = manifest.entries.map((e) => e.file).sort();
  assert.deepEqual(listed, datedSqlSince(SINCE));
});

test("needs の各項目はその SQL の本文に実在する", () => {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { entries: Entry[] };
  for (const entry of manifest.entries) {
    const body = readFileSync(join(process.cwd(), entry.file), "utf8");
    if (entry.needs.length === 0) {
      assert.equal(typeof entry.reason, "string");
      assert.ok((entry.reason ?? "").length > 0, `${entry.file} needs が空なら reason が要る`);
      continue;
    }
    for (const need of entry.needs) {
      const tokens = tokensOf(need);
      assert.ok(tokens.length > 0, `${entry.file} の need に照合語が無い`);
      for (const token of tokens) {
        assert.equal(body.includes(token), true, `${entry.file} に ${token} が無い`);
      }
    }
  }
});

test("when は always か旗の環境変数名と有効な値", () => {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { entries: Entry[] };
  for (const entry of manifest.entries) {
    if (entry.when === "always") continue;
    assert.equal(typeof entry.when, "object", entry.file);
    assert.equal(typeof entry.when.env, "string", entry.file);
    assert.ok(entry.when.env.length > 0, entry.file);
    assert.equal(typeof entry.when.value, "string", entry.file);
    assert.ok(entry.when.value.length > 0, entry.file);
  }
});

test("function の contains は、その SQL より前に同じ関数を作った SQL に無い（前の版では足りないと出る）", () => {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { entries: Entry[] };
  const all = readdirSync(SQL_DIR).filter((n) => DATED.test(n)).sort();
  let seen = 0;
  for (const entry of manifest.entries) {
    for (const need of entry.needs) {
      if (need.kind !== "function") continue;
      seen += 1;
      assert.ok(need.name && need.contains, `${entry.file} の function に name と contains が要る`);
      const self = entry.file.replace("scripts/sql/", "");
      const createRe = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${need.name}\\s*\\(`, "i");
      const earlier = all.filter((n) => n < self).filter((n) => createRe.test(readFileSync(join(SQL_DIR, n), "utf8")));
      assert.ok(earlier.length > 0, `${entry.file}: 前の版の ${need.name} が見つからない`);
      for (const n of earlier) {
        assert.equal(readFileSync(join(SQL_DIR, n), "utf8").includes(need.contains!), false, `${n} にも ${need.contains} がある`);
      }
    }
  }
  assert.ok(seen > 0, "function の need が1つも無い");
});
