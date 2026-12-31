// ============================================================
// vet402 — claims registry gate (2026-09-04).
//
// 2026-08-13 の LP は "every catalog-listed x402 endpoint, probed daily" と
// 書いていた。2026-08-20 に /observatory/state が同じサイトへ実測を出し、
// その値は 18.8% (2,750/14,662) だった。**同一サイト内で主張と実測が矛盾**した
// まま 20 日間公開され、その間に走った 6 回の監査はどれも気づかなかった。
// 外部の観測所 probe402 が 9/1 に読み取り 9/3 に公開している。
//
// 根本原因は「散文の主張」と「機械が出す実測」を突き合わせる常設の検査が
// 無かったこと。監査は都度の指示文に依存していて、「言っていることは
// 本当か」が毎回入る保証がない。
//
// この suite は関門を 2 つ置く:
//   1. 公開面のコピーに現れた断定（daily / every / never ...）が
//      docs/claims.yaml に登録済みか（未登録なら fail）
//   2. 登録簿そのものが正直か（check を書けないものは why_unverifiable 必須、
//      quote は実際にその surface に存在すること）
// 実行時の照合は scripts/claims-canary.ts（npm run claims:canary）が持つ。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { extractAssertions, ASSERTIVE_TERMS } from "@/lib/claims/extract";
import { parseRegistry } from "@/lib/claims/yaml";
import { evaluateAssertion } from "@/lib/claims/evaluate";
import { CANARY_CONCURRENCY, runClaimChecks } from "@/lib/claims/canary";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fetchClaimJson } from "../src/lib/claims/fetch-json";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/**
 * 引用の照合は空白を 1 個に潰してから当てる。
 *
 * 2026-09-19: 生文字列の `src.includes(quote)` だと、引用は**ソースの 1 行に
 * 収まる範囲**しか書けなかった。JSX の散文は 90 桁で折り返されているので、
 * 文の前半だけを登録するしかない箇所が実際にあり、その文の後半は
 * （関門が見るのは「登録済みの引用を含むか」なので）永久に未検査で通る。
 * 抽出側は既に空白を正規化しているから、照合側を合わせるだけでよい。
 */
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

// ---------- 1. 抽出器の単体 ----------

test("extractor finds an assertive term in JSX text", () => {
  const found = extractAssertions(`export default function P(){return <p>The catalog is re-fetched daily.</p>;}`, "x.tsx");
  assert.equal(found.length, 1);
  assert.equal(found[0].term, "daily");
  assert.match(found[0].text, /re-fetched daily/);
  assert.equal(found[0].line, 1);
});

test("extractor ignores // line comments but not URLs inside strings", () => {
  const src = [
    `// every endpoint is probed daily`,
    `const u = "https://vet402.com/api";`,
    `const jsx = <p>never mixed</p>;`,
  ].join("\n");
  const terms = extractAssertions(src, "x.tsx").map((a) => a.term);
  assert.deepEqual(terms, ["never"]);
});

test("extractor ignores /* */ and {/* */} comments, including Japanese ones", () => {
  const src = [
    `/* every probe runs daily */`,
    `const a = <div>`,
    `  {/* 2026-08-13 UX監査: ここは never "bad" と言わない */}`,
    `  <span>always signed</span>`,
    `</div>;`,
  ].join("\n");
  const found = extractAssertions(src, "x.tsx");
  assert.deepEqual(found.map((a) => a.term), ["always"]);
  assert.equal(found[0].line, 4);
});

test("extractor does not read a slash glued to prose as a comment opener", () => {
  // 2026-09-19 の穴。methodology §6 の `<code>/files/*</code>` を
  // ブロックコメントの開きと読み、そこから次の閉じまで 430 行を空白に潰していた。
  // 同じ形で LP の `@vet402/*` が 25 行を落としていた。
  // 潰された側にいた文が関門を素通りしてはならない。
  const src = [
    `const j = (`,
    `  <p>`,
    `    an unfilled path parameter such as <code>/files/*</code>: no request is sent and the`,
    `    endpoint is never purchased from.`,
    `  </p>`,
    `);`,
  ].join("\n");
  const found = extractAssertions(src, "x.tsx");
  assert.deepEqual(found.map((a) => a.term), ["never"]);
  assert.match(found[0].text, /never purchased from/);
});

test("extractor still strips a real block comment that follows prose with a slash", () => {
  // 上の修正で本物のコメントを取りこぼしてはいけない。
  // `<code>@vet402/*</code>` の後ろにある本物の JSX コメントは今までどおり落ちる。
  const src = [
    `const j = (`,
    `  <p>`,
    `    <code>@vet402/*</code> is the canonical scope.`,
    `    {/* 2026-09-05 監査メモ: ここは every scope と書かない */}`,
    `    <span>Published under one account.</span>`,
    `  </p>`,
    `);`,
  ].join("\n");
  assert.deepEqual(extractAssertions(src, "x.tsx"), []);
});

test("extractor does not swallow the file when prose contains an unclosed /*", () => {
  // 2026-09-19 レビュー C2 の実測 2 例。直前が空白や `(` だと opensComment を
  // 通り、閉じが無いので**そこからファイル末尾まで**が無音で空白になっていた。
  // 閉じないブロックコメントはコンパイルできないので、これは開きではない。
  //
  // 注意: この 2 例が通るのは「ファイル内に本物の `*/` が 1 つも無い」から。
  // 実ページには必ずコメントがあるので、この経路だけでは塞がらない——下の
  // テストがその実物どおりの形で、何が捕まえるのかを書いてある。
  const a = extractAssertions(
    `const j = <p>A trailing glob (/*) is never expanded, and the endpoint is always skipped.</p>;`,
    "x.tsx",
  );
  assert.deepEqual(a.map((x) => x.term).sort(), ["always", "never"]);
  const b = extractAssertions(`const j = <p>the suffix /* is never expanded</p>;`, "x.tsx");
  assert.deepEqual(b.map((x) => x.term), ["never"]);
});

