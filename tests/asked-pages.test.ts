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
import { X402_PAYMENT_TIMEOUT_RETRY_PAGE, TIMEOUT_AUTHORIZATION_CHECK } from "@/lib/x402/x402-payment-timeout-retry-sections";
import { STILL_402 } from "@/lib/x402-errors/still-402";
import { TIMED_OUT } from "@/lib/x402-errors/index-columns";
import { AUTHORIZATION_CHECK } from "@/lib/x402-errors/commands";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const head2000 = (md: string) => md.slice(0, 2000);

const ASKED = [
  { md: () => renderCheckASellerMarkdown(), probe: CHECK_SELLER_PROBE_COMMAND },
  { md: () => renderStill402Head(), probe: AUTHORIZATION_CHECK },
  { md: () => renderClaudeCursorSpendingLimitMarkdown(), probe: WALLET_SETUP_COMMAND },
  { md: () => renderX402PaymentTimeoutRetryMarkdown(), probe: TIMEOUT_AUTHORIZATION_CHECK },
] as const;

function renderStill402Head(): string {
  return [`# ${STILL_402.title}`, ...STILL_402.lead, "```sh", AUTHORIZATION_CHECK, "```"].join("\n\n");
}

test("each asked page puts answer, command and checks in the first 2000 characters of .md", () => {
  for (const { md, probe } of ASKED) {
    const h = head2000(md());
    assert.ok(h.includes(probe.split("\n")[0]!), h.slice(0, 120));
    assert.match(h, /402|PAYMENT|authorization|setup|limit|retry/i);
  }
});

test("Claude/Cursor page uses the wallet doc for depth, not a duplicate wallet manual", () => {
  const p = CLAUDE_CURSOR_SPENDING_LIMIT_PAGE;
  assert.equal(p.h1, p.title);
  assert.match(p.lead[0]!, new RegExp(WALLET_SETUP_COMMAND.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(read("src/app/docs/wallet/page.tsx"), /claude-cursor-spending-limit/);
});

test("timeout page and errors index point at the dedicated retry page", () => {
  assert.equal(X402_PAYMENT_TIMEOUT_RETRY_PAGE.h1, X402_PAYMENT_TIMEOUT_RETRY_PAGE.title);
  assert.equal(TIMED_OUT.path, X402_PAYMENT_TIMEOUT_RETRY_PAGE.path);
  assert.ok(renderX402PaymentTimeoutRetryMarkdown().includes(TIMEOUT_AUTHORIZATION_CHECK));
  assert.ok(renderX402PaymentTimeoutRetryMarkdown().indexOf("after-pay") > renderX402PaymentTimeoutRetryMarkdown().indexOf(TIMEOUT_AUTHORIZATION_CHECK));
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