// 2026-12-30: asked-pages answers (check-a-seller, still-402, timeout retry).
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sitemap from "@/app/sitemap";
import { renderCheckASellerMarkdown, renderX402PaymentTimeoutRetryMarkdown } from "@/lib/markdown/public-pages";
import { SITE_URL } from "@/lib/site-url";
import { CHECK_SELLER_PROBE_COMMAND_GET } from "@/lib/x402/check-a-seller-sections";
import { X402_PAYMENT_TIMEOUT_RETRY_PAGE } from "@/lib/x402/x402-payment-timeout-retry-sections";
import { renderStill402Markdown } from "@/lib/x402-errors/still-402";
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
  { md: () => renderCheckASellerMarkdown(), probe: CHECK_SELLER_PROBE_COMMAND_GET },
  { md: () => renderStill402Markdown(null), probe: AUTHORIZATION_STATE_HEAD_CURL },
  { md: () => renderX402PaymentTimeoutRetryMarkdown(), probe: AUTHORIZATION_STATE_HEAD_CURL },
] as const;

const AUTH_ASKED = ASKED.slice(1);

const PUBLIC_ASKED_SOURCES = [
  "src/lib/x402/check-a-seller-sections.ts",
  "src/lib/x402/x402-payment-timeout-retry-sections.ts",
  "src/lib/x402-errors/still-402.ts",
  "src/lib/x402/asked-pages-head.ts",
  "src/lib/markdown/public-pages.ts",
  "src/app/x402/check-a-seller/page.tsx",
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

test("the pasted lines never close the terminal and never send a half-filled payment", () => {
  for (const shown of [AUTHORIZATION_STATE_HEAD_CURL, AUTHORIZATION_STATE_HEAD_SAMPLE_SPENT, AUTHORIZATION_STATE_HEAD_CURL_UNUSED]) {
    assert.doesNotMatch(shown, /\bexit\b/);
  }
  for (const lines of [AUTHORIZATION_STATE_HEAD_CURL, AUTHORIZATION_STATE_HEAD_SAMPLE_SPENT.replace("PAYER=0xc9", "PAYER=0xzz")]) {
    const r = spawnSync("sh", { input: `curl() { echo SENT; }\n${lines}\necho ALIVE\n`, encoding: "utf8" });
    assert.match(r.stdout, /Fill in both[\s\S]*ALIVE/);
    assert.doesNotMatch(r.stdout, /SENT/);
  }
  const ok = spawnSync("sh", { input: `curl() { printf '%s\\n' "$@"; }\n${AUTHORIZATION_STATE_HEAD_SAMPLE_SPENT}\n`, encoding: "utf8" });
  assert.ok(ok.stdout.includes(authorizationStateCalldata(SAMPLE_PAYER, SAMPLE_NONCE)), ok.stdout);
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

test("timeout page and errors index point at the dedicated retry page", () => {
  assert.equal(X402_PAYMENT_TIMEOUT_RETRY_PAGE.h1, X402_PAYMENT_TIMEOUT_RETRY_PAGE.title);
  assert.equal(TIMED_OUT.path, X402_PAYMENT_TIMEOUT_RETRY_PAGE.path);
  const timeoutMd = renderX402PaymentTimeoutRetryMarkdown();
  assert.ok(timeoutMd.includes(AUTHORIZATION_STATE_HEAD_CURL));
  assert.ok(timeoutMd.indexOf("after-pay") > timeoutMd.indexOf("PAYER=0x"));
  const head = head1200(timeoutMd);
  assert.ok(head.includes("resend the same request"));
  assert.ok(head.includes("PAYMENT-SIGNATURE"));
});

test("the first 1200 characters hold the warning and the start of the check", () => {
  for (const head of AUTH_ASKED.map((p) => head1200(p.md()))) {
    assert.match(head, /Do not sign again|before you sign another one/);
    assert.match(head, /Permit2, Circle Gateway and Solana/);
    assert.ok(head.includes("PAYER=0x") && head.includes("curl -sS https://mainnet.base.org"));
  }
});

test("a used nonce is never told as a paid seller, and a new signature waits for EXPIRED UNUSED", () => {
  for (const md of AUTH_ASKED.map((p) => p.md())) {
    const row = (start: string) => md.split("\n").find((l) => l.startsWith(`| ${start}`)) ?? "";
    assert.match(row("Ends in 1"), /does not show that the seller was paid/);
    assert.match(row("Ends in 0, validBefore still ahead"), /Do not sign a new payment/);
    assert.match(row("Ends in 0, validBefore has passed"), /only after it says EXPIRED UNUSED/);
    assert.match(row("No result"), /Do not sign again/);
  }
});

test("new pages are in sitemap and llms.txt", async () => {
  const urls = (await sitemap()).map((e) => e.url);
  for (const path of [X402_PAYMENT_TIMEOUT_RETRY_PAGE.path]) {
    assert.ok(urls.includes(`${SITE_URL}${path}`), path);
  }
  const llms = read("public/llms.txt");
  assert.ok(llms.includes(`${SITE_URL}${X402_PAYMENT_TIMEOUT_RETRY_PAGE.path}.md`));
  assert.ok(read("public/llms.txt").length < 40_000);
});
