// sellerLint: exit mapping, mock servers, no vet402 API calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sellerLint,
  sellerLintExitCode,
  sellerLintReasonCodes,
} from "../dist/seller-lint.js";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAY_TO = "0x66D7C2F952362BFB24FD7F02a9beC9c754ea83bC";
const URL_ = "https://api.seller.example/v1/pep-check";

function good402Body() {
  return JSON.stringify({
    x402Version: 1,
    accepts: [
      {
        scheme: "exact",
        network: "base",
        maxAmountRequired: "10000",
        payTo: PAY_TO,
        asset: USDC,
      },
    ],
  });
}

function respond(status, body, headers = {}) {
  return async () =>
    new Response(body, { status, headers: { "content-type": "application/json", ...headers } });
}

test("sellerLintExitCode: pass 0, fail 1, unverified 2", () => {
  assert.equal(sellerLintExitCode({ verdict: "pass" }), 0);
  assert.equal(sellerLintExitCode({ verdict: "fail" }), 1);
  assert.equal(sellerLintExitCode({ verdict: "unverified" }), 2);
});

test("reason codes use public L0 names", () => {
  assert.deepEqual(sellerLintReasonCodes("pass", null), ["l0_pass"]);
  assert.deepEqual(sellerLintReasonCodes("fail", "no_402"), [
    "l0_unverified",
    "l0_unverified_single_fail",
    "l0_unverified_no_402",
  ]);
  assert.deepEqual(sellerLintReasonCodes("unverified", "tls"), ["l0_unverified", "l0_unverified_tls"]);
});

test("valid 402 → pass", async () => {
  const calls = [];
  const f = (url, init) => {
    calls.push({ url, method: init?.method });
    return respond(402, good402Body())();
  };
  const r = await sellerLint({ url: URL_, fetch: f, now: () => new Date("2026-11-29T00:00:00.000Z") });
  assert.equal(r.verdict, "pass");
  assert.equal(sellerLintExitCode(r), 0);
  assert.deepEqual(r.reasonCodes, ["l0_pass"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, URL_);
  assert.match(calls[0].url, /^https:\/\/(?!vet402\.com)/);
});

test("broken 402 (200) → fail", async () => {
  const r = await sellerLint({ url: URL_, fetch: respond(200, "{}") });
  assert.equal(r.verdict, "fail");
  assert.equal(sellerLintExitCode(r), 1);
  assert.ok(r.reasonCodes.includes("l0_unverified_single_fail"));
  assert.equal(r.failReason, "no_402");
});

test("accepts_invalid → fail", async () => {
  const r = await sellerLint({
    url: URL_,
    fetch: respond(402, JSON.stringify({ x402Version: 1, accepts: [] })),
  });
  assert.equal(r.verdict, "fail");
  assert.equal(r.failReason, "accepts_invalid");
});

test("unreachable host (dns) → unverified, exit 2", async () => {
  const f = async () => {
    throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND", cause: { code: "ENOTFOUND" } });
  };
  const r = await sellerLint({ url: URL_, fetch: f });
  assert.equal(r.verdict, "unverified");
  assert.equal(sellerLintExitCode(r), 2);
  assert.equal(r.failReason, "dns");
  assert.deepEqual(r.reasonCodes, ["l0_unverified", "l0_unverified_dns"]);
});

test("connection refused → unverified network, exit 2", async () => {
  const r = await sellerLint({ url: URL_, fetch: async () => { throw new Error("connect ECONNREFUSED"); } });
  assert.equal(r.verdict, "unverified");
  assert.equal(sellerLintExitCode(r), 2);
  assert.equal(r.failReason, "network");
});

test("402 body over cap without payment-required header → unverified body_over_cap", async () => {
  const big = "x".repeat(70 * 1024);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(big));
      controller.close();
    },
  });
  const r = await sellerLint({
    url: URL_,
    fetch: async () => new Response(stream, { status: 402, headers: { "content-type": "application/json" } }),
  });
  assert.equal(r.verdict, "unverified");
  assert.equal(r.failReason, "body_over_cap");
});

