import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PgDialect } from "drizzle-orm/pg-core";
import { TrackRecordBody } from "@/components/site/TrackRecordBody";
import { deliveredPredicate, inconclusiveSettledPredicate, settledResultUnseenPredicate } from "@/lib/observatory/delivery";
import {
  buildTrackRecord,
  freshTrackRecord,
  mdSafeUrl,
  readTrackRecord,
  renderTrackRecordMarkdown,
  trackRecordApiBody,
  trackRecordRows,
  trackRecordSql,
  trackRecordVoteRows,
  type TrackRecordRaw,
} from "@/lib/observatory/track-record";
import * as copy from "@/lib/observatory/track-record-copy";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const zero = { held: 0, result_unseen: 0, not_delivered: 0 };
const RAW: TrackRecordRaw = {
  groups: [
    { grp: "after_delivered", purchases: 1617, delivered: 1603, held: 4, result_unseen: 8, not_delivered: 2, median_days: 25.31, urls: 1160, url_pct: 98.76, hosts: 709, host_pct: 97.54 },
    { grp: "after_not_delivered", purchases: 114, delivered: 16, held: 84, result_unseen: 10, not_delivered: 4, median_days: 22.18, urls: 90, url_pct: 15.55, hosts: 30, host_pct: 31.42 },
    { grp: "first", purchases: 4808, delivered: 4549, ...zero, held: 259, median_days: null, urls: 4040, url_pct: 94.12, hosts: 2100, host_pct: 93.07 },
  ],
  misses: [
    { endpoint_id: "00000000-0000-4000-8000-000000000001", url: "https://s.example/a`|b", network: "eip155:8453", prev_at: "2026-12-01T00:00:00+00:00", prev_outcome: "delivered", at: "2026-12-20T01:02:03.456+00:00", outcome: "not_delivered" },
    { endpoint_id: "00000000-0000-4000-8000-000000000002", url: "https://t.example/c", network: "eip155:8453", prev_at: "2026-12-02T00:00:00+00:00", prev_outcome: "held", at: "2026-12-19T00:00:00+00:00", outcome: "delivered" },
  ],
};
const record = buildTrackRecord(RAW, "2026-10-29T00:00:00Z", "2026-12-28T00:00:00Z");
const html = renderToStaticMarkup(createElement(TrackRecordBody, { record })).replaceAll("&#x27;", "'");
const md = renderTrackRecordMarkdown(record);

test("the first line gives the rate, the counts and the dates, on the page, in Markdown and in JSON", () => {
  const answer =
    "When vet402's previous purchase at a URL was delivered, its next purchase there was delivered 99.1% of the time: 1,603 of 1,617 purchases from 2026-10-29 to 2026-12-28 UTC.";
  assert.equal(trackRecordApiBody(record).answer, answer);
  assert.equal(md.split("\n").filter(Boolean)[1], answer);
  const firstP = /<\/h1><p[^>]*>(.*?)<\/p>/.exec(html);
  assert.equal(firstP?.[1], answer);
});

test("page and Markdown print the same rows, and the rows carry the JSON's numbers", () => {
  for (const row of [...trackRecordRows(record), ...trackRecordVoteRows(record)]) {
    assert.ok(md.includes(`| ${row.join(" | ")} |`), row.join(","));
    const cells = [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map((m) => [...m[1]!.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((c) => c[1]));
    assert.ok(cells.some((c) => c.join("|") === row.join("|")), `page row ${row.join(",")}`);
  }
  const g = trackRecordApiBody(record).afterDelivered;
  assert.deepEqual(trackRecordRows(record)[0]!.slice(1, 4), [g.purchases.toLocaleString("en-US"), g.delivered.toLocaleString("en-US"), `${g.deliveredPct}%`]);
});

test("every miss links to its record on the page, in Markdown and in JSON", () => {
  const all = [...record.misses.deliveredThenNot, ...record.misses.notDeliveredThenDelivered];
  assert.equal(all.length, RAW.misses.length);
  for (const m of all) {
    assert.match(m.recordUrl, /^https:\/\/vet402\.com\/observatory\/e\/[0-9a-f-]{36}$/);
    assert.ok(html.includes(`href="${m.recordUrl}"`));
    assert.ok(md.includes(m.recordUrl));
  }
});

test("a seller's URL cannot break out of the Markdown table or its code span", () => {
  assert.equal(mdSafeUrl("https://s.example/a`|b\n<x>"), "https://s.example/a%60%7Cb%0A%3Cx%3E");
  assert.ok(!md.includes("a`|b"));
});

test("the query uses the public definitions and the public population", () => {
  const q = new PgDialect().sqlToQuery(trackRecordSql("2026-10-29T00:00:00Z")).sql;
  for (const p of [deliveredPredicate("pu"), settledResultUnseenPredicate("pu"), inconclusiveSettledPredicate("pu")]) assert.ok(q.includes(p));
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
