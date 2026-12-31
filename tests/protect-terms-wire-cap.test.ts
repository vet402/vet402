// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-terms-wire-cap.test.ts
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { readExternalJson } from "@/lib/net/read-external-response";
import { PROTECT_TERMS_WIRE_MAX_BYTES } from "@/lib/protect-terms/parse";

test("protect terms wire: endless stream stops before reading 2 MiB", async () => {
  let pulled = 0;
  let cancelled = false;
  const chunk = new Uint8Array(64 * 1024).fill(0x20);
  const res = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    }),
    { status: 200 },
  );
  const got = await readExternalJson(res, PROTECT_TERMS_WIRE_MAX_BYTES);
  assert.equal(got.ok, false);
  if (!got.ok) assert.equal(got.reason, "too_large");
  assert.ok(pulled <= PROTECT_TERMS_WIRE_MAX_BYTES / chunk.byteLength + 2, `pulled ${pulled} chunks`);
  assert.equal(cancelled, true);
});

test("protect terms wire: no content-length on a streaming server still hits the cap", async () => {
  const chunk = Buffer.alloc(64 * 1024, 0x78);
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    for (let i = 0; i < 40; i++) res.write(chunk);
    res.end();
  });
  server.listen(0);
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  try {
    const got = await readExternalJson(await fetch(`http://127.0.0.1:${port}/`), PROTECT_TERMS_WIRE_MAX_BYTES);
    assert.equal(got.ok, false);
    if (!got.ok) assert.equal(got.reason, "too_large");
  } finally {
    server.close();
  }
});

test("protect terms wire: lying content-length on the response does not stop at the declared size", async () => {
  let pulled = 0;
  let cancelled = false;
  const chunk = new Uint8Array(64 * 1024).fill(0x78);
  const res = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    }),
    { status: 200, headers: { "content-length": "8" } },
  );
  const got = await readExternalJson(res, PROTECT_TERMS_WIRE_MAX_BYTES);
  assert.equal(got.ok, false);
  if (!got.ok) assert.equal(got.reason, "too_large");
  assert.ok(pulled > 1, `only ${pulled} chunks despite lying content-length`);
  assert.ok(pulled <= PROTECT_TERMS_WIRE_MAX_BYTES / chunk.byteLength + 2, `pulled ${pulled} chunks`);
  assert.equal(cancelled, true);
});
