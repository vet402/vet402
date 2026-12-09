// 2026-12-09 監査 4〜5 回目: 運営者の台本が、接続先・RPC の URL（鍵入りのことがある）を出さない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("anchor-base の redactUrls は https・wss の URL を伏せる", async () => {
  const { redactUrls } = (await import("../scripts/anchor-base.mjs")) as { redactUrls: (e: unknown) => string };
  const out = redactUrls(new Error("HTTP request failed. URL: https://base-mainnet.g.alchemy.com/v2/SECRETKEY Details: wss://x.example/k/S2"));
  assert.equal(out.includes("SECRETKEY") || out.includes("S2"), false, out);
  assert.match(out, /URL: <url> Details: <url>/);
});

test("priority-retest-refunds は形の崩れた接続の文字列でも、その文字列を出さない", () => {
  const dir = mkdtempSync(join(tmpdir(), "refunds-"));
  const f = join(dir, "db.env");
  writeFileSync(f, "DATABASE_URL=postgres://u:FAKEPW_redact@host:notaport/db\n");
  const r = spawnSync("npx", ["tsx", "scripts/priority-retest-refunds.ts", "--db-url-file", f], { encoding: "utf8", env: { ...process.env, DATABASE_URL: "" } });
  const all = `${r.stdout}${r.stderr}`;
  assert.equal(all.includes("FAKEPW_redact"), false, all);
  assert.notEqual(r.status, 0);
});

test("anchor-base は秘密の混じりうるエラーを出す所で必ず redactUrls を通す（呼び出し側・監査 6 回目 N4）", () => {
  const { readFileSync } = require("node:fs") as typeof import("node:fs");
  const src = readFileSync(join(process.cwd(), "scripts/anchor-base.mjs"), "utf8");
  const raw = src.split("\n").filter((l) => /console\.(error|log)\(.*\$\{e(\.message)?\}|error = e(\.message)?;|console\.error\(e\)/.test(l));
  assert.deepEqual(raw, [], raw.join("\n"));
  assert.ok((src.match(/redactUrls\(e\)/g) ?? []).length >= 4);
});