test("a prose /* in JSX text is text, not the start of a comment", () => {
  // 2026-09-19 の実測: methodology に `(/*)` を 1 つ入れると検出が 41 → 14 に落ちた。
  // 手書きの走査が散文のスラッシュ星を開きと読み、次の本物の閉じまでを飲んでいた。
  // 2026-09-23 に TSX の構文解析へ置き換えた（`stripComments`）。同じ形をもう一度
  // 入れて測ると、methodology は 43 → 44（足した 1 文が増えるだけ）になる。
  const src = [
    `const j = (`,
    `  <p>A trailing glob (/*) is never expanded.</p>`,
    `);`,
    `{/* a real comment further down must still be stripped */}`,
    `const k = <p>every endpoint is probed daily</p>;`,
  ].join("\n");
  const terms = extractAssertions(src, "x.tsx").map((t) => t.term);
  assert.ok(terms.includes("never"), "散文の (/*) が飲まれている: 構文解析側が壊れた");
  assert.deepEqual(terms.sort(), ["daily", "every", "never"], "拾う範囲が変わった");
  assert.ok(
    !extractAssertions(src, "x.tsx").some((a) => /real comment/.test(a.text)),
    "JSX の中のコメントは主張として拾わない",
  );
});

test("extractor does not read a bare URL in JSX text as a line comment", () => {
  // /ethonline は `>https://thegraph.com/studio</Ext>` の `//` を行コメントと読み、
  // 同じ行の後半を落としていた（文字列の中ではないので従来の保護が効かない）。
  const src = `const j = <p>See <Ext href="https://x.test/a">https://x.test/a</Ext> — probed daily.</p>;`;
  const found = extractAssertions(src, "x.tsx");
  assert.deepEqual(found.map((a) => a.term), ["daily"]);
});

test("extractor does not read an escaped slash in a regex as a comment", () => {
  // TrackedLink.tsx の `/^https?:\/\//` で行の残りが消えていた。
  const src = [`const external = /^https?:\\/\\//.test(href);`, `const j = <p>never mixed</p>;`].join(
    "\n",
  );
  assert.deepEqual(
    extractAssertions(src, "x.tsx").map((a) => a.term),
    ["never"],
  );
});

test("extractor ignores import lines", () => {
  const src = `import { allChains } from "@/lib/all-chains-daily";\nconst j = <p>ok</p>;`;
  assert.deepEqual(extractAssertions(src, "x.tsx"), []);
});

test("extractor ignores className / class attribute values", () => {
  const src = `const j = <td className="break-all sr-only"><caption className="sr-only">rows</caption></td>;`;
  assert.deepEqual(extractAssertions(src, "x.tsx"), []);
});

test("extractor ignores identifiers such as Promise.all and arr.every", () => {
  const src = `const r = await Promise.all([a, b]); const ok = rows.every((x) => x.pass);`;
  assert.deepEqual(extractAssertions(src, "x.tsx"), []);
});

test("extractor reads JSX text that follows an expression, not just text after a tag", () => {
  // `{" "}` や `{value}` の直後に続く文が落ちると、LP の
  // "The catalog is re-fetched daily; endpoints are probed on a rolling schedule"
  // のような**まさに事故った文**が丸ごと検査を素通りする。
  const src = `const j = <p>counts{" "}are never mixed, and {n} endpoints are probed daily.</p>;`;
  const terms = extractAssertions(src, "x.tsx").map((a) => a.term);
  assert.deepEqual(terms.sort(), ["daily", "never"]);
});

test("extractor drops code-shaped fragments between braces", () => {
  const src = [`function f() {`, `  if (all.length) {`, `    return rows.map((r) => r.id);`, `  }`, `}`].join("\n");
  assert.deepEqual(extractAssertions(src, "x.tsx"), []);
});

test("extractor ignores lone words — a one-word label is not a factual sentence", () => {
  // <option>All</option> や <span>never</span> はフィルタ／バッジの見出し。
  // 2語からは残す（"probed daily" のような短い断定を落とさないため）。
  assert.deepEqual(extractAssertions(`<select><option>All</option><span>never</span></select>`, "x.tsx"), []);
  assert.equal(extractAssertions(`<p>probed daily</p>`, "x.tsx").length, 1);
});

test("extractor ignores code samples inside <code> and <pre>", () => {
  const src = [
    `const j = <p>Under the default <code>allow-only</code> policy, this denies.</p>;`,
    `const k = <pre><code>{'{ "note": "runs daily" }'}</code></pre>;`,
  ].join("\n");
  const found = extractAssertions(src, "x.tsx");
  assert.deepEqual(found.map((a) => `${a.line}:${a.term}`), []);
});

test("extractor ignores code-carrying object keys (response / request / code)", () => {
  const src = [
    "const e = { note: \"Scored daily.\", response: `{ \"x\": \"only proves control\" }` };",
  ].join("\n");
  const found = extractAssertions(src, "x.tsx");
  assert.deepEqual(found.map((a) => a.term), ["daily"]);
});

test("extractor reads prose out of string literals (metadata descriptions)", () => {
  const src = `export const metadata = { description: "Daily measurements over the public x402 catalog." };`;
  const found = extractAssertions(src, "x.tsx");
  assert.equal(found.length, 1);
  assert.equal(found[0].term, "daily");
});

test("ASSERTIVE_TERMS covers the words the 2026-08-13 incident turned on", () => {
  for (const t of ["daily", "every", "all", "always", "never", "100%", "continuously", "real time", "instantly", "no one else", "only"]) {
    assert.ok(ASSERTIVE_TERMS.some((r) => r.pattern.test(` ${t} `)), `missing term: ${t}`);
  }
});

// ---------- 2. YAML サブセットの単体 ----------

