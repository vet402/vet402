// scripts/db-required.ts の観測と enforce。接続文字列は出さない。
// DB が要る判定は tests/db-required.pg.test.ts。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TSX = join(process.cwd(), "node_modules/.bin/tsx");
const SCRIPT = join(process.cwd(), "scripts/db-required.ts");
const BUILD = join(process.cwd(), "scripts/db-required-build.mjs");

function runRequired(args: string[], env: Record<string, string | undefined>) {
  return spawnSync(TSX, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { NODE_ENV: "test", ...env, PATH: process.env.PATH },
  });
}

test("DATABASE_URL が無いとき --enforce 無しは表示して 0", () => {
  const r = runRequired([], { PATH: process.env.PATH ?? "" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(`${r.stdout}${r.stderr}`, /unreadable|読めない|DATABASE_URL/i);
});

test("DATABASE_URL が無いとき --enforce は 2", () => {
  const r = runRequired(["--enforce"], { PATH: process.env.PATH ?? "" });
  assert.equal(r.status, 2, r.stderr + r.stdout);
});

test("出力に接続文字列を出さない", () => {
  const secret = "postgres://gateuser:gate-secret-do-not-print@127.0.0.1:1/gate_db";
  const r = runRequired(["--enforce"], {
    PATH: process.env.PATH ?? "",
    DATABASE_URL: secret,
  });
  const text = `${r.stdout}${r.stderr}`;
  assert.equal(text.includes("gate-secret-do-not-print"), false, text);
  assert.equal(text.includes(secret), false, text);
  assert.equal(r.status, 2, text);
});

test("Vercel の buildCommand は next build の前に関門を挟む", () => {
  const vercel = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")) as {
    buildCommand?: string;
  };
  assert.equal(vercel.buildCommand, "node scripts/db-required-build.mjs");
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
    scripts: { build: string };
  };
  assert.equal(pkg.scripts.build, "next build");
});

test("VERCEL_ENV=production 以外では関門を走らせない判定", async () => {
  const { shouldRunDbRequiredGate } = await import("../scripts/db-required-build.mjs");
  assert.equal(shouldRunDbRequiredGate({}), false);
  assert.equal(shouldRunDbRequiredGate({ VERCEL_ENV: "preview" }), false);
  assert.equal(shouldRunDbRequiredGate({ VERCEL_ENV: "development" }), false);
  assert.equal(shouldRunDbRequiredGate({ VERCEL_ENV: "production" }), true);
});

test("DB_REQUIRED_GATE=enforce のときだけ --enforce", async () => {
  const { dbRequiredGateArgs } = await import("../scripts/db-required-build.mjs");
  assert.deepEqual(dbRequiredGateArgs({}), []);
  assert.deepEqual(dbRequiredGateArgs({ DB_REQUIRED_GATE: "observe" }), []);
  assert.deepEqual(dbRequiredGateArgs({ DB_REQUIRED_GATE: "enforce" }), ["--enforce"]);
});

test("build 入口のファイルがある", () => {
  readFileSync(BUILD, "utf8");
});

// ---- SG1b（2026-12-22）----
function tempScript(body: string): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "db-required-gate-"));
  const path = join(dir, "gate.mjs");
  writeFileSync(path, body);
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("関門の子プロセスの上限は全体で 60 秒", async () => {
  const { GATE_TIMEOUT_MS } = await import("../scripts/db-required-build.mjs");
  assert.equal(GATE_TIMEOUT_MS, 60_000);
});

test("observe: 関門を起動できなくても1行出して next build に進む・enforce は 2 で止める", async () => {
  const { runDbRequiredGate } = await import("../scripts/db-required-build.mjs");
  const command = join(tmpdir(), "db-required-no-such-node-binary");
  const observe = runDbRequiredGate({ env: { PATH: process.env.PATH }, command });
  assert.equal(observe.proceed, true);
  assert.match(observe.line ?? "", /could not start .*observe/);
  const enforce = runDbRequiredGate({ env: { PATH: process.env.PATH, DB_REQUIRED_GATE: "enforce" }, command });
  assert.equal(enforce.proceed, false);
  assert.equal(enforce.exitCode, 2);
  assert.match(enforce.line ?? "", /could not start .*enforce/);
});

