// 「鍵は要らない」と書いた公開の面の横に、鍵なしの 1 日の上限が書いてあること。数は keyless-daily/config.ts と同じ（2026-12-28）。
// 数えない口（find・resolve・diagnose・presign・読むだけの配布物）だけを言う文は対象にしない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { keylessDailyNote, keylessMcpDailyNote } from "@/lib/api/keyless-limits";
import { KEYLESS_DAILY_CHECK_LIMIT, KEYLESS_DAILY_CHECK_LIMIT_LABEL, KEYLESS_DAILY_MCP_LIMIT, MCP_TOOL_DAILY_NOTE } from "@/lib/keyless-daily/config";
import { TOOL_TEXT } from "@/lib/mcp/text";
import { isKeylessDailyCountableMcpTool } from "@/lib/keyless-daily/gate";

/** check と decision の枠。 */
const N = KEYLESS_DAILY_CHECK_LIMIT_LABEL;
/** /check のページと MCP の道具の枠。 */
const MCP_N = KEYLESS_DAILY_MCP_LIMIT;

/** 定数を読めない静的なファイル。上限を言う文の中の数を全部取り出して照合する。 */
const STATIC = [
  "README.md",
  "llms-install.md",
  "public/llms.txt",
  "public/llms-full-prose.txt",
  "docs/quickstart.md",
  "docs/mcp-setup.md",
  "examples/mcp/README.md",
  "examples/cloudflare-worker/README.md",
  "examples/stripe-mpp/README.md",
  "examples/x402-before-pay/README.md",
  "examples/nanocode-mpp-vet402-guard/README.md",
];
// packages/ の説明文は tests/keyless-daily-static-numbers-1214.test.ts が見る（次の版まで古い数）。
// "free calls" の形は MCP の道具の文、"calls" の形は check と decision の文。
const LIMIT = /the first ([\d,]+) (free )?calls per IP each UTC day/gi;

/** 定数から作る面。元のファイルに、上限の文を差し込む呼び出しがあること。 */
const FROM_CONSTANT: Record<string, RegExp> = {
  "src/app/check/page.tsx": /No key needed\.\{keylessDailyNote\(\)\}/,
  "src/app/watch/page.tsx": /\{keylessDailyNote\(\)\}/,
  "src/app/x402/refunds/page.tsx": /\{keylessDailyNote\(\)\}/,
  "src/app/x402/trust-score/page.tsx": /\{keylessDailyNote\(\)\}/,
  "src/app/docs/catalogs/page.tsx": /up to \{KEYLESS_DAILY_CHECK_LIMIT_LABEL\} checks per IP each UTC day/,
  "src/app/docs/safe-pay/page.tsx": /\$\{MCP_TOOL_DAILY_NOTE\}/,
  "src/app/erc-8004/page.tsx": /check_8004_agent<\/code>\.\{keylessMcpDailyNote\(\)\}/,
  "src/lib/markdown/public-pages.ts": /check_8004_agent\." \+ keylessMcpDailyNote\(\)/,
  "src/components/docs/ApiDocsRest.tsx": /\{MCP_TOOL_DAILY_NOTE\}[\s\S]*\{keylessDailyNote\(\)\}/,
  "src/components/site/faq-data.ts": /\$\{keylessDailyNote\(\)\}/,
  "src/lib/x402/aeo-faqs.ts": /needs no API key\.\$\{keylessDailyNote\(\)\}[\s\S]*needs no API key\." \+ keylessDailyNote\(\)[\s\S]*keylessMcpDailyNote\(\)[\s\S]*keylessMcpDailyNote\(\)/,
  "src/lib/x402/seller-reputation-sections.ts": /\$\{keylessDailyNote\(\)\}/,
  "src/lib/x402/agent-payment-safety-sections.ts": /nothing is paid\." \+ keylessDailyNote\(\)/,
  "src/lib/x402/check-a-seller-sections.ts": /\$\{keylessDailyNote\(\)\}/,
  "src/lib/for-types/content.ts": /needs no key\.\$\{keylessDailyNote\(\)\}/,
  "src/lib/connect/snippets.ts": /No key\." \+ keylessMcpDailyNote\(\)/,
  "src/lib/docs/mcp-install-tabs.ts": /needs no key\." \+ keylessDailyNote\(\)/,
  "src/lib/docs/quickstart-snippets.ts": /nothing is paid\." \+ keylessDailyNote\(\)/,
  "src/lib/docs/api-page-text.ts": /keylessDailyNote\(\)/,
  "src/lib/a2a/agent-card.ts": /\$\{keylessDailyNote\(\)\}/,
  "src/lib/x402/well-known.ts": /\$\{keylessDailyNote\(\)\}/,
};

test("static public files state the keyless daily limit with the number of the constant", () => {
  for (const file of STATIC) {
    const hits = [...readFileSync(file, "utf8").matchAll(LIMIT)];
    assert.ok(hits.length > 0, `${file} states the limit`);
    for (const m of hits) {
      assert.equal(Number(m[1].replace(/,/g, "")), m[2] ? KEYLESS_DAILY_MCP_LIMIT : KEYLESS_DAILY_CHECK_LIMIT, `${file}: ${m[0]}`);
    }
  }
});

test("pages take the limit from the constant and do not write the number", () => {
  for (const [file, re] of Object.entries(FROM_CONSTANT)) {
    const src = readFileSync(file, "utf8");
    assert.match(src, re, file);
    assert.doesNotMatch(src, new RegExp(`\\b(${N}|${KEYLESS_DAILY_CHECK_LIMIT}|${MCP_N}) (free )?(checks|calls|seller checks)\\b`), `${file} writes the limit by hand`);
  }
});

test("the notes carry the constant, and are empty while the daily limit is off", () => {
  const saved = process.env.KEYLESS_DAILY_X402;
  try {
    process.env.KEYLESS_DAILY_X402 = "1";
    assert.equal(keylessDailyNote(), ` Without a key, the first ${N} calls per IP each UTC day are free.`);
    assert.match(keylessMcpDailyNote(), new RegExp(`other than check_x402_seller count toward the first ${MCP_N} free calls`));
    delete process.env.KEYLESS_DAILY_X402;
    assert.equal(keylessDailyNote(), "");
    assert.equal(keylessMcpDailyNote(), "");
  } finally {
    if (saved === undefined) delete process.env.KEYLESS_DAILY_X402;
    else process.env.KEYLESS_DAILY_X402 = saved;
  }
});

test("each MCP tool description that says no key or no charge carries the limit, as the gate counts it", () => {
  for (const [name, text] of Object.entries(TOOL_TEXT)) {
    for (const description of [text.description, (text as { descriptionProtect?: string }).descriptionProtect]) {
      if (description === undefined) continue;
      const saysFree = /no API key|no charge|not charge/i.test(description);
      assert.equal(description.includes(MCP_TOOL_DAILY_NOTE), saysFree && isKeylessDailyCountableMcpTool(name), name);
      assert.ok(description.split(MCP_TOOL_DAILY_NOTE).length <= 2, `${name} states the limit once`);
    }
  }
  assert.match(TOOL_TEXT.check_x402_seller.description, /Its calls are not in the keyless count of the UTC day\./);
});
