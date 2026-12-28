// 2026-11-29 AI citation check: the one question with no vet402 answer page
// ("how to protect an AI agent from paying a bad x402 endpoint") gets /x402/agent-payment-safety.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sitemap from "@/app/sitemap";
import { apiDocEndpoints } from "@/lib/docs/api-endpoints-data";
import { SITE_URL } from "@/lib/site-url";
import { agentPaymentSafetyFaq } from "@/lib/x402/aeo-faqs";
import { renderAgentPaymentSafetyMarkdown } from "@/lib/markdown/public-pages";
import { AGENT_PAYMENT_SAFETY_PAGE } from "@/lib/x402/agent-payment-safety-sections";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/** Public prose of the page: lead, section titles and bodies, FAQ. Code samples are excluded. */
function prose(): string[] {
  const p = AGENT_PAYMENT_SAFETY_PAGE;
  const parts: string[] = [p.h1, p.title, p.description, ...p.lead];
  for (const sec of Object.values(p.sections)) parts.push(sec.title, sec.body);
  for (const f of agentPaymentSafetyFaq()) parts.push(f.question, f.answer);
  return parts;
}

test("agent payment safety prose has no we, semicolons, dashes, or revenue", () => {
  for (const t of prose()) {
    assert.equal(/\b(we|our|us)\b/i.test(t), false, t);
    assert.equal(/[;—–]/.test(t), false, t);
    assert.equal(/,\s+not\b/.test(t), false, t);
    assert.doesNotMatch(t, /\brevenue\b|\bMRR\b/i, t);
  }
});

test("the exit codes the page states match the CLI", () => {
  const cli = AGENT_PAYMENT_SAFETY_PAGE.sections.cli.body;
  assert.match(cli, /exits 0 for ALLOW, 1 for BLOCK, 2 for WARN or UNKNOWN, and 3/);
  // Read the CLI source (importing it pulls the SDK build, which tests/*.test.ts does not build).
  const src = read("packages/vet402/src/cli.ts");
  assert.match(src, /Exit code: 0 ALLOW, 1 BLOCK, 2 WARN or UNKNOWN, 3 usage or network error/);
  assert.match(src, /recommendation === "ALLOW"\) return 0/);
  assert.match(src, /recommendation === "BLOCK"\) return 1/);
  assert.match(src, /return 2;/);
});

test("the presign reason codes the page names are ones the presign route documents", () => {
  // 一覧は定数から組むので、書き出した後の docs の文で見る。
  const api = String(apiDocEndpoints().find((e) => e.path === "/api/v1/check/presign")!.note);
  for (const code of ["payee_mismatch", "price_above_declared", "chain_or_asset_mismatch"]) {
    assert.ok(AGENT_PAYMENT_SAFETY_PAGE.sections.presign.body.includes(code));
    assert.ok(api.includes(code), code);
  }
  assert.match(api, /does not store the 402 body or the URL/);
});

test("markdown carries every section of the HTML page", () => {
  const md = renderAgentPaymentSafetyMarkdown();
  for (const sec of Object.values(AGENT_PAYMENT_SAFETY_PAGE.sections)) {
    assert.ok(md.includes(sec.title), sec.title);
    assert.ok(md.includes(sec.body), sec.title);
  }
  assert.ok(md.includes(`${SITE_URL}/x402/agent-payment-safety`));
});

test("page is in the sitemap, llms.txt, the footer, and the x402 hub", async () => {
  const urls = (await sitemap()).map((e) => e.url);
  assert.ok(urls.includes(`${SITE_URL}/x402/agent-payment-safety`));
  const llms = read("public/llms.txt");
  assert.ok(llms.includes("https://vet402.com/x402/agent-payment-safety)"));
  assert.ok(llms.includes("https://vet402.com/x402/agent-payment-safety.md"));
  assert.ok(read("src/components/site/SiteFooter.tsx").includes('href: "/x402/agent-payment-safety"'));
  assert.ok(read("src/app/x402/page.tsx").includes('href="/x402/agent-payment-safety"'));
});