test("registry parser reads claims with a nested check", () => {
  const doc = parseRegistry(
    [
      `allow_phrases:`,
      `  - phrase: "sr-only"`,
      `    why: "Tailwind utility"`,
      `claims:`,
      `  - id: lp_probe_cadence`,
      `    surface: src/app/page.tsx`,
      `    quote: "probed on a rolling schedule"`,
      `    means: "not daily"`,
      `    check:`,
      `      url: https://vet402.com/api/v1/observatory/state`,
      `      assert: "coverage.pct >= 0"`,
      `    verified_at: 2026-09-04`,
      ``,
    ].join("\n"),
  );
  assert.equal(doc.allow_phrases.length, 1);
  assert.equal(doc.allow_phrases[0].phrase, "sr-only");
  assert.equal(doc.claims.length, 1);
  assert.equal(doc.claims[0].id, "lp_probe_cadence");
  assert.equal(doc.claims[0].check?.assert, "coverage.pct >= 0");
  assert.equal(doc.claims[0].verified_at, "2026-09-04");
});

test("registry parser keeps `check: null` as null", () => {
  const doc = parseRegistry(
    [
      `claims:`,
      `  - id: a`,
      `    surface: src/app/page.tsx`,
      `    quote: "x"`,
      `    means: "y"`,
      `    check: null`,
      `    why_unverifiable: "no public endpoint exposes this"`,
      `    verified_at: 2026-09-04`,
    ].join("\n"),
  );
  assert.equal(doc.claims[0].check, null);
  assert.equal(doc.claims[0].why_unverifiable, "no public endpoint exposes this");
});

// ---------- 3. 評価器の単体 ----------

test("evaluator compares a nested numeric path", () => {
  assert.deepEqual(evaluateAssertion("coverage.pct >= 0", { coverage: { pct: 18.8 } }), {
    ok: true,
    actual: 18.8,
    expected: "coverage.pct >= 0",
  });
  assert.equal(evaluateAssertion("coverage.pct >= 50", { coverage: { pct: 18.8 } }).ok, false);
});

test("evaluator compares strings with ==", () => {
  assert.equal(evaluateAssertion('cadence == "rolling"', { cadence: "rolling" }).ok, true);
  assert.equal(evaluateAssertion('cadence == "daily"', { cadence: "rolling" }).ok, false);
});

test("evaluator reports a missing path as false, not as a crash", () => {
  const r = evaluateAssertion("a.b.c <= 3", { a: {} });
  assert.equal(r.ok, false);
  assert.equal(r.actual, undefined);
});

test("evaluator refuses an expression it cannot parse", () => {
  assert.throws(() => evaluateAssertion("coverage.pct ~~ 3", {}), /unsupported/i);
});

test("evaluator compares a share of another path, and is false when the whole cannot be read", () => {
  const e = "part < 1% of whole";
  assert.deepEqual(evaluateAssertion(e, { part: 99, whole: 10_000 }), { ok: true, actual: "99 of 10000", expected: e });
  assert.equal(evaluateAssertion(e, { part: 100, whole: 10_000 }).ok, false);
  assert.equal(evaluateAssertion("part <= 1% of a.whole", { part: 100, a: { whole: 10_000 } }).ok, true);
  assert.equal(evaluateAssertion("part > 0.5% of whole", { part: 51, whole: 10_000 }).ok, true);
  for (const data of [{ part: 0 }, { part: 0, whole: 0 }, { part: 0, whole: "10" }, { part: 0, whole: -1 }, { whole: 10 }, { part: -1, whole: 10_000 }]) {
    assert.equal(evaluateAssertion(e, data).ok, false, JSON.stringify(data));
  }
  assert.throws(() => evaluateAssertion("part == 1% of whole", { part: 1, whole: 100 }), /unsupported/i);
});

// ---------- 3b. カナリアの本体（取得は注入する） ----------

test("canary reports a failing claim with its actual value", async () => {
  const claims = parseRegistry(
    [
      `claims:`,
      `  - id: rolling`,
      `    surface: src/app/page.tsx`,
      `    quote: "probed on a rolling schedule"`,
      `    means: "not daily"`,
      `    check:`,
      `      url: https://example.test/state`,
      `      assert: "coverage7d.pct < 100"`,
      `    verified_at: 2026-09-04`,
      `  - id: unchecked`,
      `    surface: src/app/page.tsx`,
      `    quote: "never mixed"`,
      `    means: "editorial rule"`,
      `    check: null`,
      `    why_unverifiable: "policy commitment, not a measurement"`,
      `    verified_at: 2026-09-04`,
    ].join("\n"),
  ).claims;

  const report = await runClaimChecks(claims, async () => ({ coverage7d: { pct: 100 } }));
  assert.equal(report.ok, false);
  assert.equal(report.checked, 1); // check: null は評価対象に入れない
  assert.deepEqual(report.failed, [
    { id: "rolling", quote: "probed on a rolling schedule", expected: "coverage7d.pct < 100", actual: 100 },
  ]);
});

test("canary fetches each url once even when several claims share it", async () => {
  const claims = parseRegistry(
    [
      `claims:`,
      `  - id: a`,
      `    surface: src/app/page.tsx`,
      `    quote: "a"`,
      `    means: "m"`,
      `    check:`,
      `      url: https://example.test/state`,
      `      assert: "pct >= 0"`,
      `    verified_at: 2026-09-04`,
      `  - id: b`,
      `    surface: src/app/page.tsx`,
      `    quote: "b"`,
      `    means: "m"`,
      `    check:`,
      `      url: https://example.test/state`,
      `      assert: "pct <= 100"`,
      `    verified_at: 2026-09-04`,
    ].join("\n"),
  ).claims;

  let calls = 0;
  const report = await runClaimChecks(claims, async () => {
    calls++;
    return { pct: 68.8 };
  });
  assert.equal(calls, 1);
  assert.equal(report.ok, true);
  assert.equal(report.checked, 2);
});

test("canary turns a fetch failure into a failed claim, not a crash", async () => {
  const claims = parseRegistry(
    [
      `claims:`,
      `  - id: a`,
      `    surface: src/app/page.tsx`,
      `    quote: "a"`,
      `    means: "m"`,
      `    check:`,
      `      url: https://example.test/state`,
      `      assert: "pct >= 0"`,
      `    verified_at: 2026-09-04`,
    ].join("\n"),
  ).claims;

  const report = await runClaimChecks(claims, async () => {
    throw new Error("HTTP 503");
  });
  assert.equal(report.ok, false);
  assert.equal(report.failed[0].actual, "fetch failed: HTTP 503");
});

