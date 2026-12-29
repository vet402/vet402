// 2026-12-14（監査 低8・N5）: 静的な公開面（openapi・listings・README 3 本・llms）は config を読めないので、
// 鍵なしの日の無料枠の数と 1 回の値段を直書きしている。その数が keyless-daily/config.ts と同じかを照合する。
// 値を変えたらここが落ち、直書きの全部を一緒に直すことになる。
// 監査4 低#3: 値段は本番では環境変数 X402_OVERAGE_PRICE_ATOMIC で変えられる（overagePriceAtomic）。この試験が照合するのは
// 既定値 OVERAGE_DEFAULT_PRICE_ATOMIC との一致だけで、環境変数で値段を変えたときの静的な面とのずれは防げない。
// 動的な面（402 の本文・特商法・/pricing・OG）は overagePriceAtomic から作るので、ずれるのは静的な面（下の FILES）だけ。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KEYLESS_DAILY_CHECK_LIMIT, KEYLESS_DAILY_MCP_LIMIT, OVERAGE_DEFAULT_PRICE_ATOMIC } from "@/lib/keyless-daily/config";

const FILES = [
  "docs/openapi.yaml",
  "data/listings/openapi.json",
  "public/llms-full-prose.txt",
];

// 2026-12-28: npm に出ている説明文は、枠を分ける前（全部合わせて 100 回）のまま。次の版を出す時に FILES へ戻す。
// それまでに本文だけ変わったら落ちて、この一覧の見直しを促す。
const PACKAGE_READMES_AT_OLD_LIMIT = ["packages/mcp-server/README.md", "packages/sdk/README.md", "packages/vet402/README.md"];
const OLD_LIMIT = 100;

// 日の無料枠を言う形。数の部分だけを取り出す。
const LIMIT_PATTERNS = [
  /the first ([\d,]+) calls per IP each UTC day/g,
  /the first ([\d,]+) decision and seller-check calls per IP each UTC day/g,
  /the same ([\d,]+) free calls per IP each UTC day/g,
];
/** /check のページと MCP の道具の枠を言う形。 */
const MCP_LIMIT_PATTERNS = [/free calls of the IP for the UTC day \((\d+), shared/g, /have a separate count of (\d+)/g];
const num = (s: string) => Number(s.replace(/,/g, ""));
// 上限を超えた 1 回の値段を言う形（x402 の条件の中）。
const PRICE_PATTERN = /\$(\d+\.\d+) in USDC on Base/g;

test("静的な公開面の日の無料枠の数と値段は keyless-daily/config.ts と同じ", () => {
  const price = (Number(OVERAGE_DEFAULT_PRICE_ATOMIC) / 1_000_000).toString();
  const perFile: string[] = [];
  let limits = 0;
  let prices = 0;
  for (const file of FILES) {
    const text = readFileSync(file, "utf8");
    let n = 0;
    for (const re of LIMIT_PATTERNS) {
      for (const m of text.matchAll(re)) {
        assert.equal(num(m[1]), KEYLESS_DAILY_CHECK_LIMIT, `${file}: "${m[0]}"`);
        n++;
      }
    }
    for (const re of MCP_LIMIT_PATTERNS) {
      for (const m of text.matchAll(re)) {
        assert.equal(num(m[1]), KEYLESS_DAILY_MCP_LIMIT, `${file}: "${m[0]}"`);
        n++;
      }
    }
    for (const m of text.matchAll(PRICE_PATTERN)) {
      assert.equal(m[1], price, `${file}: "${m[0]}"`);
      prices++;
    }
    assert.ok(n > 0, `${file} states the daily free limit`);
    limits += n;
    perFile.push(`${file.split("/").slice(-2).join("/")}=${n}`);
  }
  // 照合が空振りしていないこと（openapi の 4 か所を含む）。
  const yaml = readFileSync("docs/openapi.yaml", "utf8");
  const yamlHits = [...LIMIT_PATTERNS, ...MCP_LIMIT_PATTERNS].reduce((a, re) => a + [...yaml.matchAll(re)].length, 0);
  assert.ok(yamlHits >= 4, `openapi.yaml limit statements: ${yamlHits}`);
  assert.ok(prices >= 2, `price statements: ${prices}`);
  console.log(`#18 static numbers: limit=${KEYLESS_DAILY_CHECK_LIMIT}/${KEYLESS_DAILY_MCP_LIMIT} price=${price} statements=${limits} prices=${prices} (${perFile.join(" ")})`);
});

test("npm の説明文は次の版まで古い数のまま（変わったら FILES へ戻す）", () => {
  for (const file of PACKAGE_READMES_AT_OLD_LIMIT) {
    const text = readFileSync(file, "utf8");
    const hits = LIMIT_PATTERNS.flatMap((re) => [...text.matchAll(re)]);
    assert.ok(hits.length > 0, file);
    for (const m of hits) assert.equal(num(m[1]), OLD_LIMIT, `${file}: "${m[0]}"`);
  }
});