test("reason codes fit the public l0_unverified_<cause> pattern", async () => {
  // Same pattern as src/lib/decision/reason-codes.ts (l0_unverified_<cause>).
  const pattern = /^l0_unverified_[a-z0-9_]{1,40}$/;
  for (const reason of ["no_402", "accepts_invalid", "price_mismatch", "metadata_mismatch", "dns", "tls", "timeout", "network", "rate_limited", "request_shape", "path_template", "body_over_cap"]) {
    for (const code of sellerLintReasonCodes("fail", reason).slice(1)) assert.match(code, pattern);
  }
});

test("seller-lint module imports nothing, so it cannot reach a database or the ledger", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/seller-lint.ts", import.meta.url), "utf8");
  const imports = src.match(/^\s*import\s.+$/gm) ?? [];
  assert.deepEqual(imports, [
    'import { readPaidAnswer } from "./paid-answer.js";',
    'import { SOLANA_DEVNET_NETWORK, SOLANA_MAINNET_NETWORK } from "./solana-network-ids.js";',
  ]);
  // solana-network-ids.ts loads terms-match.ts only. terms-match.ts loads nothing.
  // import(), require, and fetch( stay forbidden in both files.
  const read = (name) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
  const reached = (text) => [
    ...[...text.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1]),
    ...[...text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]),
    ...[...text.matchAll(/^\s*import\s+["']([^"']+)["']/gm)].map((m) => m[1]),
  ];
  assert.deepEqual(reached(read("solana-network-ids.ts")), ["./terms-match.js"]);
  assert.deepEqual(reached(read("terms-match.ts")), []);
  for (const name of ["solana-network-ids.ts", "terms-match.ts"]) {
    assert.doesNotMatch(read(name), /\bimport\s*\(|\brequire\b|\bfetch\(/);
  }
  assert.doesNotMatch(src, /^\s*export\s[^;]*\sfrom\s/m);
  assert.doesNotMatch(src, /\brequire\(/);
  assert.doesNotMatch(src, /\bimport\(/);
  assert.doesNotMatch(src, /vet402\.com\/api|DATABASE_URL|POSTGRES/);
});

test("the lint user agent is not the SDK name and not a vet402-<name> client name", async () => {
  let ua = "";
  await sellerLint({ url: URL_, fetch: async (_u, init) => { ua = init.headers["user-agent"]; return respond(402, good402Body())(); } });
  assert.match(ua, /^vet402 seller-lint\/1\.0 /);
  assert.doesNotMatch(ua, /vet402-/);
});

test("one request per lint, only to the seller URL, with no payment header", async () => {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), headers: { ...(init?.headers ?? {}) } });
    return respond(402, good402Body())();
  };
  await sellerLint({ url: URL_, fetch: f, declare: { method: "POST" } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, URL_);
  const names = Object.keys(calls[0].headers).map((h) => h.toLowerCase());
  assert.ok(!names.includes("x-payment") && !names.includes("payment-signature") && !names.includes("authorization"));
});

test("declaration price_mismatch → fail", async () => {
  const r = await sellerLint({
    url: URL_,
    fetch: respond(402, good402Body()),
    declare: { priceAmount: "99999", priceAsset: USDC, network: "base", payTo: PAY_TO },
  });
  assert.equal(r.verdict, "fail");
  assert.equal(r.failReason, "price_mismatch");
});

test("lint never calls vet402.com", async () => {
  const hosts = [];
  const f = async (url, init) => {
    hosts.push(String(url));
    if (String(url).includes("vet402.com")) throw new Error("must not call vet402");
    return respond(402, good402Body())();
  };
  await sellerLint({ url: URL_, fetch: f });
  assert.ok(hosts.every((h) => !h.includes("vet402.com")));
});