test("observe: 関門が時間切れでも進む・enforce は 2 で止める", async () => {
  const { runDbRequiredGate } = await import("../scripts/db-required-build.mjs");
  const s = tempScript("setTimeout(() => process.exit(0), 20000);\n");
  try {
    const t0 = Date.now();
    const observe = runDbRequiredGate({ env: { PATH: process.env.PATH }, script: s.path, timeoutMs: 300 });
    assert.ok(Date.now() - t0 < 10_000, "時間切れで打ち切っていない");
    assert.equal(observe.proceed, true);
    assert.match(observe.line ?? "", /timed out after 300ms .*observe/);
    const enforce = runDbRequiredGate({
      env: { PATH: process.env.PATH, DB_REQUIRED_GATE: "enforce" },
      script: s.path,
      timeoutMs: 300,
    });
    assert.equal(enforce.proceed, false);
    assert.equal(enforce.exitCode, 2);
  } finally {
    s.cleanup();
  }
});

test("関門が 1 で終わると enforce は 1 で止め、observe は進む", async () => {
  const { runDbRequiredGate } = await import("../scripts/db-required-build.mjs");
  const s = tempScript("process.exit(1);\n");
  try {
    const observe = runDbRequiredGate({ env: { PATH: process.env.PATH }, script: s.path });
    assert.deepEqual(observe, { proceed: true, exitCode: 0, line: null });
    const enforce = runDbRequiredGate({
      env: { PATH: process.env.PATH, DB_REQUIRED_GATE: "enforce" },
      script: s.path,
    });
    assert.deepEqual(enforce, { proceed: false, exitCode: 1, line: null });
  } finally {
    s.cleanup();
  }
});

test("復号したパスワード・ユーザー名だけがエラー文にあっても消す", async () => {
  const { redactSecrets } = await import("../scripts/db-required");
  const url = "postgres://app%40x:s3cret%2Ftoken@127.0.0.1:1/db";
  const out = redactSecrets('password authentication failed for user "app@x" with s3cret/token', url);
  assert.equal(out.includes("s3cret/token"), false, out);
  assert.equal(out.includes("app@x"), false, out);
  const encoded = redactSecrets("raw s3cret%2Ftoken", url);
  assert.equal(encoded.includes("s3cret%2Ftoken"), false, encoded);
});

test("旗はアプリの読み手そのものを使い、読み方が一致する", async () => {
  const { FLAG_READERS, whenApplies, loadManifest } = await import("../scripts/db-required");
  const { priceReferenceEnabled } = await import("../src/lib/price-reference/config");
  const { mandateVerifyEnabled } = await import("../src/lib/mandate/config");
  const { protectDeclarationV2Enabled } = await import("../src/lib/protect/config");
  const { approvalCeloEnabled } = await import("../src/lib/approve/config");
  assert.equal(FLAG_READERS.PRICE_REFERENCE_ENABLED, priceReferenceEnabled);
  assert.equal(FLAG_READERS.MANDATE_VERIFY_ENABLED, mandateVerifyEnabled);
  assert.equal(FLAG_READERS.PROTECT_DECLARATION_V2_ENABLED, protectDeclarationV2Enabled);
  const { protectTermsFetchEnabled } = await import("../src/lib/protect-terms/config");
  assert.equal(FLAG_READERS.PROTECT_TERMS_FETCH_ENABLED, protectTermsFetchEnabled);
  const { invoicePagesEnabled } = await import("../src/lib/invoices/config");
  assert.equal(FLAG_READERS.INVOICE_PAGES_ENABLED, invoicePagesEnabled);
  assert.equal(FLAG_READERS.APPROVAL_CELO_ENABLED, approvalCeloEnabled);

  for (const entry of loadManifest().entries) {
    if (entry.when === "always") continue;
    assert.ok(FLAG_READERS[entry.when.env], `${entry.file}: ${entry.when.env} を読む関数が無い`);
    assert.equal(entry.when.value, "true", entry.file);
  }

  const values = [undefined, "", "true", " TRUE ", "1", "on", "yes", "false", "0", "off", "garbage"];
  for (const [name, reader] of Object.entries(FLAG_READERS)) {
    const prev = process.env[name];
    try {
      for (const v of values) {
        if (v === undefined) delete process.env[name];
        else process.env[name] = v;
        const expected = reader();
        // 関門は別の env を渡しても、アプリの読み手と同じ答えを出し、process.env を元に戻す。
        delete process.env[name];
        const got = whenApplies({ env: name, value: "true" }, { [name]: v });
        assert.equal(got, expected, `${name}=${JSON.stringify(v)}`);
        assert.equal(process.env[name], undefined, `${name} が戻っていない`);
      }
    } finally {
      if (prev === undefined) delete process.env[name];
      else process.env[name] = prev;
    }
  }
  // 読み手が違うことの確認（同じ "1" で PRICE_REFERENCE だけ off）
  assert.equal(whenApplies({ env: "PRICE_REFERENCE_ENABLED", value: "true" }, { PRICE_REFERENCE_ENABLED: "1" }), false);
  assert.equal(whenApplies({ env: "MANDATE_VERIFY_ENABLED", value: "true" }, { MANDATE_VERIFY_ENABLED: "1" }), true);
});