const claimsOn = (urls: string[]) =>
  parseRegistry(
    [
      `claims:`,
      ...urls.flatMap((u, i) => [
        `  - id: c${i}`,
        `    surface: src/app/page.tsx`,
        `    quote: "q${i}"`,
        `    means: "m"`,
        `    check:`,
        `      url: ${u}`,
        `      assert: "pct >= 50"`,
        `    verified_at: 2026-09-04`,
      ]),
    ].join("\n"),
  ).claims;

test("canary reads a url again only when the first read failed, and says so", async () => {
  const calls: Record<string, number> = {};
  const urls = ["https://example.test/slow", "https://example.test/false", "https://example.test/down"];
  const report = await runClaimChecks(claimsOn(urls), async (url) => {
    calls[url] = (calls[url] ?? 0) + 1;
    if (url.endsWith("/down") || (url.endsWith("/slow") && calls[url] === 1)) throw new Error("timeout");
    return { pct: url.endsWith("/false") ? 1 : 68.8 };
  });
  assert.deepEqual(calls, { [urls[0]]: 2, [urls[1]]: 1, [urls[2]]: 2 });
  assert.deepEqual(report.retried, [urls[0]]);
  assert.deepEqual(report.failed.map((f) => [f.id, f.actual]), [["c1", 1], ["c2", "fetch failed: timeout"]]);
});

test("canary reads at most CANARY_CONCURRENCY urls at a time", async () => {
  let open = 0;
  let most = 0;
  let calls = 0;
  const report = await runClaimChecks(claimsOn(Array.from({ length: 12 }, (_, i) => `https://example.test/${i}`)), async () => {
    calls++;
    most = Math.max(most, ++open);
    await new Promise((r) => setTimeout(r, 2));
    open--;
    return { pct: 60 };
  });
  assert.equal(most, CANARY_CONCURRENCY);
  assert.equal(calls, 12);
  assert.equal(report.ok, true);
});

test("the canary's read puts the monitoring key only on vet402's /api/v1/ and never follows a redirect", async () => {
  const seen: Array<[string, string | null]> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push([url, new Headers(init.headers).get("authorization")]);
    assert.equal(init.redirect, "error");
    return new Response("{}");
  }) as typeof fetch;
  const urls = ["https://vet402.com/api/v1/x", "https://vet402.com/api/health", "https://example.test/api/v1/x"];
  try {
    for (const u of urls) await fetchClaimJson(u, "k-test");
    await fetchClaimJson(urls[0], undefined);
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(seen, [[urls[0], "Bearer k-test"], [urls[1], null], [urls[2], null], [urls[0], null]]);
  // The script has no other way to read a URL or to hold the key.
  const src = read("scripts/claims-canary.ts");
  assert.ok(src.includes("fetchClaimJson(url, monitorApiKey())"));
  assert.doesNotMatch(src, /[^.\w]fetch\(|authorization|process\.env/i);
});

test("a redirected claim url fails as unread, with nothing sent on", async () => {
  let reached = 0;
  const srv = createServer((req, res) => {
    if (req.url === "/collect") reached++;
    res.writeHead(req.url === "/collect" ? 200 : 302, { location: "/collect" });
    res.end("{}");
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const { port } = srv.address() as AddressInfo;
    await assert.rejects(fetchClaimJson(`http://127.0.0.1:${port}/api/v1/x`, "k-test"));
    assert.equal(reached, 0);
  } finally {
    srv.close();
  }
});

// ---------- 4. 登録簿そのものの規律 ----------

const registry = parseRegistry(read("docs/claims.yaml"));

test("a claim without a check must say why it is unverifiable", () => {
  for (const c of registry.claims) {
    if (c.check === null) {
      assert.ok(
        c.why_unverifiable && c.why_unverifiable.trim().length > 10,
        `${c.id}: check is null so why_unverifiable is required`,
      );
    } else {
      assert.ok(c.check.url.startsWith("https://"), `${c.id}: check.url must be https`);
      assert.ok(c.check.assert.trim().length > 0, `${c.id}: check.assert missing`);
      // 式が読めることは今ここで確かめる（本番に当てるのはカナリア）
      evaluateAssertion(c.check.assert, {});
    }
  }
});

function quoteOnSurface(surface: string, quote: string): boolean {
  const needle = squash(quote);
  return squash(read(surface)).includes(needle);
}

test("every registered quote actually appears in the surface it names", () => {
  for (const c of registry.claims) {
    assert.ok(
      quoteOnSurface(c.surface, c.quote),
      `${c.id}: quote not found in ${c.surface}: ${JSON.stringify(c.quote)}`,
    );
  }
});

test("claim ids are unique and every claim states what it means", () => {
  const ids = registry.claims.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "duplicate claim id");
  for (const c of registry.claims) {
    assert.ok(c.means.trim().length > 5, `${c.id}: means is required`);
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(c.verified_at), `${c.id}: verified_at must be a date`);
  }
});

