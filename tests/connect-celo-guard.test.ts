// /connect#celo: Celo x402 buyers finish key, curl, and the @x402/fetch hook on one screen.
// The published guard string is written to a temp file and run against a fake seller and a fake vet402.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { VERDICT_DOCS } from "@/lib/decision/rules-text";
import {
  CONNECT_CELO_CURL,
  CONNECT_CELO_FAIL_OPEN,
  CONNECT_CELO_GUARD,
  CONNECT_CELO_HEADING,
  CONNECT_CELO_HOOK_LINE,
  CONNECT_CELO_ID,
  CONNECT_CELO_KEYLESS,
  CONNECT_CELO_KEY_NOTE,
  CONNECT_CELO_MISSING_URL,
  CONNECT_CELO_MONTHLY,
  CONNECT_CELO_PAYTO,
  CONNECT_CELO_STEPS,
  CONNECT_CELO_VERDICTS,
  FREE_MONTHLY_SCORE_LOOKUPS,
} from "@/lib/connect/celo-guard";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const CELO_PAY_TO = "0x000000000000000000000000000000000000dEaD";
const OTHER_PAY_TO = "0x000000000000000000000000000000000000bEEF";
const CELO_NETWORK = "eip155:42220";
const BASE_NETWORK = "eip155:8453";
const SELLER_URL = "https://gateway.usebuy.ai/chainstack/celo";

type VetMode =
  | { kind: "json"; status: number; body: unknown }
  | { kind: "text"; status: number; body: string }
  | { kind: "hang" };

function listen(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : 0);
    });
  });
}

function close(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}

async function loadPublishedGuard(): Promise<(method?: string) => (ctx: unknown) => Promise<unknown>> {
  const dir = mkdtempSync(join(tmpdir(), "vet402-celo-guard-"));
  const file = join(dir, "vet402-guard.mjs");
  writeFileSync(file, CONNECT_CELO_GUARD);
  const mod = (await import(pathToFileURL(file).href)) as {
    vet402Guard: (method?: string) => (ctx: unknown) => Promise<unknown>;
  };
  assert.equal(typeof mod.vet402Guard, "function");
  return mod.vet402Guard;
}

function paymentRequired(opts: { url?: string | null; payTo?: string; network?: string }) {
  const accepts = [
    {
      scheme: "exact",
      network: opts.network ?? CELO_NETWORK,
      amount: "1000",
      asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
      payTo: opts.payTo ?? CELO_PAY_TO,
      maxTimeoutSeconds: 60,
      extra: { name: "USDC", version: "2" },
    },
  ];
  if (opts.url === null) return { x402Version: 2, accepts };
  return { x402Version: 2, resource: { url: opts.url ?? SELLER_URL }, accepts };
}

async function payOnce(opts: {
  vet: VetMode;
  key: string;
  seller?: { url?: string | null; payTo?: string; network?: string };
}): Promise<{ outcome: string; signed: number; lookups: string[] }> {
  const lookups: string[] = [];
  let signed = 0;
  const vet = createServer((q: IncomingMessage, r: ServerResponse) => {
    lookups.push(q.url ?? "");
    if (opts.vet.kind === "hang") return;
    if (opts.vet.kind === "text") {
      r.statusCode = opts.vet.status;
      r.setHeader("content-type", "text/plain");
      r.end(opts.vet.body);
      return;
    }
    r.statusCode = opts.vet.status;
    r.setHeader("content-type", "application/json");
    r.end(JSON.stringify(opts.vet.body));
  });
  const sell = createServer((q: IncomingMessage, r: ServerResponse) => {
    if (q.headers["payment-signature"]) {
      signed++;
      r.end("paid content");
      return;
    }
    const pr = paymentRequired(opts.seller ?? {});
    r.statusCode = 402;
    r.setHeader("PAYMENT-REQUIRED", Buffer.from(JSON.stringify(pr)).toString("base64"));
    r.end("{}");
  });
  const vetPort = await listen(vet);
  const sellPort = await listen(sell);
  const prevApi = process.env.VET402_API;
  const prevKey = process.env.VET402_API_KEY;
  process.env.VET402_API = `http://127.0.0.1:${vetPort}`;
  process.env.VET402_API_KEY = opts.key;
  try {
    const vet402Guard = await loadPublishedGuard();
    const account = privateKeyToAccount(generatePrivateKey());
    const client = new x402Client().register("eip155:*", new ExactEvmScheme(account));
    client.onBeforePaymentCreation(vet402Guard("POST") as never);
    const http = new x402HTTPClient(client);
    const url = `http://127.0.0.1:${sellPort}/`;
    const first = await fetch(url, { method: "POST" });
    if (first.status !== 402) return { outcome: `${first.status} ${await first.text()}`, signed, lookups };
    const header = first.headers.get("PAYMENT-REQUIRED") ?? "";
    const required = http.getPaymentRequiredResponse((name) => (name.toLowerCase() === "payment-required" ? header : null), {});
    try {
      const payload = await http.createPaymentPayload(required);
      const signedHeaders = http.encodePaymentSignatureHeader(payload);
      const paid = await fetch(url, { method: "POST", headers: signedHeaders });
      return { outcome: `${paid.status} ${await paid.text()}`, signed, lookups };
    } catch (e) {
      return { outcome: `stopped: ${e instanceof Error ? e.message : String(e)}`, signed, lookups };
    }
  } finally {
    process.env.VET402_API = prevApi;
    process.env.VET402_API_KEY = prevKey;
    await close(vet);
    await close(sell);
  }
}

