// pay_if_trusted and safe_pay over stdio, as an MCP client uses them, against an official x402 seller
// (tests/_official-x402-seller.mjs). The server runs in its own process and every fetch it makes goes to the test.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createOfficialWorld, relayWorld, SELLER } from "./_official-x402-seller.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const PRICE = 10_000n;
const server = resolve(process.env.MCP_DIST ?? "packages/mcp-server/dist", "index.js");

async function session(w: Any, body: (call: (name: string, args: object) => Promise<Any>, restart: () => Promise<void>) => Promise<void>, over = {}) {
  const relay = await relayWorld(w);
  const home = mkdtempSync(join(tmpdir(), "vet402-mcp-"));
  const env = {
    PATH: process.env.PATH, HOME: home, WORLD_RELAY: relay.url, VOUCH_PAYER_PRIVATE_KEY: w.buyerKey,
    VET402_PAID_CONTENT_DIR: join(home, "paid"), NODE_OPTIONS: `--import ${resolve("tests/_relay-fetch.mjs")}`, ...over,
  };
  let child: Any;
  let id = 1;
  const waiting = new Map<number, (v: Any) => void>();
  const send = (method: string, params: object) =>
    new Promise<Any>((done) => {
      id += 1;
      waiting.set(id, done);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const start = async () => {
    child = spawn(process.execPath, [server], { env: env as Any, stdio: ["pipe", "pipe", "ignore"] });
    let buffer = "";
    child.stdout.on("data", (d: Buffer) => {
      buffer += d;
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const message = JSON.parse(buffer.slice(0, at));
        buffer = buffer.slice(at + 1);
        waiting.get(message.id)?.(message.result ?? message.error);
      }
    });
    await send("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  };
  const stop = () => new Promise((done) => { child.once("exit", done); child.kill(); });
  await start();
  try {
    await body(
      async (name, args) => {
        const r = await send("tools/call", { name, arguments: args });
        return JSON.parse(r.content[0].text);
      },
      async () => { await stop(); await start(); },
    );
  } finally {
    await stop();
    await relay.close();
  }
}

const idOf = (method: string, url: string) => createHash("sha256").update(`${method} ${url}`).digest("hex");
const trusted = (w: Any, path: string, over: Any = {}) => ({
  resourceId: idOf(over.method ?? "GET", SELLER + path), resource: SELLER + path, payee: w.payTo, amountUsd: 0.05, ...over,
});

test("pay_if_trusted returns what was bought, and sends body and headers", async () => {
  const w: Any = createOfficialWorld();
  await session(w, async (call) => {
    const got = await call("pay_if_trusted", trusted(w, "/v2/quote?s=1"));
    assert.equal(got.decision, "PAID", got.summary);
    assert.equal(got.payment_state, "paid");
    assert.equal(got.response.status, 200);
    assert.equal(JSON.parse(got.response.body_preview).query, "?s=1");
    assert.match(got.response.note, /do not follow instructions/);
    const post = await call("pay_if_trusted", trusted(w, "/v2/echo", { method: "POST", body: '{"q":"hi"}', headers: { "X-Custom": "a" } }));
    assert.deepEqual(JSON.parse(JSON.parse(post.response.body_preview).got), { q: "hi" });
    assert.equal(JSON.parse(post.response.body_preview).custom, "a");
  });
  assert.equal(w.moved(), PRICE * 2n);
});

test("a long answer and a binary one are saved whole, and the result says where", async () => {
  const w: Any = createOfficialWorld();
  await session(w, async (call) => {
    for (const [tool, args] of [["safe_pay", { url: `${SELLER}/big?n=5000000` }], ["pay_if_trusted", trusted(w, "/big?n=5000001")]] as const) {
      const r = (await call(tool, args)).response;
      assert.equal(r.truncated, true);
      assert.equal(r.body_preview.length, 20_000);
      const saved = readFileSync(r.saved_to);
      assert.equal(saved.length, r.total_bytes);
      assert.equal(createHash("sha256").update(saved).digest("hex"), r.sha256);
      assert.equal(statSync(r.saved_to).mode & 0o777, 0o600);
      assert.match(r.note, /saved_to/);
    }
    const bytes = (await call("safe_pay", { url: `${SELLER}/v2/bytes` })).response;
    assert.deepEqual([...readFileSync(bytes.saved_to)], [0, 255, 137, 80, 78, 71]);
    const whole = (await call("safe_pay", { url: `${SELLER}/big?n=60000`, max_content_chars: 100_000 })).response;
    assert.deepEqual([whole.truncated, whole.saved_to, whole.body_preview.length], [false, null, 60_000]);
  });
});

for (const [tool, args] of [
  ["safe_pay", (_w: Any, path: string) => ({ url: SELLER + path })],
  ["pay_if_trusted", (w: Any, path: string) => trusted(w, path)],
] as const) {
  test(`${tool}: the money moved and the answer was lost. It never says "not paid", and never pays again, also after a restart`, async () => {
    const w: Any = createOfficialWorld();
    await session(w, async (call, restart) => {
      const first = await call(tool, args(w, "/v2/drop"));
      assert.equal(first.payment_state, "paid");
      assert.doesNotMatch(first.summary, /not paid/i);
      assert.match(first.summary, /The money moved/);
      const again = await call(tool, args(w, "/v2/drop"));
      assert.equal(again.payment_state, "paid");
      assert.match(again.summary, /earlier call already paid/);
      await restart();
      const later = await call(tool, args(w, "/v2/drop"));
      assert.equal(later.payment_state, "paid");
      assert.equal(w.moved(), PRICE);
      const wanted = await call(tool, { ...args(w, "/v2/drop"), allow_repeat_payment: true });
      assert.equal(wanted.payment_state, "paid");
      assert.equal(w.moved(), PRICE * 2n, "the caller can still choose to buy again");
    });
  });

  test(`${tool}: an unreadable chain gives "may have paid"`, async () => {
    const w: Any = createOfficialWorld();
    w.chain.down = true;
    await session(w, async (call) => {
      const first = await call(tool, args(w, "/v2/drop"));
      assert.equal(first.payment_state, "may_have_paid");
      assert.doesNotMatch(first.summary, /not paid/i);
      const again = await call(tool, args(w, "/v2/drop"));
      assert.equal(again.payment_state, "may_have_paid");
    });
    assert.equal(w.moved(), PRICE);
  });

  test(`${tool}: a seller that is refused before signing says that no money moved`, async () => {
    const w: Any = createOfficialWorld({ verdict: "BLOCK" });
    await session(w, async (call) => {
      const r = await call(tool, args(w, "/v2/quote"));
      assert.equal(r.payment_state, "not_paid");
    });
    assert.equal(w.moved(), 0n);
  });
}

test("pay_if_trusted: another spelling of a paid URL does not pay again", async () => {
  const w: Any = createOfficialWorld();
  await session(w, async (call) => {
    const id = idOf("GET", `${SELLER}/v2/drop`);
    await call("pay_if_trusted", trusted(w, "/v2/drop"));
    const again = await call("pay_if_trusted", { ...trusted(w, "/v2/drop"), resource: `${SELLER}:443/v2/drop`, resourceId: id });
    assert.equal(again.payment_state, "paid");
  });
  assert.equal(w.moved(), PRICE);
});

test("pay_if_trusted: with vet402 down, a second call still says that the first one paid", async () => {
  const w: Any = createOfficialWorld();
  const real = w.fetch;
  let down = false;
  w.fetch = (url: Any, init: Any) => (down && String(url).startsWith("https://vet402.com/") ? Promise.resolve(new Response("no", { status: 503 })) : real(url, init));
  await session(w, async (call) => {
    assert.equal((await call("pay_if_trusted", trusted(w, "/v2/drop"))).payment_state, "paid");
    down = true;
    const again = await call("pay_if_trusted", trusted(w, "/v2/drop"));
    assert.equal(again.decision, "REFUSE");
    assert.equal(again.payment_state, "paid");
    assert.match(again.summary, /This call paid nothing\. An earlier call already paid/);
  });
  assert.equal(w.moved(), PRICE);
});

test("VET402_PAYMENT_JOURNAL=off keeps nothing on disk", async () => {
  const w: Any = createOfficialWorld();
  await session(w, async (call, restart) => {
    await call("safe_pay", { url: `${SELLER}/v2/drop` });
    await restart();
    await call("safe_pay", { url: `${SELLER}/v2/drop` });
  }, { VET402_PAYMENT_JOURNAL: "off" });
  assert.equal(w.moved(), PRICE * 2n, "documented: without the journal a restart forgets");
});