test("every file path named anywhere in the registry exists", () => {
  // 2026-09-19 レビュー C1: check を書けない主張の唯一の根拠として
  // `why_unverifiable` に挙げていたテスト 7 本が**すべて実在しなかった**
  // （tests/catalog-diff.test.ts、tests/l1-budget.test.ts …）。実体は別名で
  // 全部あったが、根拠が実在しないなら「登録すれば緑」と同じこと。
  // 人が名前を思い出して書く限り同じ誤りは再発するので、経路に関門を置く。
  const registrySrc = read("docs/claims.yaml");
  // `src/…` `tests/…` `scripts/…` `packages/…` `docs/…` と、根拠に出る唯一の
  // 裸のファイル名 `vercel.json`（cron の定義＝「日次」の根拠）。
  // 直前が `/` や語なら拾わない——そうしないと `src/app/docs/api/page.tsx` の
  // 尻尾が `docs/api/page.tsx` として誤検出される（実測）。
  // `packages/*/package.json` のようなグロブは実在判定にかけられないので除く。
  const PATH_RE =
    /(?<![\w/.@-])(?:src|tests|scripts|packages|docs)\/[\w./@[\]-]*\.\w+\b|(?<![\w/.-])vercel\.json\b/g;
  const referenced = new Set((registrySrc.match(PATH_RE) ?? []).filter((p) => !p.includes("*")));
  assert.ok(referenced.size > 20, `registry should reference files; found ${referenced.size}`);

  const missing = [...referenced].filter((p) => !existsSync(join(ROOT, p))).sort();
  assert.deepEqual(
    missing,
    [],
    `docs/claims.yaml names files that do not exist:\n  ${missing.join("\n  ")}\n` +
      `A claim whose only backing is a file that is not there is not backed at all.`,
  );
});

test("every allow_phrase carries a reason", () => {
  for (const a of registry.allow_phrases) {
    assert.ok(a.why.trim().length > 5, `allow_phrase ${JSON.stringify(a.phrase)} needs a reason`);
  }
});

// ---------- 5. 関門: 公開面の断定が登録済みか ----------

function publicSurfaces(): string[] {
  const out: string[] = [];
  const walk = (dir: string, pick: (p: string) => boolean) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p, pick);
      else if (pick(p)) out.push(relative(ROOT, p));
    }
  };
  walk(join(ROOT, "src/app"), (p) => p.endsWith("/page.tsx"));
  walk(join(ROOT, "src/components/site"), (p) => p.endsWith(".tsx") || p.endsWith(".ts"));
  // 2026-09-19: 公開 API のルートが走査範囲の外にいた。`disclaimer` / `definition` /
  // `note` は機械が引用して配る散文で、HTML の段落と同じ強さの断定を載せている
  // （state/route.ts の disclaimer は「x402 on XRPL は測定母集団の外」と書きながら、
  // 同じ応答の byChain に XRPL の実測が入っていた）。ページと同じ関門に入れる。
  walk(join(ROOT, "src/app/api"), (p) => p.endsWith("/route.ts"));
  // 2026-09-05: 観測所の語彙は src/lib/observatory/vocabulary.ts が正典で、
  // そこから /observatory/methodology §10 の HTML・DefinedTermSet JSON-LD・
  // /llms-full.txt が生成される。**公開面のコピーが src/lib に置かれた**ので、
  // 走査範囲を src/app と src/components/site に限ったままだと、この関門を
  // 素通りする経路ができる。lib 全体を歩くとコードで溢れるため、公開面を
  // 描画するこの 1 本だけを名指しで足す。同種のモジュールを作ったらここに足す。
  out.push(relative(ROOT, join(ROOT, "src/lib/observatory/vocabulary.ts")));
  // 2026-10-21: フォーム異議の送信後の文（dispute-ack.ts）は記録頁と subscribe の note が
  // そのまま出す。語彙と同じく、lib に置いた公開文をこの関門に入れる。
  out.push(relative(ROOT, join(ROOT, "src/lib/observatory/dispute-ack.ts")));
  // 2026-10-24: 取り下げ済みの公開文。記録頁と売り手頁がこの関数を出す。
  out.push(relative(ROOT, join(ROOT, "src/lib/observatory/l0-verdict.ts")));
  // 2026-09-28: /sellers の失敗の分類表。各種類の「What we saw」「What to fix」を頁にそのまま出す。
  out.push(relative(ROOT, join(ROOT, "src/lib/sellers/fix-modes.ts")));
  // 2026-12-12: /sellers の直近30日の受けそこね。直し方の文を頁と MCP がこの定数から出す。
  out.push(relative(ROOT, join(ROOT, "src/lib/sellers/lost-sales.ts")));
  // 2026-09-29.3: 判定の理由コードの表。/docs/api#reason-codes にそのまま出す。
  out.push(relative(ROOT, join(ROOT, "src/lib/decision/reason-codes.ts")));
  // 2026-11-21: /docs/api の endpoint カード本文（初回 HTML を軽くするため page から分離）。
  out.push(relative(ROOT, join(ROOT, "src/lib/docs/api-endpoints-data.tsx")));
  // 2026-12-09: 鍵なし check / MCP check_x402_seller の watch 欄（公開 JSON のコピー）。
  out.push(relative(ROOT, join(ROOT, "src/lib/api/check-seller-watch-hint.ts")));
  // 2026-11-21 UX4: /docs/api の Quickstart 以降（初回 HTML を軽くするため page から分離）。
  out.push(relative(ROOT, join(ROOT, "src/components/docs/ApiDocsRest.tsx")));
  // 2026-12-31: /legal/notice と /ja/legal/notice の特商法表（登記切替）。
  out.push(relative(ROOT, join(ROOT, "src/components/legal/CommercialTransactionsDisclosure.tsx")));
  // 2026-10-21: public/llms.txt は静的ファイルで、page.tsx の走査に入らない。
  // 機械が引用する正典なので、同じ関門に名指しで足す。
  out.push(relative(ROOT, join(ROOT, "public/llms.txt")));
  out.push(relative(ROOT, join(ROOT, "public/llms-full-prose.txt")));
  // 2026-10-24: 他社の測定 payer 一覧。basis と sourceQuote を方法論の表にそのまま出す。
  out.push(relative(ROOT, join(ROOT, "src/lib/settlements/measurement-payers.ts")));
  // 2026-12-07: 売り手が自分の財布だと申告した組。source と quote を方法論の表にそのまま出す。
  out.push(relative(ROOT, join(ROOT, "src/lib/settlements/seller-declared-wallets.ts")));
  // 2026-10-28: MCP の入口（/mcp）の tool の説明と出力の固定文。エージェントがそのまま読み、引用する。
  out.push(relative(ROOT, join(ROOT, "src/lib/mcp/text.ts")));
  // 2026-11-15 wave2: state API が載せる about / 補助文（lib に置いた公開コピー）。
  out.push(relative(ROOT, join(ROOT, "src/lib/observatory/settlement-index-status.ts")));
  out.push(relative(ROOT, join(ROOT, "src/lib/observatory/catalog-snapshot-status.ts")));
  out.push(relative(ROOT, join(ROOT, "src/lib/observatory/listing-sources.ts")));
  out.push(relative(ROOT, join(ROOT, "src/lib/observatory/chain-page-words.ts")));
  out.push(relative(ROOT, join(ROOT, "src/lib/sellers/called-vs-delivered.ts")));
  // 2026-11-29 U8d: 頁 OG の title / description を src/lib/og/*-copy.ts へ分離した。
  // 同種のモジュールを作ったらここに足す。
  walk(join(ROOT, "src/lib/og"), (p) => /-copy\.ts$/.test(p));
  // 2026-12-01 Integrity 1.3: /integrity の user-agent 項が日付で切り替わる正典。
  out.push(relative(ROOT, join(ROOT, "src/lib/integrity/integrity-copy.ts")));
  out.push(relative(ROOT, join(ROOT, "src/lib/observatory/methodology-l1-identity-copy.ts")));
  out.push(relative(ROOT, join(ROOT, "src/components/observatory/MethodologyL1IdentityParagraph.tsx")));
  out.push(relative(ROOT, join(ROOT, "src/lib/integrity/integrity-page-terms.ts")));
  // 2026-12-01 Integrity 1.3: blind salts API が引退前の塩を出さない。
  out.push(relative(ROOT, join(ROOT, "src/lib/observatory/blind-salts.ts")));
  // 2026-12-25: トップの機能の一覧と /updates のお知らせ。文は lib の配列に在り、頁がそのまま出す。
  out.push(relative(ROOT, join(ROOT, "src/lib/site/capabilities.ts")));
  out.push(relative(ROOT, join(ROOT, "src/lib/site/updates.ts")));
  // 2026-12-28: 失敗の辞典（/errors と .md）。文は lib の配列に在り、頁がそのまま出す。
  out.push(relative(ROOT, join(ROOT, "src/lib/x402-errors/catalog.ts")));
  out.push(relative(ROOT, join(ROOT, "src/lib/x402-errors/shared-text.ts")));
  out.push(relative(ROOT, join(ROOT, "src/lib/x402-errors/count-sentence.ts")));
  // 2026-12-28: 表とコードの載る記事（/blog の 3 本と .md）。文は lib の配列に在る。
  for (const f of ["posts", "before-paying", "read-402", "paid-no-response", "which-work", "settle-watch"]) out.push(relative(ROOT, join(ROOT, `src/lib/answers/${f}.ts`)));
  // 2026-12-28: 困りごとの頁・索引の 2 欄・比較の表・届いた率の分母の 1 文・返金の答え。
  for (const f of ["x402-errors/still-402", "x402-errors/index-columns", "x402/ways-to-check-table", "x402/refunds-answers", "observatory/delivery-share-note"]) out.push(relative(ROOT, join(ROOT, `src/lib/${f}.ts`)));
  // 2026-12-28: AI の入口（/index.md・/docs/api.md・/docs/sdk.md・無い道・/api の 404 と 400 の案内）。文は lib に在る。
  for (const f of ["entry", "api-page", "sdk-page", "sdk-program-page", "python-page", "sellers-doc-page", "not-found-text", "did-you-mean", "param-hint", "api-not-found"]) out.push(relative(ROOT, join(ROOT, `src/lib/front-door/${f}.ts`)));
  out.push(relative(ROOT, join(ROOT, "src/app/docs/md/pages.ts")));
  // 2026-12-28: /docs/safe-pay の文と表。
  for (const f of ["safe-pay-page-text", "safe-pay-details", "langchain-page-text", "bazaar-page-text", "wallet-page-text", "get-found-text"]) out.push(relative(ROOT, join(ROOT, `src/lib/docs/${f}.ts`)));
  // 2026-12-29: /sellers/<host> の短い文字。
  out.push(relative(ROOT, join(ROOT, "src/lib/sellers/host-text.ts")));
  // 2026-12-29: BLOCK の理由・直し方・外れる条件（記録の頁・その .md・/sellers/<host> の文字）。
  out.push(relative(ROOT, join(ROOT, "src/lib/sellers/block-fix.ts")));
  // 2026-12-28: 記録の頁の文字だけの版（/observatory/e/<id>.md）。
  out.push(relative(ROOT, join(ROOT, "src/lib/markdown/record-page.ts")));
  return out.sort();
}

