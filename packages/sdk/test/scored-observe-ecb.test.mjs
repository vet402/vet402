// Reading the European Central Bank's file for the scored buyer. Nothing here leaves this machine.
import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { observeFromEcb } from "../dist/scored-buyer/observe-ecb.js";

const at = (s) => Date.parse(s);
const UNREAD = { status: "incomplete" };
const FILE = `<?xml version="1.0"?><gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01"><gesmes:subject>Reference rates</gesmes:subject><gesmes:Sender><gesmes:name>European Central Bank</gesmes:name></gesmes:Sender><Cube>${["2027-02-05", "2027-02-04", "2027-02-03", "2027-02-02"]
  .map((d) => `<Cube time="${d}"><Cube currency="USD" rate="1.0845"/><Cube currency="JPY" rate="164.25"/></Cube>`).join("")}</Cube></gesmes:Envelope>\n`;
const ask = (observe, over = {}) => observe({ station: "EUR-USD", local_date: "2027-02-03", from_ms: 0, to_ms: 0, ...over });
/** `answers` are used in order, the last one for every later request. */
function bank(...answers) {
  const b = { now: at("2027-02-05T20:00:00Z"), seen: [] };
  b.observe = observeFromEcb({
    nowMs: () => b.now,
    fetch: async (url, init) => {
      b.seen.push([url, init.redirect, init.headers]);
      return (answers.length > 1 ? answers.shift() : answers[0])(url, init);
    },
  });
  return b;
}
const ok = (body) => () => new Response(body);

test("one request to the bank answers every question for ten minutes", async () => {
  const b = bank(ok(FILE));
  assert.equal((await ask(b.observe)).value_dc, 10_845);
  assert.equal((await ask(b.observe, { station: "EUR-JPY", local_date: "2027-02-02" })).value_dc, 16_425);
  b.now += 10 * 60_000 - 1;
  assert.equal((await ask(b.observe)).status, "scored");
  assert.deepEqual(b.seen, [["https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml", "error", undefined]]);
  b.now += 1;
  assert.equal((await ask(b.observe)).status, "scored");
  assert.equal(b.seen.length, 2);
});

test("an answer that cannot be used is never thrown and never kept", async () => {
  for (const [name, bad] of Object.entries({
    404: () => new Response(FILE, { status: 404 }),
    500: () => new Response(FILE, { status: 500 }),
    206: () => new Response(FILE, { status: 206 }),
    html: ok("<html>Not found</html>"),
    cut: ok(FILE.slice(0, -30)),
    "too large": ok(FILE + " ".repeat(1_000_001 - FILE.length)),
    "no network": () => Promise.reject(new TypeError("fetch failed")),
    "cut in the body": () => new Response(new ReadableStream({ pull: (c) => c.error(new Error("reset")) })),
  })) {
    const b = bank(bad, ok(FILE));
    assert.deepEqual(await ask(b.observe), UNREAD, name);
    assert.equal((await ask(b.observe)).status, "scored", `${name}: asked again`);
  }
  assert.equal((await ask(bank(ok(FILE + " ".repeat(1_000_000 - FILE.length))).observe)).status, "scored", "one megabyte is read");
});

test("a redirect is refused by the real fetch", async () => {
  const paths = [];
  const server = createServer((req, res) => {
    paths.push(req.url);
    if (req.url === "/from") res.writeHead(302, { location: "/to" }).end();
    else res.end(FILE);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const local = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.deepEqual(await ask(bank((_url, init) => fetch(`${local}/from`, init)).observe), UNREAD);
    assert.deepEqual(paths, ["/from"]);
    assert.equal((await ask(bank((_url, init) => fetch(`${local}/to`, init)).observe)).status, "scored");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("a bank that does not answer, or stops in the middle, is given up after ten seconds", async (t) => {
  const limits = [];
  t.mock.method(AbortSignal, "timeout", (ms) => (limits.push(ms), AbortSignal.abort()));
  const silent = (_url, { signal }) => new Promise((_, no) => (signal.aborted ? no(signal.reason) : signal.addEventListener("abort", () => no(signal.reason))));
  assert.deepEqual(await ask(bank(silent).observe), UNREAD);
  assert.deepEqual(limits, [10_000]);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let over = false;
  const half = ask(bank(() => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(FILE.slice(0, 50))) }))).observe).then((a) => (over = true, a));
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise(setImmediate); };
  await settle();
  t.mock.timers.tick(9_999);
  await settle();
  assert.equal(over, false);
  t.mock.timers.tick(1);
  assert.deepEqual(await half, UNREAD);
});

test("a file that was asked for too early does not count, even when it arrives late", async () => {
  // The rate of a day counts from 18:00 UTC in winter.
  const b = bank(() => (b.now = at("2027-02-03T18:30:00Z"), new Response(FILE)));
  b.now = at("2027-02-03T17:59:59Z");
  assert.deepEqual(await ask(b.observe), UNREAD);
  assert.equal((await ask(b.observe)).status, "scored");
});
