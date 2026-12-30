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
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL, KEYLESS_DAILY_MCP_LIMIT, keylessDailyEnabled } from "@/lib/keyless-daily/config";
import { AGENT_PAYMENT_SAFETY_PAGE } from "@/lib/x402/agent-payment-safety-sections";
import type { createFilePaymentJournal, safePay } from "@vet402/sdk";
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
  assert.match(MCP_DOCS_INTRO, new RegExp(`the first ${KEYLESS_DAILY_MCP_LIMIT} free calls`));
  assert.match(MCP_DOCS_INTRO, new RegExp(`their own ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} free calls`));
  assert.match(MCP_DOCS_INTRO, /check_x402_seller/);
  assert.match(MCP_DOCS_INTRO, /need an API key/);
});

test("agent-payment-safety record section mentions per-minute and daily cap when enabled", () => {
  const body = AGENT_PAYMENT_SAFETY_PAGE.sections.record.body;
  assert.match(body, /requests a minute per IP/);
  if (keylessDailyEnabled()) {
    assert.match(body, new RegExp(KEYLESS_DAILY_CHECK_LIMIT_LABEL));
    assert.match(body, /USDC on Base/);
    assert.match(body, /need an API key/);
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
  assert.match(decision, new RegExp(`${n}/min`));
  // The history note says what the limit was before 2026-11-15.
  assert.doesNotMatch(decision, /10\/min(?! before)/);
  for (const file of ["examples/ethonline-2026-demo/src/render.ts", "examples/ethonline-2026-demo/src/run.ts"]) {
    const text = readFileSync(file, "utf8");
    assert.match(text, new RegExp(`keyless: ${n}/min per IP|key-less \\(${n}/min per IP\\)`), file);
    assert.doesNotMatch(text, /10\/min/, file);
  }
  const rwa = openapi.slice(
    openapi.indexOf("  /api/v1/rwa/facts/{address}:"),
    openapi.indexOf("  /api/v1/rwa/paid/facts/{address}:"),
  );
  assert.match(rwa, /10\/min/);
  const mcpSetup = readFileSync("docs/mcp-setup.md", "utf8");
  assert.match(mcpSetup, new RegExp(`${n}/min per IP`));
  assert.doesNotMatch(mcpSetup, /10\/min per IP/);
});

test("PENTEST_SCOPE free quota and cron defs match BILLING_PLANS and vercel.json", () => {
  const pentest = readFileSync("docs/PENTEST_SCOPE.md", "utf8");
  assert.match(pentest, new RegExp(`free ${BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US").replace(/,/g, "[, ]?")}`));
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string }[] };
  const unique = new Set(vercel.crons.map((c) => c.path));
  assert.match(pentest, new RegExp(`\\b${unique.size} route\\s+handlers\\b`));
  assert.match(pentest, new RegExp(`\\b${vercel.crons.length} scheduled invocations\\b`));
  assert.match(pentest, new RegExp(`\\b${vercel.crons.length} schedules\\b`));
});

test("GET /api/signup lists only the plan signup creates", async () => {
  const res = await signupGet();
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).plans, ["free"]);
});

// The sample's option names are checked against the SDK types by tsc.
type SafePayOptions = NonNullable<Parameters<typeof safePay>[2]>;
const sampleOptions = (journal: ReturnType<typeof createFilePaymentJournal>): Pick<SafePayOptions, "idempotencyKey" | "paymentJournal"> => ({
  idempotencyKey: "job-1",
  paymentJournal: journal,
});

test("safe-pay PAY_FUNCTION sample uses idempotencyKey and paymentJournal", () => {
  assert.equal(typeof sampleOptions, "function");
  assert.match(PAY_FUNCTION, /createFilePaymentJournal/);
  assert.match(PAY_FUNCTION, /idempotencyKey/);
  assert.match(PAY_FUNCTION, /paymentJournal/);
});

test("GET /api/v1/check docs: invalid key is keyless for block list; x-vet402-key invalid", () => {
  const note = endpointNote("/api/v1/check?url=");
  assert.match(note, /invalid Bearer key is treated as keyless/);
  assert.match(note, /block list does not apply/);
  assert.match(note, /x-vet402-key: invalid/);
  assert.doesNotMatch(note, /key was ignored/);
  const openapi = readFileSync("docs/openapi.yaml", "utf8");
  const from = openapi.indexOf("  /api/v1/check:");
  const check = openapi.slice(from, openapi.indexOf("\n  /api/", from + 1));
  assert.match(check, /invalid Bearer key is treated as keyless/);
  assert.match(check, /block list does not apply/);
  assert.match(check, /x-vet402-key: invalid/);
});

test("home inline body links use 44px bodyLink at narrow widths", () => {
  const css = readFileSync("src/app/home-lp.module.css", "utf8");
  assert.match(css, /\.bodyLink::after,\s*\.statusLink::after\s*\{[^}]*inset:\s*-15px 0/);
  const page = readFileSync("src/app/page.tsx", "utf8");
  for (const words of ["Public record", "CC BY 4\\.0", "get an email"]) assert.match(page, new RegExp(`className=\\{s\\.bodyLink\\}>\\s*${words}`), words);
  const tryJob = readFileSync("src/components/site/home/HomeTryJob.tsx", "utf8");
  assert.match(tryJob, /className=\{s\.bodyLink\}>\s*See the record/);
});

test("api-keys type comment states insert only below MAX_KEYS_PER_OWNER", () => {
  const src = readFileSync("src/lib/db/api-keys.ts", "utf8");
  assert.match(src, new RegExp(`MAX_KEYS_PER_OWNER 未満`));
  assert.equal(MAX_KEYS_PER_OWNER, 10);
});

test("the seller check guide gives the daily free count while the daily limit is on", async () => {
  // 2026-12-28: the guide, llms.txt, /index.md and /docs/sdk.md share this one sentence.
  const { freeRangeSentence } = await import("@/lib/api/keyless-limits");
  assert.match(readFileSync("src/app/x402/check-a-seller/page.tsx", "utf8"), /CHECK_SELLER_SECTIONS\.checkByUrl\.body/);
  assert.match(readFileSync("src/lib/x402/check-a-seller-sections.ts", "utf8"), /\$\{freeRangeSentence\(\)\}/);
  const before = process.env.KEYLESS_DAILY_X402;
  try {
    process.env.KEYLESS_DAILY_X402 = "1";
    assert.match(freeRangeSentence(), new RegExp(`first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} calls per IP each UTC day`));
    delete process.env.KEYLESS_DAILY_X402;
    assert.doesNotMatch(freeRangeSentence(), /each UTC day|per-day/);
  } finally {
    if (before === undefined) delete process.env.KEYLESS_DAILY_X402;
    else process.env.KEYLESS_DAILY_X402 = before;
  }
});