/**
 * A short or space-bounded allow phrase still matches inside a sentence.
 * A clause of five or more words does not exempt a longer candidate when the
 * assertive term also sits outside that clause.
 */
function allowPhraseExemptsCandidate(candidate: string, phrase: string, termName: string): boolean {
  const padded = ` ${candidate.toLowerCase()} `;
  const p = phrase.toLowerCase();
  if (!padded.includes(p)) return false;
  const core = p.trim();
  const words = core.split(/\s+/).filter(Boolean);
  if (p !== core || words.length < 5) return true;
  const term = ASSERTIVE_TERMS.find((t) => t.name === termName);
  if (!term) return true;
  const idx = candidate.toLowerCase().indexOf(core);
  if (idx < 0) return false;
  const outside = `${candidate.slice(0, idx)} ${candidate.slice(idx + core.length)}`;
  return !term.pattern.test(outside);
}

test("a clause allow phrase does not exempt a longer chunk", () => {
  const chunk = extractAssertions(read("public/llms-full-prose.txt"), "public/llms-full-prose.txt").find(
    (a) => a.text.includes("Every reason code") && a.text.includes("score routes are retired"),
  );
  assert.ok(chunk);
  assert.equal(allowPhraseExemptsCandidate(chunk!.text, "the 0 to 100 score routes are retired", "every"), false);
  assert.equal(
    allowPhraseExemptsCandidate("The 0 to 100 score routes are retired.", "the 0 to 100 score routes are retired", "every"),
    true,
  );
  assert.equal(allowPhraseExemptsCandidate("Filled only when the body was read.", " only when ", "only"), true);
});