test("承認払いの索引は、APPROVAL_CELO_ENABLED が点いている時だけ求める", async () => {
  const { whenApplies, loadManifest } = await import("../scripts/db-required");
  const entry = loadManifest().entries.find((e) => e.file === "scripts/sql/2026-12-30-payment-approval-other-chain-idx.sql");
  assert.ok(entry);
  assert.equal(whenApplies(entry.when, {}), false);
  assert.equal(whenApplies(entry.when, { APPROVAL_CELO_ENABLED: "true" }), true);
});

test("needs が空の SQL は「確かめていない」に出る", async () => {
  const { unverifiedFiles, loadManifest } = await import("../scripts/db-required");
  assert.deepEqual(unverifiedFiles(loadManifest(), {}), [
    "scripts/sql/2026-12-12-solana-late-settle-3a985482.sql",
    "scripts/sql/2026-12-31-daily-record-signatures.sql",
  ]);
});

test("PRICE_REFERENCE_ENABLED off・capability tags の表が無くても find はタグ抜きで続く", async () => {
  const { readFindAlternatives } = await import("../src/lib/find/reads");
  const prev = { price: process.env.PRICE_REFERENCE_ENABLED, blend: process.env.PROTECT_RANKING_BLEND_ENABLED };
  delete process.env.PRICE_REFERENCE_ENABLED;
  delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  const err = Object.assign(new Error('relation "x402_endpoint_capability_tags" does not exist'), { code: "42P01" });
  let calls = 0;
  const db = {
    execute: async () => {
      calls += 1;
      if (calls === 1) throw err;
      return { rows: [] };
    },
  };
  try {
    const out = await readFindAlternatives(db as never, "%search%", {
      limit: 5,
      minDeliveredPct: 80,
      windowDays: 30,
      includeCapabilityTags: true,
    });
    assert.deepEqual(out.listings, []);
    assert.equal(calls, 2);
  } finally {
    if (prev.price === undefined) delete process.env.PRICE_REFERENCE_ENABLED;
    else process.env.PRICE_REFERENCE_ENABLED = prev.price;
    if (prev.blend === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    else process.env.PROTECT_RANKING_BLEND_ENABLED = prev.blend;
  }
});

test("時間切れのあと関門の本体も残らず、標準出力が上限の直後に閉じる", async () => {
  const { spawn } = await import("node:child_process");
  const s = tempScript("");
  const hang = s.path.replace(/gate\.mjs$/, "hang.ts");
  writeFileSync(hang, "const wait: number = 20000;\nsetTimeout(() => process.exit(0), wait);\n");
  const build = join(process.cwd(), "scripts/db-required-build.mjs");
  const driver =
    `import(${JSON.stringify(build)}).then((m) => {` +
    `const r = m.runDbRequiredGate({ env: { PATH: process.env.PATH }, script: ${JSON.stringify(hang)}, timeoutMs: 1500 });` +
    `console.error(JSON.stringify(r)); });`;
  try {
    const t0 = Date.now();
    const result = await new Promise<{ ms: number; err: string }>((resolve) => {
      const child = spawn(process.execPath, ["-e", driver], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
      let err = "";
      child.stdout.resume();
      child.stderr.on("data", (d) => (err += String(d)));
      // close は子と、標準出力を受け継いだ全員が閉じたときに来る。孫が残ればここまで 20 秒かかる。
      child.on("close", () => resolve({ ms: Date.now() - t0, err }));
    });
    assert.match(result.err, /timed out after 1500ms/, result.err);
    assert.ok(result.ms < 8_000, `標準出力が閉じるまで ${result.ms}ms（関門の本体が残っている）`);
  } finally {
    s.cleanup();
  }
});

test("ホスト名だけがエラー文にあっても消す", async () => {
  const { redactSecrets } = await import("../scripts/db-required");
  const url = "postgres://app:pw@db-secret-host.example.internal:5432/db";
  const out = redactSecrets("getaddrinfo ENOTFOUND db-secret-host.example.internal", url);
  assert.equal(out.includes("db-secret-host"), false, out);
});

test("パスワードがホスト名の一部でも、ホスト名が崩れた形で残らない", async () => {
  const { redactSecrets } = await import("../scripts/db-required");
  const url = "postgres://u:p@ep-secret-host-9.example.invalid";
  const out = redactSecrets("getaddrinfo ENOTFOUND ep-secret-host-9.example.invalid", url);
  assert.equal(out, "getaddrinfo ENOTFOUND [redacted]");
});
