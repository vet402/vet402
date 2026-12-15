// ============================================================
// scripts/create-api-key.ts の引数の検査（DB 無しで回る・2026-12-16 監査）。
//   - --owner-relation は必須。無い・値が無い・許されない値は止まる
//   - --owner-relation を 2 回渡したら、値が同じでも違っても止まる（黙って最後の値を使わない）
// どれも引数を読む段で止まり、DB には触れない。DATABASE_URL は外して流す（本番へ向かない）。
// 鍵を実際に作る側は tests/key-owner-relation-inherit.pg.test.ts。
// ============================================================
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

function run(args: string[]) {
  const env = { ...process.env };
  delete env.DATABASE_URL;
  delete env.TEST_DATABASE_URL;
  return spawnSync(process.execPath, ["--import", "tsx", "scripts/create-api-key.ts", ...args], {
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
}

test("--owner-relation を 2 回渡すと、鍵を作らずに exit 1", async (t) => {
  for (const args of [
    ["--owner-relation", "self", "--owner-relation", "external"],
    ["--owner-relation", "self", "--owner-relation", "self"],
    ["--owner-relation", "related", "--plan", "free", "--owner-relation", "self"],
  ]) {
    await t.test(JSON.stringify(args), () => {
      const r = run(args);
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stderr, /--owner-relation was given more than once\. No key was created\./);
      assert.match(r.stderr, /Usage: npm run api-key:create/);
      assert.doesNotMatch(r.stdout, /API key created/);
    });
  }
});

test("--owner-relation が無い・値が無い・許されない値なら exit 1", async (t) => {
  for (const [args, message] of [
    [[], /--owner-relation is required/],
    [["--plan", "free"], /--owner-relation is required/],
    [["--owner-relation"], /Invalid or missing --owner-relation value/],
    [["--owner-relation", "internal"], /Invalid or missing --owner-relation value/],
  ] as const) {
    await t.test(JSON.stringify(args), () => {
      const r = run([...args]);
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stderr, message);
      assert.doesNotMatch(r.stdout, /API key created/);
    });
  }
});