test("no unregistered assertive claim ships on a public surface", () => {
  const allowed = registry.allow_phrases.map((a) => a.phrase.toLowerCase());
  const orphans: string[] = [];

  for (const file of publicSurfaces()) {
    // 2026-09-19: 引用を面で絞る。全 claim の引用を面をまたいで当てていたので、
    // 別の面に登録した文が、たまたま同じ語を含むだけの**まったく別の面の断定**を
    // 黙って通していた（実測で 6 件）。claim は surface を名乗っているのだから、
    // その面の断定だけを覆わせる。
    const quotes = registry.claims.filter((c) => c.surface === file).map((c) => squash(c.quote));
    for (const a of extractAssertions(read(file), file)) {
      // allow_phrases は " only after " のように前後の空白で語境界を書いている。
      // JSX のテキストノードが `only after` ちょうどで切れると（`<code>fail</code> only after{" "}`）
      // その境界が無く、限定用法だと分かっている語が孤児として出る。両端を空白で
      // 埋めてから当てる——語境界の意図はそのままに、ノードの切れ目だけを吸収する。
      if (allowed.some((p) => allowPhraseExemptsCandidate(a.text, p, a.term))) continue;
      if (quotes.some((q) => a.text.includes(q))) continue;
      orphans.push(`${a.file}:${a.line} [${a.term}] ${a.text}`);
    }
  }

  assert.deepEqual(
    orphans,
    [],
    `Unregistered factual claims on public surfaces.\n` +
      `Register each in docs/claims.yaml (with a check, or check: null + why_unverifiable),\n` +
      `or add the wording to allow_phrases with a reason:\n  ` +
      orphans.join("\n  "),
  );
});

/**
 * 面ごとの検出数の下限（2026-09-19 レビュー C2）。
 *
 * 関門の本当の失敗は「赤くなる」ことではなく、**見えなくなって緑のまま通る**こと。
 * 2026-09-19 の事故はまさにそれで、methodology の 430 行が抽出器のバグで消えても
 * 誰も気づかなかった。抽出器をどれだけ直しても「散文の中のスラッシュ」は
 * 書かれ続けるので、同じ形は必ず再発する。
 *
 * だから検出数そのものに下限を置く。prettier の折返しが変わった／著者が
 * 「パスの末尾 (/*)」と書いた、で検出が落ちたら**ここが赤くなる**。
 * 文を消したくて数が減ったときは、この数字を下げる差分がレビューに出る——
 * それが狙い（黙って下がらない）。
 */
const DETECTION_FLOOR: Record<string, number> = {
  // 2026-09-29: 16 → 13。「Every score / Every verdict … becomes a watched event」（散文 1・JSON-LD 2 検出）を
  // 実装どおり「鍵付きの agent / wallet スコアだけが監視対象」に直して断定語が消えた。
  // 2026-11-30: 13 to 12. The lead "Most trust products ... The only number that matters" compared vet402 with other products and was removed on purpose (SEO zero-click, public copy rules).
  // 2026-12-27 warn-text: accuracy known-bad note imports the shared guards sentence (one fewer scanned sentence on page + route).
  "src/app/accuracy/page.tsx": 11,
  "src/app/api/v1/accuracy/route.ts": 4,
  // 2026-11-02: 資産の列挙を表から差し込み、説明文が 3 片に分かれて検出が 6 になった。文言監査 M1。
  "src/app/api/v1/observatory/state/route.ts": 6,
  // 2026-11-29 U8d: OG 文は decisions-copy へ。床 5 は page 3 + copy 2 で元の検出数と同じ。
  "src/app/decisions/page.tsx": 3,
  "src/lib/og/decisions-copy.ts": 2,
  "src/lib/og/impact-copy.ts": 1,
  "src/app/corrections/page.tsx": 21,
  // 2026-12-03: the Integrity 1.3 text now takes its change date from the release, so the template splits and its sentences are scanned (7).
  "src/lib/integrity/integrity-copy.ts": 7,
  "src/app/docs/api/page.tsx": 0,
  // 2026-12-29 warn-text: WARN bullet uses shared guards sentence (two fewer scanned fragments, 37→35).
  "src/components/docs/ApiDocsRest.tsx": 35,
  "src/lib/docs/api-endpoints-data.tsx": 24,
  "src/lib/mcp/text.ts": 5,
  // 2026-11-29 U8d: OG 説明文は impact-copy へ。床 8 は page 7 + copy 1。
  "src/app/impact/page.tsx": 7,
  // 2026-12-12: 5 → 4. The empty state no longer says rows appear only as keyed calls happen.
  // That "only" was false. The "never padded" sentence stays.
  "src/app/leaderboard/page.tsx": 4,
  // 2026-10-26: 床は 8 のまま。月次表の文（持ち主の人数、締まった月の固定、未分類は件数を出さない、鍵なしはチェーンごとに数えない）に断定語は無い。
  "src/app/legal/privacy/page.tsx": 8,
  "src/app/legal/terms/page.tsx": 14,
  // 2026-09-20: 41 -> 42. The "Who named the transaction" paragraph added one detected sentence ("only when that row is its single candidate").
  // 2026-09-21: 42 -> 43. The declared-query paragraphs added one ("a window with no such row at all means it has not run on any network yet").
  // 2026-09-28: 43 -> 45. The census paragraph ("One row for each seller") added two detections ([all] and [daily]) in one sentence, registered as method_census_one_row_per_seller.
  // 2026-09-28 (review W1-W3): 45 -> 46. The rewrap of the census paragraph split "bought from at all" into its own text node ([all], covered by allow_phrase " at all").
  // 2026-09-29: retest の段落を 400/415/422・見本値のクエリで書き直し、検出が 1 つ減った（文の削除ではなく言い換え）。
  // 2026-10-21: 45 -> 43. 「every API returns」と「rows that were never checked」を、対応表の段落に替えた。どちらも誤りで、新しい段落に断定語は無い。
  // 2026-10-30: 43 → 42。§4 の冒頭「re-fetched daily, and every fetch …」を、約 2 時間おきに続きから読む形（断定語なし）に書き直した。
  // 2026-11-24: 42 → 43。§9 に週次スナップショットの断定（method_snapshot_weekly_monday_utc）を 1 文足した。
  "src/app/observatory/methodology/page.tsx": 43,
  // 2026-11-13: match / match (no required keys) gloss lines on the record table.
  "src/app/observatory/e/[id]/page.tsx": 4,
  // 2026-09-29 監査 6 周目: 8 → 7。「[receipts] … keeps only rows with a receipt」を「[settled on-chain] … lists the endpoints …」に
  // 言い換え（receipt を売り手の受領証の意味だけにした）。主張は減っていない。
  // 2026-11-02: 7 → 6。説明文の "Daily measurements" を外した（実際は 1 日に何度も走る。文言監査 M12）。
  "src/app/observatory/page.tsx": 6,
  // 2026-09-28: 14 → 13。meta description を 160 字に詰めた際に "at all"（語 all を拾っていた）を落とした。主張は減っていない。
  "src/app/observatory/state/page.tsx": 12, // 2026-09-29: 同上（every later root）
  "src/app/operator-log/page.tsx": 7,
  // 2026-12-31: 特商法の表は CommercialTransactionsDisclosure へ分離（登記切替と EN/JA 共有）。
  "src/components/legal/CommercialTransactionsDisclosure.tsx": 5,
  // LP は床ちょうど（2026-09-20 実測 10・余白 0）。散文を触るときは、この床の更新差分を同じコミットに出す。
  // 2026-11-02: 10 → 8。L3 の "never mixed" と §3.2 の言い直し（断定語を外した）。文言監査 M3・M4。
  "src/app/memo/page.tsx": 8,
  "src/app/status/page.tsx": 6,
  "src/components/site/status/StatusThirtyDayHistory.tsx": 3,
  "src/components/site/faq-data.ts": 15,
  "src/lib/observatory/vocabulary.ts": 15,
  // 2026-10-21: public/llms.txt を走査に加えた時点の検出数。バッククォートで切れた断片。
  "public/llms.txt": 2, // 2026-11-27: index only; long prose moved to llms-full-prose.txt.
  "public/llms-full-prose.txt": 17, // 2026-11-27: former llms.txt API body (backtick fragments).
  // 2026-09-28: /sellers の 5 面（src/app/sellers/**/page.tsx・src/components/site/sellers/SellersViews.tsx・
  // src/lib/sellers/fix-modes.ts）は断定語を使わずに書いたので検出が 0 件。床を 0 で書いても何も守らないので置かない。
  // 事実の主張は docs/claims.yaml に sellers_* として引用で登録してある（引用が面から消えたら「every registered quote」が赤）。
};
const TOTAL_DETECTION_FLOOR = 300;

