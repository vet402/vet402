import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { readBoundedText, readChallengeHeader, MAX_CHALLENGE_BODY_BYTES } from "../dist/seller-request.js";

const here = dirname(fileURLToPath(import.meta.url));

test("readBoundedText: v1 terms in a text()-only 402 body", async () => {
  const terms = {
    x402Version: 1,
    accepts: [{ scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "1", payTo: "0x36038e1d712c5e39f35952164ec58ec2b96caee7" }],
  };
  const text = JSON.stringify(terms);
  const header = await readChallengeHeader({ status: 402, headers: { get: () => null }, text: async () => text }, 500);
  assert.equal(header, Buffer.from(text).toString("base64"));
});

test("readBoundedText: a text() that never ends returns null", async () => {
  const r = { text: () => new Promise(() => {}) };
  const out = await readBoundedText(r, 1024, 40);
  assert.equal(out, null);
});

test("readBoundedText: text() larger than maxBytes returns null", async () => {
  const big = "x".repeat(MAX_CHALLENGE_BODY_BYTES + 1);
  const out = await readBoundedText({ text: async () => big }, MAX_CHALLENGE_BODY_BYTES, 500);
  assert.equal(out, null);
});

test("readBoundedText: a stream that errors after the read times out does not leave unhandledRejection in a child", () => {
  const script = `
    import { readBoundedText } from ${JSON.stringify(resolve(here, "../dist/seller-request.js"))};
    const response = {
      body: new ReadableStream({
        start(c) {
          setTimeout(() => { try { c.error(new TypeError("terminated")); } catch {} }, 60);
        },
      }),
    };
    process.on("unhandledRejection", () => process.exit(2));
    await readBoundedText(response, 4096, 50);
    await new Promise((r) => setTimeout(r, 80));
    process.exit(0);
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 10_000,
    env: { ...process.env, NODE_OPTIONS: "--unhandled-rejections=strict" },
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

test("readBoundedText: text() that rejects after the read times out does not leave unhandledRejection in a child", () => {
  const script = `
    import { readBoundedText } from ${JSON.stringify(resolve(here, "../dist/seller-request.js"))};
  const response = { text: () => new Promise((_, reject) => setTimeout(() => reject(new TypeError("terminated")), 60)) };
    process.on("unhandledRejection", () => process.exit(2));
    await readBoundedText(response, 4096, 50);
    await new Promise((r) => setTimeout(r, 80));
    process.exit(0);
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 10_000,
    env: { ...process.env, NODE_OPTIONS: "--unhandled-rejections=strict" },
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

test("readBoundedText: a hung stream does not leave unhandledRejection in a child", () => {
  const script = `
    import { readBoundedText } from ${JSON.stringify(resolve(here, "../dist/seller-request.js"))};
    const body = new ReadableStream({ pull() {} });
    process.on("unhandledRejection", () => process.exit(2));
    await readBoundedText({ body }, 4096, 50);
    process.exit(0);
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 10_000 });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});