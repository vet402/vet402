import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PgDialect } from "drizzle-orm/pg-core";
import { TrackRecordBody } from "@/components/site/TrackRecordBody";
import { deliveredPredicate, inconclusiveSettledPredicate, notPayerUnfundedPredicate, settledResultUnseenPredicate } from "@/lib/observatory/delivery";
import {
  buildTrackRecord,
  freshTrackRecord,
  mdSafeUrl,
  readTrackRecord,
  renderTrackRecordMarkdown,
  TRACK_RECORD_SENT_STATUSES,
  TRACK_RECORD_WAITING_STATUSES,
  trackRecordApiBody,
  trackRecordCountNotes,
  trackRecordRows,
  trackRecordSql,
  trackRecordVoteRows,
  type TrackRecordRaw,
} from "@/lib/observatory/track-record";
import { PAID_ATTEMPT_STATUSES } from "@/lib/observatory/l1-public-aggregate";
import { HTTP_402_STAGE_STATUSES, SETTLE_CLAIMED_STATUSES, SIGNED_LEDGER_STATUSES } from "@/lib/observatory/purchase-stage";
import * as copy from "@/lib/observatory/track-record-copy";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const RAW: TrackRecordRaw = {
  groups: [
    { grp: "after_content", payments: 2500, came_back: 2499, unconfirmed: 6, unsettled: 1, not_delivered: 0, held: 0, result_unseen: 0, median_days: 30.07, urls: 1202, url_pct: 99.97, hosts: 742, host_pct: 94.87 },
    { grp: "after_no_content", payments: 521, came_back: 104, unconfirmed: 0, unsettled: 316, not_delivered: 4, held: 88, result_unseen: 9, median_days: 7.72, urls: 438, url_pct: 23.21, hosts: 29, host_pct: 38.51 },
    { grp: "none", payments: 5676, came_back: 4503, unconfirmed: 37, unsettled: 918, not_delivered: 15, held: 173, result_unseen: 67, median_days: null, urls: 4837, url_pct: 77.12, hosts: 2478, host_pct: 79.13 },
  ],
  left_out: { stopped: 924, waiting: 1, unfunded: 3 },
  misses: [
    { endpoint_id: "00000000-0000-4000-8000-000000000001", prev_endpoint_id: "00000000-0000-4000-8000-000000000001", url: "https://s.example/a`|b", network: "eip155:8453", prev_at: "2026-12-01T00:00:00+00:00", prev_outcome: "delivered", at: "2026-12-20T01:02:03.456+00:00", outcome: "not_delivered", failed_http: 502, refund_tx: "0xabc" },
    { endpoint_id: "00000000-0000-4000-8000-000000000002", prev_endpoint_id: "00000000-0000-4000-8000-000000000003", url: "https://t.example/c", network: "eip155:8453", prev_at: "2026-12-02T00:00:00+00:00", prev_outcome: "not_delivered", at: "2026-12-19T00:00:00+00:00", outcome: "delivered", failed_http: 500, refund_tx: null },
  ],
};
const record = buildTrackRecord(RAW, "2026-10-29T00:00:00Z", "2026-12-28T00:00:00Z");
const html = renderToStaticMarkup(createElement(TrackRecordBody, { record })).replaceAll("&#x27;", "'");
const md = renderTrackRecordMarkdown(record);

test("the first line gives both shares, the counts and the dates, and the scope follows it, on the page, in Markdown and in JSON", () => {
  const answer =
    "From 2026-10-29 to 2026-12-28 UTC, when vet402 sent a payment to an x402 URL, the content came back 2,499 of 2,500 times (99.9%) where its previous payment there had brought the content back, and 4,503 of 5,676 times (79.3%) where no earlier vet402 payment is counted at the same URL, method and chain.";
  assert.equal(trackRecordApiBody(record).answer, answer);
  assert.equal(trackRecordApiBody(record).scope, copy.TRACK_RECORD_SCOPE);
  assert.deepEqual(md.split("\n").filter(Boolean).slice(1, 3), [answer, copy.TRACK_RECORD_SCOPE]);
  const ps = /<\/h1><p[^>]*>(.*?)<\/p><p[^>]*>(.*?)<\/p>/.exec(html);
  assert.deepEqual([ps?.[1], ps?.[2]], [answer, copy.TRACK_RECORD_SCOPE]);
});

test("a share with a miss in it is not rounded up to 100.0%, and a share over fewer than 30 is not shown", () => {
  assert.equal(record.afterContentCameBack.contentCameBackPct, 99.9);
  assert.equal(record.afterContentCameBack.onePerUrl.meanContentCameBackPct, 99.9);
  assert.equal(record.afterNoContent.onePerSellerHost.meanContentCameBackPct, null);
  assert.equal(trackRecordVoteRows(record)[1]![4], "too few to rate");
  const few = (payments: number, came_back: number) =>
    buildTrackRecord({ ...RAW, groups: [{ ...RAW.groups[0]!, payments, came_back }] }, record.since, record.retrievedAt);
  assert.equal(few(29, 28).afterContentCameBack.contentCameBackPct, null);
  assert.match(few(29, 28).answer, /came back 28 of 29 times where its previous/);
  assert.equal(few(30, 30).afterContentCameBack.contentCameBackPct, 100);
});

test("the notes under the table name what is inside the columns and what was left out", () => {
  const notes = trackRecordCountNotes(record);
  assert.match(notes[0]!, /includes 43 answers with content/);
  assert.match(notes[1]!, /is 261 HTTP 4xx answers after payment and 76 results/);
  assert.match(notes[2]!, /924 attempts that ended before vet402 sent a payment, 1 waiting for a result, and 3 sent while/);
  for (const n of notes) assert.ok(md.includes(`- ${n}`) && html.includes(`<li>${n}</li>`), n);
});