/**
 * 床を必ず持たせる線。これ以上の断定を載せている面は、床の無いまま増やせない。
 *
 * 面ごとの床を手で選ぶと、選ばれなかった面が黙って落ちる余地が残る
 * （2026-09-19 レビュー W3: 床が 5 面しか無く、残り 135 面は合計の余白ぶん
 * まで無音で減れた）。`scripts/` で床を書き出す案もあったが、生成器は
 * 「現状に合わせて床を**下げる**」こともできてしまい、下がったことを人が
 * 見落とせば同じ穴になる。だから生成せず、**床を持つべき面を検査する**。
 * 新しく濃い面が増えたらこのテストが赤くなり、床を書くまで通らない。
 */
const FLOOR_REQUIRED_AT = 5;

test("every recorded floor points at a surface that is still scanned", () => {
  // 面が改名・削除されると、その床は誰にも当たらないまま残る（黙って保護が消える）。
  const surfaces = new Set(publicSurfaces());
  const stale = Object.keys(DETECTION_FLOOR).filter((k) => !surfaces.has(k)).sort();
  assert.deepEqual(stale, [], `DETECTION_FLOOR names surfaces that are no longer scanned:\n  ${stale.join("\n  ")}`);
});

test("the extractor does not go blind: per-surface detection counts hold their floor", () => {
  let total = 0;
  const shortfalls: string[] = [];
  const unprotected: string[] = [];
  for (const file of publicSurfaces()) {
    const n = extractAssertions(read(file), file).length;
    total += n;
    const floor = DETECTION_FLOOR[file];
    if (floor === undefined) {
      if (n >= FLOOR_REQUIRED_AT) unprotected.push(`${file}: ${n}`);
      continue;
    }
    if (n < floor) shortfalls.push(`${file}: ${n} < ${floor}`);
  }
  assert.deepEqual(
    shortfalls,
    [],
    `Detected assertions dropped below the recorded floor:\n  ${shortfalls.join("\n  ")}\n` +
      `Either the extractor went blind on part of a surface (fix it), or prose was deliberately\n` +
      `removed (lower the floor in the same commit, so the drop is visible in review).`,
  );
  assert.deepEqual(
    unprotected,
    [],
    `These surfaces carry ${FLOOR_REQUIRED_AT}+ assertions but have no floor, so the extractor\n` +
      `could go blind on them without anything failing. Add them to DETECTION_FLOOR:\n  ` +
      unprotected.join("\n  "),
  );
  assert.ok(
    total >= TOTAL_DETECTION_FLOOR,
    `total detected assertions ${total} < floor ${TOTAL_DETECTION_FLOOR}`,
  );
});

test("the registry cannot rot: every claim points at a surface that still exists", () => {
  const surfaces = new Set(publicSurfaces());
  for (const c of registry.claims) {
    assert.ok(surfaces.has(c.surface), `${c.id}: ${c.surface} is not a scanned public surface`);
  }
});
