// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/funnel-events-privacy.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FUNNEL_EVENT_RETENTION_DAYS } from "@/lib/cron/log-retention";

test("privacy page: funnel_events collection and retention match implementation", () => {
  const impl = readFileSync(new URL("../src/lib/kpi/funnel-events.ts", import.meta.url), "utf8");
  assert.match(impl, /createHmac\("sha256"/);
  assert.match(impl, /funnelProductionRuntime/);

  const privacy = readFileSync(new URL("../src/app/legal/privacy/page.tsx", import.meta.url), "utf8");
  const start = privacy.indexOf("MCP tool funnel events");
  assert.ok(start >= 0);
  const li = privacy
    .slice(privacy.lastIndexOf("<li>", start), privacy.indexOf("</li>", start))
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, " ");
  assert.match(li, /funnel_events/);
  assert.match(li, /check_x402_seller/);
  assert.match(li, /find_x402_sellers/);
  assert.match(li, /safe_pay_plan/);
  assert.match(li, /caller_hash/);
  assert.match(li, /HMAC-SHA256/);
  assert.match(li, /Mcp-Session-Id/);
  assert.match(li, /FUNNEL_EVENT_RETENTION_DAYS\.toString\(\)/);
  assert.equal(FUNNEL_EVENT_RETENTION_DAYS, 35);
  assert.doesNotMatch(li, /\b(we|our|us)\b/i);
  assert.doesNotMatch(li, /[;—–]/);

  const retentionStart = privacy.indexOf("MCP tool funnel event rows");
  assert.ok(retentionStart >= 0);
  const retention = privacy
    .slice(retentionStart, privacy.indexOf("</p>", retentionStart))
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, " ");
  assert.match(retention, /including the rows for connection steps/);
  assert.match(retention, /older than 35\s+UTC days/);
  assert.doesNotMatch(retention, /\b(we|our|us)\b/i);
});