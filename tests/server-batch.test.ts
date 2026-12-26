// server-batch (2026-12-26): badge unread state, cron_failure body, halt symbols, copy.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { __setDbForTests } from "@/lib/db/client";
import {
  endpointReceiptBadge,
  endpointReceiptBadgeUnread,
  RECEIPT_BADGE_UNREAD_CACHE_CONTROL,
  renderReceiptBadgeSvg,
} from "@/lib/badge/receipt-badge";
import { unreadReceiptBadgeResponse } from "@/lib/badge/unread-badge-response";
import { CRON_FAILURE_SYMBOL, cronFailure } from "@/lib/cron/failure";
import { decideHalt, isSpendingHalted } from "@/lib/observatory/kill-switch";
import { DIAGNOSE_ALLOW_DOC, publicEnglishFaults } from "@/lib/diagnose/copy";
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

type Row = Record<string, unknown>;

/** A chainable stand-in for the query builder: every read ends in `end()`. */
function fakeDb(end: () => Promise<Row[]>, limiterUp = true) {
  const chainTo = (last: () => Promise<Row[]>) => {
    const chain: unknown = new Proxy(() => undefined, {
      get: (_t, key) => {
        if (key === "then") {
          const p = last();
          return p.then.bind(p);
        }
        return () => chain;
      },
    });
    return () => chain;
  };
  const read = chainTo(end);
  const count = chainTo(limiterUp ? async () => [] : dbDown);
  return { select: read, selectDistinctOn: read, insert: count, execute: async () => ({ rows: await end() }) };
}

async function withDb<T>(end: () => Promise<Row[]>, run: () => Promise<T>, limiterUp = true): Promise<T> {
  process.env.DATABASE_URL ??= "postgres://unused";
  __setDbForTests(fakeDb(end, limiterUp) as never);
  const orig = console.error;
  console.error = () => undefined;
  try {
    return await run();
  } finally {
    console.error = orig;
    __setDbForTests(null as never);
  }
}

const dbDown = () => Promise.reject(new Error("ECONNREFUSED 127.0.0.1:5432"));
const ENDPOINT = "0ffe0f45-ea26-46b5-8400-a1cde67b4dc0";

async function endpointBadge(end: () => Promise<Row[]>, limiterUp = true): Promise<Response> {
  const { GET } = await import("@/app/api/badge/endpoint/[id]/route");
  return withDb(end, () =>
    GET(new NextRequest(`http://localhost/api/badge/endpoint/${ENDPOINT}.svg`), {
      params: Promise.resolve({ id: `${ENDPOINT}.svg` }),
    }),
    limiterUp,
  );
}

async function assertUnread(res: Response) {
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const svg = await res.text();
  assert.match(svg, /record unavailable/);
  assert.doesNotMatch(svg, /not yet measured/i);
}

test("endpoint badge: the database is down, so it says unavailable and is not stored", async () => {
  await assertUnread(await endpointBadge(dbDown));
  await assertUnread(await endpointBadge(dbDown, false));
});

test("endpoint badge: an endpoint vet402 does not know keeps the not-yet-measured image", async () => {
  const res = await endpointBadge(async () => []);
  assert.equal(res.headers.get("cache-control"), "public, max-age=60");
  assert.match(await res.text(), /not yet measured/i);
});

test("listing badge: the database is down, so the image says unavailable and to=record answers 503", async () => {
  const { GET } = await import("@/app/api/badge/listing/route");
  const at = (q: string) => new NextRequest(`http://localhost/api/badge/listing?url=https%3A%2F%2Fexample.com%2Fpaid${q}`);
  await assertUnread(await withDb(dbDown, () => GET(at(""))));
  const record = await withDb(dbDown, () => GET(at("&to=record")));
  assert.equal(record.status, 503);
  await assertUnread(await withDb(dbDown, () => GET(at("")), false));
  assert.equal((await withDb(dbDown, () => GET(at("&to=record")), false)).status, 503);
});

for (const [name, load, param] of [
  ["address", () => import("@/app/api/badge/[address]/route"), { address: `0x${"ab".repeat(20)}.svg` }],
  ["agent", () => import("@/app/api/badge/agent/[agentId]/route"), { agentId: "42.svg" }],
  ["host", () => import("@/app/api/badge/host/[host]/route"), { host: "example.com.svg" }],
] as const) {
  test(`${name} badge: the database is down, so it says unavailable and is not stored`, async () => {
    const { GET } = (await load()) as unknown as { GET: (r: NextRequest, c: { params: Promise<unknown> }) => Promise<Response> };
    const call = () => GET(new NextRequest("http://localhost/api/badge/x"), { params: Promise.resolve(param) });
    await assertUnread(await withDb(dbDown, call));
    await assertUnread(await withDb(dbDown, call, false));
    const healthy = await withDb(async () => [], call);
    assert.doesNotMatch(await healthy.text(), /record unavailable/, "an answered read is not an outage");
  });
}

test("the halt read keeps the driver's text in the log, and out of the verdict", async () => {
  process.env.DATABASE_URL ??= "postgres://unused";
  const logged: string[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  try {
    const v = await isSpendingHalted(fakeDb(dbDown) as never);
    assert.equal(v.halted, true);
    assert.equal(v.reason, "halt_flag_unreadable");
  } finally {
    console.error = orig;
  }
  assert.ok(logged.some((l) => l.includes("ECONNREFUSED")), logged.join(" | "));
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

test("ApiDocsRest middleware section mentions facilitator wrapper", () => {
  const docs = apiDocsPageText();
  assert.match(docs, /facilitator wrapper is separate/);
  assert.match(docs, /refuses a BLOCK and lets a WARN through/);
});

test("endpoint badge: wherever the reads stop, it never blames the seller or says not measured", async () => {
  // One listing, three paid attempts. From the nth read on, the database is gone.
  const row = {
    id: ENDPOINT, resourceKey: "k", resourceUrl: "https://example.com/paid", network: "eip155:8453", status: "active", declaredSchema: null,
    attempts: 3, settled: 3, delivered: 3, inconclusive: 0,
  };
  const upTo = (stop: number) => {
    let n = 0;
    return endpointBadge(async () => {
      n += 1;
      if (n >= stop) throw new Error("ECONNREFUSED 127.0.0.1:5432");
      return n === 1 || n >= 3 ? [row] : [];
    });
  };
  const healthy = await (await upTo(Infinity)).text();
  assert.doesNotMatch(healthy, /record unavailable|not yet measured/i);
  let unread = 0;
  for (let stop = 1; stop <= 8; stop++) {
    const res = await upTo(stop);
    if (res.headers.get("cache-control") === "no-store") {
      await assertUnread(res);
      unread += 1;
    } else {
      // Every read the image needs had answered: it is the healthy image, to the byte.
      assert.equal(await res.text(), healthy, `stopped at read ${stop}`);
    }
  }
  assert.ok(unread >= 4, `unread ${unread}`);
});
