// audit3-docs (2026-12-27): docs and copy match implementation constants.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { EXPORT_CONCURRENCY_NOTE } from "@/lib/api/export-guard";
import { keylessDecisionPerMinute } from "@/lib/api/keyless-limits";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { MAX_KEYS_PER_OWNER } from "@/lib/db/api-keys";
import { apiDocEndpoints } from "@/lib/docs/api-endpoints-data";
import { MCP_DOCS_INTRO } from "@/lib/docs/mcp-page-text";
import { PAY_FUNCTION } from "@/lib/docs/safe-pay-page-text";
import { KEYLESS_DAILY_FREE_LIMIT, keylessDailyEnabled } from "@/lib/keyless-daily/config";
import { AGENT_PAYMENT_SAFETY_PAGE } from "@/lib/x402/agent-payment-safety-sections";
import { GET as signupGet } from "@/app/api/signup/route";

function endpointNote(path: string): string {
  const row = apiDocEndpoints().find((e) => e.path === path || e.path.startsWith(path));
  assert.ok(row, path);
  return typeof row.note === "string" ? row.note : "";
}

test("CSV export notes mention one-at-a-time export_busy", () => {
  for (const path of [
    "/api/v1/observatory/l0/export.csv",
    "/api/v1/sellers/export.csv",
    "/api/v1/observatory/export.csv",
    "/api/v1/observatory/delivery.csv",
  ]) {
    const note = endpointNote(path);
    assert.ok(note.includes(EXPORT_CONCURRENCY_NOTE), path);
  }
});

test("MCP docs intro: no payment signing; keyless daily cap", () => {
  assert.doesNotMatch(MCP_DOCS_INTRO, /costs nothing to call/i);
  assert.match(MCP_DOCS_INTRO, /does not sign payments/);
  assert.match(MCP_DOCS_INTRO, new RegExp(String(KEYLESS_DAILY_FREE_LIMIT)));
  assert.match(MCP_DOCS_INTRO, /check_x402_seller/);
});

test("agent-payment-safety record section mentions per-minute and daily cap when enabled", () => {
  const body = AGENT_PAYMENT_SAFETY_PAGE.sections.record.body;
  assert.match(body, /requests a minute per IP/);
  if (keylessDailyEnabled()) {
    assert.match(body, new RegExp(String(KEYLESS_DAILY_FREE_LIMIT)));
  }
});

test("10/min in docs matches code limits where still 10", () => {
  const n = keylessDecisionPerMinute();
  assert.equal(n, 60);
  const openapi = readFileSync("docs/openapi.yaml", "utf8");
  const contributions = openapi.slice(
    openapi.indexOf("  /api/v1/observatory/contributions:"),
    openapi.indexOf("  /api/v1/observatory/corrections:"),
  );
  assert.match(contributions, /10\/min/);
  const decision = openapi.slice(
    openapi.indexOf("  /api/v1/resources/{resourceId}/decision:"),
    openapi.indexOf("  /api/v1/census/summary:"),
  );
  assert.match(decision, /60\/min/);
  assert.doesNotMatch(decision, /per-IP window of 10\/min[^/]/);
  const rwa = openapi.slice(
    openapi.indexOf("  /api/v1/rwa/facts/{address}:"),
    openapi.indexOf("  /api/v1/rwa/paid/facts/{address}:"),
  );
  assert.match(rwa, /10\/min/);
  const mcpSetup = readFileSync("docs/mcp-setup.md", "utf8");
  assert.match(mcpSetup, /60\/min per IP/);
  assert.doesNotMatch(mcpSetup, /10\/min per IP/);
});

test("PENTEST_SCOPE free quota and cron defs match BILLING_PLANS and vercel.json", () => {
  const pentest = readFileSync("docs/PENTEST_SCOPE.md", "utf8");
  assert.match(pentest, new RegExp(`free ${BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US").replace(/,/g, "[, ]?")}`));
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string }[] };
  const unique = new Set(vercel.crons.map((c) => c.path));
  assert.match(pentest, new RegExp(`${unique.size} route`));
  assert.match(pentest, new RegExp(`${vercel.crons.length} schedule`));
});

test("GET /api/signup lists only the plan signup creates", async () => {
  const res = await signupGet();
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).plans, ["free"]);
});

test("safe-pay PAY_FUNCTION sample uses idempotencyKey and paymentJournal", () => {
  assert.match(PAY_FUNCTION, /createFilePaymentJournal/);
  assert.match(PAY_FUNCTION, /idempotencyKey/);
  assert.match(PAY_FUNCTION, /paymentJournal/);
});

test("GET /api/v1/check docs: invalid key is keyless for block list; x-vet402-key invalid", () => {
  const note = endpointNote("/api/v1/check?url=");
  assert.match(note, /invalid Bearer key is treated as keyless/);
  assert.match(note, /block list does not apply/);
  assert.match(note, /x-vet402-key: invalid/);
});

test("home inline body links use 44px bodyLink at narrow widths", () => {
  const css = readFileSync("src/app/home-lp.module.css", "utf8");
  assert.match(css, /\.bodyLink\s*\{[^}]*min-height:\s*44px/);
  const page = readFileSync("src/app/page.tsx", "utf8");
  assert.ok(page.includes("Public record") && page.includes("bodyLink"));
  assert.ok(page.includes("get an email") && page.includes("bodyLink"));
  const tryJob = readFileSync("src/components/site/home/HomeTryJob.tsx", "utf8");
  assert.match(tryJob, /See the record/);
  assert.match(tryJob, /bodyLink/);
  assert.match(css, /\.statusLink\s*\{[^}]*min-height:\s*44px/);
});

test("api-keys type comment states insert only below MAX_KEYS_PER_OWNER", () => {
  const src = readFileSync("src/lib/db/api-keys.ts", "utf8");
  assert.match(src, new RegExp(`MAX_KEYS_PER_OWNER 未満`));
  assert.equal(MAX_KEYS_PER_OWNER, 10);
});