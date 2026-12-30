// 2026-12-30: four asked-pages answers (check-a-seller, still-402, Claude/Cursor limit, timeout retry).
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sitemap from "@/app/sitemap";
import { renderCheckASellerMarkdown, renderClaudeCursorSpendingLimitMarkdown, renderX402PaymentTimeoutRetryMarkdown } from "@/lib/markdown/public-pages";
import { WALLET_SETUP_COMMAND } from "@/lib/docs/wallet-page-text";
import { SITE_URL } from "@/lib/site-url";
import { CHECK_SELLER_PROBE_COMMAND } from "@/lib/x402/check-a-seller-sections";
import { CLAUDE_CURSOR_SPENDING_LIMIT_PAGE } from "@/lib/x402/claude-cursor-spending-limit-sections";
import { X402_PAYMENT_TIMEOUT_RETRY_PAGE } from "@/lib/x402/x402-payment-timeout-retry-sections";
import { renderStill402Markdown, STILL_402 } from "@/lib/x402-errors/still-402";
import { TIMED_OUT } from "@/lib/x402-errors/index-columns";
import {
  AUTHORIZATION_STATE_HEAD_CURL,
  AUTHORIZATION_STATE_HEAD_CURL_UNUSED,
  AUTHORIZATION_STATE_HEAD_SAMPLE_SPENT,
  SAMPLE_PAYMENT,
  SAMPLE_PAYER,
  SAMPLE_NONCE,
  SAMPLE_UNUSED_NONCE,
  authorizationStateCalldata,
  authorizationStateHeadData,
} from "@/lib/x402-errors/commands";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const head1200 = (md: string) => md.slice(0, 1200);

const ASKED = [
  { md: () => renderCheckASellerMarkdown(), probe: CHECK_SELLER_PROBE_COMMAND },
  { md: () => renderStill402Markdown(null), probe: AUTHORIZATION_STATE_HEAD_CURL },
  { md: () => renderClaudeCursorSpendingLimitMarkdown(), probe: WALLET_SETUP_COMMAND },
  { md: () => renderX402PaymentTimeoutRetryMarkdown(), probe: AUTHORIZATION_STATE_HEAD_CURL },
] as const;

const PUBLIC_ASKED_SOURCES = [
  "src/lib/x402/check-a-seller-sections.ts",
  "src/lib/x402/claude-cursor-spending-limit-sections.ts",
  "src/lib/x402/x402-payment-timeout-retry-sections.ts",
  "src/lib/x402-errors/still-402.ts",
  "src/lib/x402/asked-pages-head.ts",
  "src/lib/markdown/public-pages.ts",
  "src/app/x402/check-a-seller/page.tsx",
  "src/app/x402/claude-cursor-spending-limit/page.tsx",
  "src/app/x402/x402-payment-timed-out-retry/page.tsx",
  "src/app/errors/x402-keeps-returning-402-after-payment/page.tsx",
];

test("authorization head shell builds the same data as SAMPLE_PAYMENT payer and nonce", () => {
  const { from, nonce } = (
    JSON.parse(Buffer.from(SAMPLE_PAYMENT, "base64").toString()) as {
      payload: { authorization: { from: string; nonce: string } };
    }
  ).payload.authorization;
  const built = authorizationStateCalldata(from, nonce);
  assert.equal(authorizationStateHeadData(SAMPLE_PAYER, SAMPLE_NONCE), built);
  assert.equal(authorizationStateHeadData(SAMPLE_PAYER, SAMPLE_UNUSED_NONCE), authorizationStateCalldata(SAMPLE_PAYER, SAMPLE_UNUSED_NONCE));
  assert.notEqual(authorizationStateHeadData(SAMPLE_PAYER, SAMPLE_NONCE), authorizationStateHeadData(SAMPLE_PAYER, SAMPLE_UNUSED_NONCE));
  assert.equal(authorizationStateHeadData("0xshort", SAMPLE_NONCE), null);
  assert.equal(authorizationStateHeadData(SAMPLE_PAYER, "0xshort"), null);
  assert.ok(AUTHORIZATION_STATE_HEAD_CURL.startsWith("PAYER=0x"));
  assert.ok(AUTHORIZATION_STATE_HEAD_SAMPLE_SPENT.includes(SAMPLE_PAYER));
  assert.ok(AUTHORIZATION_STATE_HEAD_CURL_UNUSED.includes(SAMPLE_UNUSED_NONCE));
  for (const f of PUBLIC_ASKED_SOURCES) {
    assert.doesNotMatch(read(f), /0xe94a0102[0-9a-f]{128}/, f);
  }
});

test("each asked page puts answer, command and result table in the first 1200 characters of .md", () => {
  for (const { md, probe } of ASKED) {
    const h = head1200(md());
    assert.ok(h.includes(probe.split("\n")[0]!), h.slice(0, 120));
    assert.match(h, /\| .+ \| .+ \|/);
    assert.match(h, /402|PAYMENT|authorization|setup|limit|retry/i);
  }
});

test("public asked pages do not name kizuna-pages in commands", () => {
  for (const f of PUBLIC_ASKED_SOURCES) {
    assert.doesNotMatch(read(f), /kizuna-pages/, f);
  }
});

test("Claude/Cursor page uses the wallet doc for depth, not a duplicate wallet manual", () => {
  const p = CLAUDE_CURSOR_SPENDING_LIMIT_PAGE;
  assert.equal(p.h1, p.title);
  assert.match(read("src/lib/x402/asked-pages-head.ts"), /CLAUDE_CURSOR_SETUP_TABLE_ROWS/);
  assert.match(p.sections.run.body, /Send USDC on the Base network/);
  assert.doesNotMatch(read("src/app/docs/wallet/page.tsx"), /claude-cursor-spending-limit/);
});

test("timeout page and errors index point at the dedicated retry page", () => {
  assert.equal(X402_PAYMENT_TIMEOUT_RETRY_PAGE.h1, X402_PAYMENT_TIMEOUT_RETRY_PAGE.title);
  assert.equal(TIMED_OUT.path, X402_PAYMENT_TIMEOUT_RETRY_PAGE.path);
  const timeoutMd = renderX402PaymentTimeoutRetryMarkdown();
  assert.ok(timeoutMd.includes(AUTHORIZATION_STATE_HEAD_CURL));
  assert.ok(timeoutMd.indexOf("after-pay") > timeoutMd.indexOf("PAYER=0x"));
  const head = head1200(timeoutMd);
  assert.ok(head.includes("Resend the same request"));
  assert.ok(head.includes("PAYMENT-SIGNATURE"));
});

test("timeout head stays within 1200 characters", () => {
  assert.ok(head1200(renderX402PaymentTimeoutRetryMarkdown()).length <= 1200);
});

test("new pages are in sitemap and llms.txt", async () => {
  const urls = (await sitemap()).map((e) => e.url);
  for (const path of [CLAUDE_CURSOR_SPENDING_LIMIT_PAGE.path, X402_PAYMENT_TIMEOUT_RETRY_PAGE.path]) {
    assert.ok(urls.includes(`${SITE_URL}${path}`), path);
  }
  const llms = read("public/llms.txt");
  assert.ok(llms.includes(`${SITE_URL}${CLAUDE_CURSOR_SPENDING_LIMIT_PAGE.path}.md`));
  assert.ok(llms.includes(`${SITE_URL}${X402_PAYMENT_TIMEOUT_RETRY_PAGE.path}.md`));
  assert.ok(read("public/llms.txt").length < 40_000);
});