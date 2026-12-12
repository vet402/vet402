// npx vet402 lint: CLI wiring and mock fetch. No vet402 API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderLint, main } from "../dist/cli.js";
import { lint, lintExitCode } from "../dist/lint.js";
import { readFileSync } from "node:fs";

const goodBody = JSON.stringify({
  x402Version: 1,
  accepts: [
    {
      scheme: "exact",
      network: "base",
      maxAmountRequired: "10000",
      payTo: "0x66D7C2F952362BFB24FD7F02a9beC9c754ea83bC",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    },
  ],
});

test("lintExitCode matches SDK (pass 0, fail 1, unverified 2)", () => {
  assert.equal(lintExitCode({ verdict: "pass" }), 0);
  assert.equal(lintExitCode({ verdict: "fail" }), 1);
  assert.equal(lintExitCode({ verdict: "unverified" }), 2);
});

test("renderLint prints verdict and reasons", () => {
  const s = renderLint("https://x.example/a", {
    url: "https://x.example/a",
    method: "GET",
    verdict: "fail",
    reasonCodes: ["l0_unverified", "l0_unverified_single_fail", "l0_unverified_no_402"],
    httpStatus: 200,
    failReason: "no_402",
    dialect: null,
    observedAt: "2026-11-29T00:00:00.000Z",
  });
  assert.match(s, /^fail  https:\/\/x\.example\/a/);
  assert.match(s, /reasons: l0_unverified/);
  assert.match(s, /detail: no_402/);
});

test("main lint with injected lint via mock server", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => new Response(goodBody, { status: 402, headers: { "content-type": "application/json" } });
  try {
    const sink = () => {
      let t = "";
      return { write: (s) => { t += s; return true; }, get text() { return t; } };
    };
    const out = sink();
    const err = sink();
    const code = await main(["lint", "https://staging.example/v1/x"], out, err);
    assert.equal(code, 0);
    assert.match(out.text, /pass/);
  } finally {
    globalThis.fetch = orig;
  }
});

test("lint is exported from the lint entry", async () => {
  const f = async () => new Response(goodBody, { status: 402, headers: { "content-type": "application/json" } });
  const r = await lint({ url: "https://a.example/x", fetch: f });
  assert.equal(r.verdict, "pass");
});

test("npx vet402 lint sends one request to the seller URL only, never to vet402.com", async () => {
  const orig = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return new Response(goodBody, { status: 402, headers: { "content-type": "application/json" } });
  };
  try {
    const sink = { write: () => true };
    const code = await main(["lint", "https://staging.example/v1/x", "--json"], sink, sink);
    assert.equal(code, 0);
    assert.deepEqual(urls, ["https://staging.example/v1/x"]);
  } finally {
    globalThis.fetch = orig;
  }
});

test("npx vet402 lint exits 2 when the URL cannot be reached", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => {
    throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  };
  try {
    let text = "";
    const out = { write: (s) => { text += s; return true; } };
    const code = await main(["lint", "https://staging.example/v1/x"], out, out);
    assert.equal(code, 2);
    assert.match(text, /l0_unverified_network/);
  } finally {
    globalThis.fetch = orig;
  }
});

test("cli.js loads lint only inside the lint command, so check runs with an older @vet402/sdk", () => {
  const src = readFileSync(new URL("../dist/cli.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /^import[^\n]*["']\.\/lint\.js["']/m);
  assert.match(src, /await import\("\.\/lint\.js"\)/);
});

test("vet402 asks for an @vet402/sdk that has sellerLint (0.10.6 or later)", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const range = pkg.dependencies["@vet402/sdk"];
  const m = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
  assert.ok(m, `expected a caret range, got ${range}`);
  const [maj, min, pat] = m.slice(1).map(Number);
  assert.ok(maj > 0 || min > 10 || (min === 10 && pat >= 6), `${range} must not allow an SDK older than 0.10.6`);
});