function allowBody(over: Record<string, unknown> = {}) {
  return {
    recommendation: "ALLOW",
    reason_codes: ["l1_delivered"],
    verified_terms: { network: CELO_NETWORK, pay_to: CELO_PAY_TO },
    l1_purchases: [{ purchase_id: "p1" }],
    ...over,
  };
}

test("FREE_MONTHLY_SCORE_LOOKUPS is BILLING_PLANS.free.monthlyLimit, and /connect#celo prints that value", () => {
  assert.equal(FREE_MONTHLY_SCORE_LOOKUPS, BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US"));
  assert.equal(CONNECT_CELO_MONTHLY.includes(FREE_MONTHLY_SCORE_LOOKUPS), true);
  assert.doesNotMatch(read("src/lib/connect/celo-guard.ts"), /\b3,?000\b/);
  const page = read("src/app/connect/page.tsx");
  assert.match(page, /id=\{CONNECT_CELO_ID\}|id="celo"/);
  assert.ok(page.includes("CONNECT_CELO_HEADING"));
  assert.ok(page.includes("CONNECT_CELO_MONTHLY") || page.includes("FREE_MONTHLY_SCORE_LOOKUPS"));
  const celoAt = page.indexOf("CONNECT_CELO_HEADING");
  const chooserAt = page.indexOf("<ConnectChooser");
  assert.ok(celoAt > 0 && chooserAt > celoAt, "celo section sits before ConnectChooser");
  assert.equal(CONNECT_CELO_ID, "celo");
  assert.equal(CONNECT_CELO_HEADING, "Check a Celo seller before your agent pays");
});

test("the Celo section has three steps: signup, curl, and the @x402/fetch hook", () => {
  assert.equal(CONNECT_CELO_STEPS.length, 3);
  assert.match(CONNECT_CELO_STEPS[0]!, /\/signup|CONNECT_SIGNUP/);
  assert.match(CONNECT_CELO_CURL, /\/api\/v1\/decision\?/);
  assert.match(CONNECT_CELO_CURL, /eip155%3A42220|eip155:42220/);
  assert.match(CONNECT_CELO_CURL, /Authorization: Bearer/);
  assert.match(CONNECT_CELO_HOOK_LINE, /onBeforePaymentCreation/);
  assert.match(CONNECT_CELO_HOOK_LINE, /@x402\/fetch|vet402Guard/);
  const page = read("src/app/connect/page.tsx");
  assert.ok(page.includes("CONNECT_CELO_CURL"));
  assert.ok(page.includes("CONNECT_CELO_GUARD"));
  assert.ok(page.includes("MonoCode"));
  assert.ok(page.includes("CONNECT_SIGNUP_HREF"));
});

test("BLOCK WARN ALLOW on /connect#celo use VERDICT_DOCS, and the missing-url path is stated", () => {
  const blob = [
    CONNECT_CELO_HEADING,
    CONNECT_CELO_MONTHLY,
    CONNECT_CELO_KEY_NOTE,
    CONNECT_CELO_MISSING_URL,
    CONNECT_CELO_KEYLESS,
    CONNECT_CELO_VERDICTS,
    ...CONNECT_CELO_STEPS,
  ].join("\n");
  assert.ok(blob.includes(VERDICT_DOCS.BLOCK));
  assert.ok(blob.includes(VERDICT_DOCS.WARN));
  assert.ok(blob.includes(VERDICT_DOCS.ALLOW));
  assert.match(CONNECT_CELO_MISSING_URL, /resource\.url/);
  assert.match(CONNECT_CELO_MISSING_URL, /goes ahead|payment goes ahead/);
  assert.match(CONNECT_CELO_KEY_NOTE, /environment variable/);
  assert.match(CONNECT_CELO_KEY_NOTE, /browser/);
  assert.match(CONNECT_CELO_KEYLESS, /vet402BeforePaymentHook/);
  assert.match(CONNECT_CELO_KEYLESS, /\/api\/v1\/check\/presign/);
  assert.match(CONNECT_CELO_KEYLESS, /payTo|pay_to|payee/);
  assert.match(CONNECT_CELO_KEYLESS, /monthly/);
  assert.match(CONNECT_CELO_KEYLESS, /history|l1_purchases|purchase/);
});

test("public English on the Celo section: no we/our/us, no dash, no semicolon, no ', not '", () => {
  const prose = [
    CONNECT_CELO_HEADING,
    CONNECT_CELO_MONTHLY,
    CONNECT_CELO_KEY_NOTE,
    CONNECT_CELO_MISSING_URL,
    CONNECT_CELO_KEYLESS,
    CONNECT_CELO_FAIL_OPEN,
    CONNECT_CELO_PAYTO,
    CONNECT_CELO_VERDICTS,
    ...CONNECT_CELO_STEPS,
  ];
  for (const p of prose) {
    assert.doesNotMatch(p, /\b(we|our|us)\b/i, p);
    assert.doesNotMatch(p, /[\u2013\u2014]/, p);
    assert.doesNotMatch(p, /;/, p);
    assert.doesNotMatch(p, /\bsafe(ly)?\b/i, p);
  }
  const written = prose.filter((p) => p !== CONNECT_CELO_VERDICTS);
  for (const p of written) assert.doesNotMatch(p, /, not /i, p);
  assert.equal(CONNECT_CELO_VERDICTS.includes(VERDICT_DOCS.WARN), true);
});

test("@x402/fetch hook context is paymentRequired plus selectedRequirements.payTo and network", () => {
  const types = read("node_modules/@x402/core/dist/esm/x402Client-exsrN-xv.d.mts");
  assert.match(types, /interface PaymentCreationContext \{\s*paymentRequired: PaymentRequired;\s*selectedRequirements: PaymentRequirements;/);
  assert.match(types, /type BeforePaymentCreationHook = \(context: PaymentCreationContext\)/);
  assert.match(types, /payTo: string;/);
  assert.match(types, /network: Network;/);
  assert.match(types, /interface ResourceInfo \{\s*url: string;/);
  assert.match(CONNECT_CELO_GUARD, /paymentRequired/);
  assert.match(CONNECT_CELO_GUARD, /selectedRequirements/);
});

test("published @vet402/sdk still exports vet402BeforePaymentHook that posts presign and checks payTo", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync: mkdtemp, mkdirSync } = await import("node:fs");
  const dir = mkdtemp(join(tmpdir(), "vet402-sdk-pub-"));
  execFileSync("npm", ["pack", "@vet402/sdk@0.11.0", "--pack-destination", dir], { encoding: "utf8" });
  mkdirSync(join(dir, "pkg"));
  execFileSync("tar", ["-xzf", join(dir, "vet402-sdk-0.11.0.tgz"), "-C", join(dir, "pkg")]);
  const published = JSON.parse(readFileSync(join(dir, "pkg/package/package.json"), "utf8")) as { version: string };
  assert.equal(published.version, "0.11.0");
  const dts = readFileSync(join(dir, "pkg/package/dist/index.d.ts"), "utf8");
  assert.match(dts, /vet402BeforePaymentHook/);
  const hook = readFileSync(join(dir, "pkg/package/dist/before-payment.js"), "utf8");
  assert.match(hook, /\/check\/presign/);
  assert.match(hook, /terms_match/);
  assert.match(hook, /payTo/);
  const repo = JSON.parse(read("packages/sdk/package.json")) as { version: string };
  assert.ok(repo.version === "0.12.0" || repo.version === published.version);
});

test("keyed GET /api/v1/decision spends the monthly unit, and presign stays keyless and uncounted", () => {
  const route = read("src/lib/api/keyless-check-route.ts");
  assert.match(route, /usageRoute === "rest:decision"/);
  assert.match(route, /applyRateLimit\(ctx, 1\)/);
  const decision = read("src/app/api/v1/decision/route.ts");
  assert.match(decision, /handleKeylessCheckRoute\(request, "rest:decision"\)/);
  const presign = read("src/app/api/v1/check/presign/route.ts");
  assert.match(presign, /鍵なし/);
  const daily = read("src/lib/api/keyless-check-route.ts");
  assert.match(daily, /presign・resolve・check_x402_seller は数えない/);
  const check = read("src/lib/mcp/tools.ts");
  assert.match(check, /l1_purchases: purchases/);
  assert.match(check, /verified_terms: vt/);
});

test("ALLOW with matching payTo signs, and the lookup carries the seller url", async () => {
  const r = await payOnce({
    key: "k",
    vet: { kind: "json", status: 200, body: allowBody() },
  });
  assert.equal(r.signed, 1, r.outcome);
  assert.match(r.outcome, /^200 /);
  assert.equal(r.lookups.length, 1);
  assert.match(r.lookups[0]!, /url=https%3A%2F%2Fgateway\.usebuy\.ai%2Fchainstack%2Fcelo/);
  assert.doesNotMatch(r.lookups[0]!, /url=$|url=&/);
});

test("WARN with matching payTo signs", async () => {
  const r = await payOnce({
    key: "k",
    vet: { kind: "json", status: 200, body: allowBody({ recommendation: "WARN", reason_codes: ["l1_stale"] }) },
  });
  assert.equal(r.signed, 1, r.outcome);
});

test("BLOCK stops before signing", async () => {
  const r = await payOnce({
    key: "k",
    vet: { kind: "json", status: 200, body: allowBody({ recommendation: "BLOCK", reason_codes: ["l1_undelivered"] }) },
  });
  assert.equal(r.signed, 0, r.outcome);
  assert.match(r.outcome, /stopped:.*BLOCK/);
});

test("same network and a different payTo stops, and 0x case does not matter", async () => {
  const r = await payOnce({
    key: "k",
    seller: { payTo: CELO_PAY_TO.toLowerCase() },
    vet: {
      kind: "json",
      status: 200,
      body: allowBody({ verified_terms: { network: CELO_NETWORK, pay_to: OTHER_PAY_TO.toUpperCase() } }),
    },
  });
  assert.equal(r.signed, 0, r.outcome);
  assert.match(r.outcome, /stopped:.*payTo differs from the last delivered purchase/);
  assert.doesNotMatch(r.outcome, /BLOCK/);
});

test("a payTo mismatch on another network does not stop", async () => {
  const r = await payOnce({
    key: "k",
    vet: {
      kind: "json",
      status: 200,
      body: allowBody({ verified_terms: { network: BASE_NETWORK, pay_to: OTHER_PAY_TO } }),
    },
  });
  assert.equal(r.signed, 1, r.outcome);
});

test("a 402 with no resource.url skips the lookup and the payment goes ahead", async () => {
  const r = await payOnce({
    key: "k",
    seller: { url: null },
    vet: { kind: "json", status: 200, body: allowBody({ recommendation: "BLOCK" }) },
  });
  assert.equal(r.lookups.length, 0, r.lookups.join(","));
  assert.equal(r.signed, 1, r.outcome);
});

test("HTTP 429 from vet402 lets the payment go ahead", async () => {
  const r = await payOnce({
    key: "k",
    vet: { kind: "json", status: 429, body: { error: "rate_limited" } },
  });
  assert.equal(r.signed, 1, r.outcome);
});

test("a body that is not JSON lets the payment go ahead", async () => {
  const r = await payOnce({
    key: "k",
    vet: { kind: "text", status: 200, body: "not-json" },
  });
  assert.equal(r.signed, 1, r.outcome);
});

test("a 5 second timeout lets the payment go ahead", { timeout: 12_000 }, async () => {
  const started = Date.now();
  const r = await payOnce({
    key: "k",
    vet: { kind: "hang" },
  });
  const elapsed = Date.now() - started;
  assert.equal(r.signed, 1, r.outcome);
  assert.ok(elapsed >= 4_500, `timeout returned too fast: ${elapsed}ms`);
  assert.ok(elapsed < 10_000, `timeout waited too long: ${elapsed}ms`);
});

test("no key skips the lookup and the payment goes ahead", async () => {
  const r = await payOnce({
    key: "",
    vet: { kind: "json", status: 200, body: allowBody({ recommendation: "BLOCK" }) },
  });
  assert.equal(r.lookups.length, 0);
  assert.equal(r.signed, 1, r.outcome);
});

test("375px: connect CSS keeps the page and code from spilling sideways", () => {
  const css = read("src/app/connect/connect.module.css");
  assert.match(css, /\.page \{[\s\S]*max-width:\s*46rem/);
  assert.match(css, /@media \(max-width:\s*640px\) \{\s*\.page \{\s*padding:\s*16px;/);
  assert.match(css, /\.article \{[\s\S]*min-width:\s*0/);
  assert.match(css, /\.code \{[\s\S]*max-width:\s*100%/);
  assert.match(css, /\.code \{[\s\S]*overflow-x:\s*auto/);
  assert.match(css, /\.codeWrap \{[\s\S]*min-width:\s*0/);
  const page = read("src/app/connect/page.tsx");
  assert.match(page, /styles\.page/);
  assert.match(page, /styles\.article/);
});
