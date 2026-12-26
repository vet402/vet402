// server-batch (2026-12-26): badge unread state, cron_failure body, halt symbols, copy.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  endpointReceiptBadge,
  endpointReceiptBadgeUnread,
  RECEIPT_BADGE_UNREAD_CACHE_CONTROL,
  renderReceiptBadgeSvg,
} from "@/lib/badge/receipt-badge";
import { unreadReceiptBadgeResponse } from "@/lib/badge/unread-badge-response";
import { CRON_FAILURE_SYMBOL, cronFailure } from "@/lib/cron/failure";
import { decideHalt } from "@/lib/observatory/kill-switch";
import { DIAGNOSE_ALLOW_DOC, publicEnglishFaults } from "@/lib/diagnose/copy";
import { VERDICT_DOCS } from "@/lib/decision/rules-text";
import { apiDocsPageText } from "./lib/api-docs-source";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

test("unread receipt badge: label, aria, grey ink, not 'not yet measured'", () => {
  const b = endpointReceiptBadgeUnread();
  assert.equal(b.label, "record unavailable");
  assert.equal(b.color, endpointReceiptBadge({ attemptCount: 0, settledCount: 0 }).color);
  assert.match(b.aria, /could not read this record just now/);
  assert.doesNotMatch(b.label, /not yet measured/i);
  assert.deepEqual(publicEnglishFaults(b.aria), []);
  assert.deepEqual(publicEnglishFaults(b.label), []);
});

test("unread badge HTTP response is 200 SVG with no-store", async () => {
  const res = unreadReceiptBadgeResponse();
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(res.headers.get("cache-control"), RECEIPT_BADGE_UNREAD_CACHE_CONTROL);
  const svg = await res.text();
  assert.match(svg, /record unavailable/);
  assert.ok(svg.includes(renderReceiptBadgeSvg(endpointReceiptBadgeUnread()).slice(0, 40)));
});

test("listing and endpoint badge routes use unread badge on read failure", () => {
  for (const rel of ["src/app/api/badge/listing/route.ts", "src/app/api/badge/endpoint/[id]/route.ts"]) {
    const src = read(rel);
    assert.match(src, /unreadReceiptBadgeResponse\(\)/, rel);
    assert.doesNotMatch(src, /catch[\s\S]{0,400}not yet measured/, rel);
  }
});

test("cronFailure returns cron_failed and never puts the raw error in JSON", async () => {
  const res = cronFailure("purge-logs", new Error("ECONNREFUSED secret_db"));
  assert.equal(res.status, 500);
  const body = (await res.json()) as { ok: boolean; error: string; job: string };
  assert.equal(body.ok, false);
  assert.equal(body.error, CRON_FAILURE_SYMBOL);
  assert.equal(body.job, "purge-logs");
  assert.doesNotMatch(JSON.stringify(body), /ECONNREFUSED|secret_db/);
});

test("cron route catch blocks do not stringify errors into JSON bodies", () => {
  const cronDir = "src/app/api/cron";
  const leaks: string[] = [];
  for (const name of readdirSync(join(ROOT, cronDir))) {
    const src = read(join(cronDir, name, "route.ts"));
    if (/error instanceof Error \? error\.message : String\(error\)/.test(src)) leaks.push(name);
  }
  assert.deepEqual(leaks, [], `raw error still in body: ${leaks.join(", ")}`);
});

test("halt_flag_unreadable is a fixed symbol with no driver text", () => {
  const v = decideHalt({ kind: "unreachable", detail: "ECONNREFUSED 127.0.0.1:5432" });
  assert.equal(v.halted, true);
  assert.equal(v.reason, "halt_flag_unreadable");
});

test("operator halt still carries the operator note", () => {
  const v = decideHalt({ kind: "row", enabled: true, reason: "suspicious payout" });
  assert.match(v.reason, /suspicious payout/);
});

test("diagnose ALLOW doc and openapi describe purchase record vs 402 read", () => {
  assert.equal(
    DIAGNOSE_ALLOW_DOC,
    "This verdict reads the 402 only. For the purchase record, use GET /api/v1/check.",
  );
  assert.deepEqual(publicEnglishFaults(DIAGNOSE_ALLOW_DOC), []);
  const openapi = read("docs/openapi.yaml");
  assert.match(openapi, /ALLOW reads the 402 only/);
  assert.match(openapi, /GET \/api\/v1\/check/);
});

test("WARN verdict doc mentions request middleware and facilitator wrapper", () => {
  assert.match(VERDICT_DOCS.WARN, /request middleware refuse a WARN unless you opt out/);
  assert.match(VERDICT_DOCS.WARN, /facilitator wrapper lets it through/);
  assert.deepEqual(publicEnglishFaults(VERDICT_DOCS.WARN), []);
});

test("ApiDocsRest middleware section mentions facilitator wrapper", () => {
  const docs = apiDocsPageText();
  assert.match(docs, /facilitator wrapper is separate/);
  assert.match(docs, /refuses only a BLOCK/);
});