test("every status in the ledger's lists is sent, waiting or stopped before payment, in one place", () => {
  const sent: readonly string[] = TRACK_RECORD_SENT_STATUSES;
  const waiting: readonly string[] = TRACK_RECORD_WAITING_STATUSES;
  for (const s of [...PAID_ATTEMPT_STATUSES, ...SIGNED_LEDGER_STATUSES, ...SETTLE_CLAIMED_STATUSES])
    assert.equal(Number(sent.includes(s)) + Number(waiting.includes(s)), 1, s);
  for (const s of HTTP_402_STAGE_STATUSES) assert.ok(!sent.includes(s) && !waiting.includes(s), s);
});

test("page and Markdown print the same rows, and the rows carry the JSON's numbers", () => {
  for (const row of [...trackRecordRows(record), ...trackRecordVoteRows(record)]) {
    assert.ok(md.includes(`| ${row.join(" | ")} |`), row.join(","));
    const cells = [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map((m) => [...m[1]!.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((c) => c[1]));
    assert.ok(cells.some((c) => c.join("|") === row.join("|")), `page row ${row.join(",")}`);
  }
  const g = trackRecordApiBody(record).afterContentCameBack;
  assert.deepEqual(trackRecordRows(record)[0]!.slice(1, 4), [g.paymentsSent.toLocaleString("en-US"), g.contentCameBack.toLocaleString("en-US"), `${g.contentCameBackPct}%`]);
});

test("every miss links to its record on the page, in Markdown and in JSON", () => {
  const all = [...record.misses.deliveredThenNot, ...record.misses.notDeliveredThenDelivered];
  assert.equal(all.length, RAW.misses.length);
  for (const m of all) {
    assert.match(m.recordUrl, /^https:\/\/vet402\.com\/observatory\/e\/[0-9a-f-]{36}$/);
    assert.ok(html.includes(`href="${m.recordUrl}"`));
    assert.ok(md.includes(m.recordUrl));
    assert.ok(html.includes(`href="${m.previousRecordUrl}"`) && md.includes(m.previousRecordUrl));
  }
  for (const out of [md, html.replace(/<[^>]+>/g, "")]) {
    assert.ok(out.includes("not delivered (HTTP 502, payment refunded on chain)"));
    assert.ok(out.includes("not delivered (HTTP 500)"));
    assert.ok(out.includes(copy.TRACK_RECORD_CHANGES_NOTE));
  }
});

test("a seller's URL cannot break out of the Markdown table or its code span", () => {
  assert.equal(mdSafeUrl("https://s.example/a`|b\n<x>"), "https://s.example/a%60%7Cb%0A%3Cx%3E");
  assert.ok(!md.includes("a`|b"));
});

test("the query uses the public definitions and the public population", () => {
  const q = new PgDialect().sqlToQuery(trackRecordSql("2026-10-29T00:00:00Z")).sql;
  for (const p of [deliveredPredicate("pu"), settledResultUnseenPredicate("pu"), inconclusiveSettledPredicate("pu"), notPayerUnfundedPredicate("pu")]) assert.ok(q.includes(p));
  assert.match(q, /pu\.blind_until IS NULL OR pu\.blind_until <= now\(\)/);
  assert.match(q, /vet402_delivery_ledger/);
});

test("no database: the read throws and Markdown shows no number", async () => {
  await assert.rejects(readTrackRecord(null), /not configured/);
  const unread = renderTrackRecordMarkdown(null).replace(/https?:\/\/\S+/g, "").replaceAll("vet402", "");
  assert.match(unread, /could not read its purchase records/);
  assert.doesNotMatch(unread, /\d/);
});

test("a cached copy older than the limit is read again, and a failed read is not hidden by it", async () => {
  const at = Date.parse(record.retrievedAt);
  const down = async () => {
    throw new Error("down");
  };
  assert.equal(await freshTrackRecord(async () => record, down, 3_600_000, at + 3_600_000), record);
  await assert.rejects(freshTrackRecord(async () => record, down, 3_600_000, at + 3_600_001), /down/);
});

test("page, Markdown and API read through one function", () => {
  for (const f of ["src/app/track-record/page.tsx", "src/app/track-record.md/route.ts"]) {
    assert.match(read(f), /getTrackRecordCached\(\)/, f);
  }
  assert.match(read("src/lib/observatory/cached-reads.ts"), /unstable_cache\(\(\) => readTrackRecord\(\)/);
  assert.match(read("src/app/api/v1/track-record/route.ts"), /trackRecordApiBody\(await readTrackRecord\(\)\)/);
  assert.ok(read("src/app/sitemap.ts").includes("/track-record`"));
  for (const u of ["/track-record)", "/track-record.md", "/api/v1/track-record"]) assert.ok(read("public/llms.txt").includes(u));
  assert.match(read("public/llms.txt"), /5-minute data cache/);
  assert.match(read("src/lib/observatory/freshness.ts"), /\(\/, \/observatory, \/observatory\/state, \/sellers, \/track-record, \/delivery\/results\)/);
});

test("public words: no we, em dash, semicolon, ', not ', guarantee, insurance or audited", () => {
  const text = [md, html.replace(/<[^>]+>/g, " ").replace(/&\w+;/g, " "), copy.TRACK_RECORD_DESCRIPTION, copy.TRACK_RECORD_UNREAD].join("\n");
  assert.doesNotMatch(text, /\b(we|our|us|guarantee\w*|insurance|audited)\b|—|;|, not /i);
});

test("GET /api/v1/track-record without a database is 503 with no numbers", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/v1/track-record/route");
    const res = await GET(new NextRequest("http://localhost/api/v1/track-record"));
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: "observatory_unavailable" });
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});
