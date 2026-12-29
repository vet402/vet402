// /connect#celo shows the vet402BeforePaymentHook line for an @x402 client on Celo.
// The hook is run here through the @x402/core client that @x402/fetch wraps, with fake answers and no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { VERDICT_DOCS } from "@/lib/decision/rules-text";
import { VERDICT_WARN_PAYMENT_GUARDS_SENTENCE } from "@/lib/decision/warn-payment-guards";
import * as celo from "@/lib/connect/celo-guard";
import { vet402BeforePaymentHook, type Vet402BeforePaymentHookOptions } from "../packages/sdk/src/before-payment";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const PAY_TO = "0x000000000000000000000000000000000000dEaD";
const CELO = "eip155:42220";

const required = {
  x402Version: 2,
  resource: { url: "https://seller.example/x" },
  accepts: [
    {
      scheme: "exact",
      network: CELO,
      amount: "1000",
      asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
      payTo: PAY_TO,
      maxTimeoutSeconds: 60,
      extra: { name: "USDC", version: "2" },
    },
  ],
};

/** Signs one 402 through a client that carries the hook. Returns how many payloads were made and what stopped it. */
async function sign(
  answer: (body: string) => Response,
  options: Vet402BeforePaymentHookOptions = {},
  resourceUrl: string | undefined = required.resource.url,
) {
  const asked: string[] = [];
  const client = new x402Client().register(CELO, new ExactEvmScheme(privateKeyToAccount(generatePrivateKey())));
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push(String(url));
    return answer(String(init?.body));
  }) as typeof fetch;
  client.onBeforePaymentCreation(vet402BeforePaymentHook({ ...options, fetch: fetchImpl }) as never);
  try {
    await client.createPaymentPayload({ ...required, resource: { url: resourceUrl } } as never);
    return { signed: 1, asked, stopped: "" };
  } catch (error) {
    return { signed: 0, asked, stopped: error instanceof Error ? error.message : String(error) };
  }
}

const accept = (terms_match: boolean | null, reason_codes: string[] = []) => [
  {
    index: 0,
    pay_to: PAY_TO,
    network: CELO,
    scheme: "exact",
    asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
    amount: "1000",
    terms_match,
    reason_codes,
  },
];
const verdict = (recommendation: string | null, accepts: unknown, over: object = {}) => () =>
  Response.json({ recommendation, reason_codes: [], accepts, ...over });

test("ALLOW and WARN with matching terms sign, after one presign read", async () => {
  for (const word of ["ALLOW", "WARN"]) {
    const r = await sign(verdict(word, accept(true)));
    assert.equal(r.signed, 1, `${word}: ${r.stopped}`);
    // Since SDK 0.15.0 the hook names the chain the client selected.
    assert.deepEqual(r.asked, ["https://vet402.com/api/v1/check/presign?network=eip155%3A42220"]);
  }
});

test("BLOCK stops before signing and names the reason code", async () => {
  const r = await sign(verdict("BLOCK", accept(true), { reason_codes: ["l0_fail"] }));
  assert.equal(r.signed, 0);
  assert.match(r.stopped, /BLOCK.*l0_fail/);
});

test("a payTo, amount or asset mismatch stops before signing and names the reason code", async () => {
  for (const code of ["payee_mismatch", "price_above_declared", "chain_or_asset_mismatch"]) {
    const r = await sign(verdict("ALLOW", accept(false, [code])));
    assert.equal(r.signed, 0, code);
    assert.ok(r.stopped.includes(code), r.stopped);
  }
});

test("no record and no answer sign by default, and each has its own refuse option, as the page says", async () => {
  const unlisted = verdict(null, accept(null), { not_in_catalog: true });
  const broken = () => new Response("x", { status: 500 });
  assert.equal((await sign(unlisted)).signed, 1);
  assert.equal((await sign(broken)).signed, 1);
  assert.equal((await sign(unlisted, { onUnknown: "refuse" })).signed, 0);
  assert.equal((await sign(broken, { onLookupError: "refuse" })).signed, 0);
  assert.equal((await sign(unlisted, { onLookupError: "refuse" })).signed, 1);
  assert.equal((await sign(broken, { onUnknown: "refuse" })).signed, 1);
  assert.match(celo.CONNECT_CELO_PASSES, /goes ahead when vet402 has no record of the URL, or does not answer\./);
});

test("payment terms vet402 cannot read stop the payment when it answers for the URL, as the page says", async () => {
  // The first read carries the terms of the 402. The read of the URL alone carries an empty accept.
  const termsUnread = (body: string) =>
    body.includes(PAY_TO) ? Response.json({ error: "invalid_challenge" }, { status: 400 }) : verdict("ALLOW", accept(null))();
  const r = await sign(termsUnread);
  assert.equal(r.signed, 0);
  assert.ok(r.stopped.includes("payment_terms_not_read"), r.stopped);
  assert.match(celo.CONNECT_CELO_STOPS, /also stops when vet402 answers for the URL and cannot read the payment terms\./);
});

test("the install line and the keyed step name the SDK version of this repo", () => {
  const { version } = JSON.parse(read("packages/sdk/package.json")) as { version: string };
  assert.ok(celo.CONNECT_CELO_INSTALL.includes(`@vet402/sdk@${version} `), celo.CONNECT_CELO_INSTALL);
  assert.ok(celo.CONNECT_CELO_KEYED_STEPS[2].includes(`@vet402/sdk ${version} or later`), celo.CONNECT_CELO_KEYED_STEPS[2]);
});

test("the page prints every Celo string, before the chooser", () => {
  const page = read("src/app/connect/page.tsx");
  const section = page.slice(page.indexOf("id={CONNECT_CELO_ID}"), page.indexOf("<ConnectChooser"));
  assert.equal(celo.CONNECT_CELO_ID, "celo");
  const skip = new Set(["CONNECT_CELO_HOOK_LINE", "CONNECT_CELO_HOOK_LINE_KEYED", "CONNECT_CELO_SDK_VERSION"]);
  for (const name of Object.keys(celo)) {
    if (skip.has(name)) continue;
    assert.ok(section.includes(`{${name}`), name);
  }
  assert.ok(celo.CONNECT_CELO_CODE.includes(celo.CONNECT_CELO_HOOK_LINE));
  assert.ok(celo.CONNECT_CELO_CODE_KEYED.includes(celo.CONNECT_CELO_HOOK_LINE_KEYED));
  assert.match(celo.CONNECT_CELO_CODE, /register\("eip155:42220"/);
  assert.doesNotMatch(read("src/lib/connect/celo-guard.ts"), /CONNECT_CELO_CURL/);
  assert.match(section, /connectCeloDecisionCurl/);
  assert.match(read("src/app/connect/page.tsx"), /getCeloPublicExample/);
});

test("the keyed hook line matches the workspace SDK apiKey option", () => {
  const sdk = read("packages/sdk/src/before-payment.ts");
  assert.match(sdk, /apiKey\?: string/);
  assert.equal(
    celo.CONNECT_CELO_HOOK_LINE_KEYED,
    'client.onBeforePaymentCreation(vet402BeforePaymentHook({ apiKey: process.env["VET402_API_KEY"] }));',
  );
});

test("the monthly count and the verdict words come from their sources", () => {
  assert.ok(celo.CONNECT_CELO_MONTHLY.includes(BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US")));
  assert.doesNotMatch(read("src/lib/connect/celo-guard.ts"), /\b3,?000\b/);
  for (const word of ["ALLOW", "BLOCK"] as const) assert.ok(celo.CONNECT_CELO_VERDICTS.includes(VERDICT_DOCS[word]));
  // The hook on this page lets a WARN pay, so the page must not repeat the sentence about guards that refuse one.
  const guardTail = ` ${VERDICT_WARN_PAYMENT_GUARDS_SENTENCE}`;
  assert.ok(VERDICT_DOCS.WARN.endsWith(guardTail), "WARN doc changed: recheck the Celo section");
  assert.ok(celo.CONNECT_CELO_VERDICTS.includes(VERDICT_DOCS.WARN.replace(guardTail, "")));
  assert.doesNotMatch(celo.CONNECT_CELO_VERDICTS, /refuse a WARN/);
  assert.equal(celo.CONNECT_CELO_VERDICTS.includes(VERDICT_WARN_PAYMENT_GUARDS_SENTENCE), false);
  assert.match(celo.CONNECT_CELO_VERDICTS, /lets a WARN pay only when vet402 has delivered terms that match the chosen option\./);
  assert.match(celo.CONNECT_CELO_PASSES, /onUnknown: "refuse" to stop when there is no record, and onLookupError: "refuse" to stop when vet402 does not answer/);
});

test("public English: no we/our/us, dash, semicolon or ', not '", () => {
  const prose = [
    celo.CONNECT_CELO_HEADING,
    ...celo.CONNECT_CELO_STEPS,
    celo.CONNECT_CELO_STOPS,
    celo.CONNECT_CELO_PASSES,
    celo.CONNECT_CELO_MONTHLY,
    celo.CONNECT_CELO_KEY_NOTE,
    celo.CONNECT_CELO_KEYED_HEADING,
    ...celo.CONNECT_CELO_KEYED_STEPS,
    celo.CONNECT_CELO_KEYED_FACTS,
    celo.CONNECT_CELO_WATCH,
  ];
  for (const p of prose) assert.doesNotMatch(p, /\b(we|our|us)\b|[–—;]|, not /i, p);
});

test("price_unverified on the chosen option stops before signing, as the page says", async () => {
  const r = await sign(verdict("ALLOW", accept(false, ["price_unverified"])));
  assert.equal(r.signed, 0);
  assert.ok(r.stopped.includes("price_unverified"), r.stopped);
  assert.match(celo.CONNECT_CELO_STOPS, /price_unverified/);
});

test("with two rows for the same payTo, the chosen option decides, as the page says", async () => {
  const usdcBase = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const twoRows = [
    {
      index: 0,
      pay_to: PAY_TO,
      network: "eip155:8453",
      scheme: "exact",
      asset: usdcBase,
      amount: "1000",
      terms_match: false,
      reason_codes: ["price_above_declared"],
    },
    {
      index: 1,
      pay_to: PAY_TO,
      network: CELO,
      scheme: "exact",
      asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
      amount: "1000",
      terms_match: true,
      reason_codes: [],
    },
  ];
  assert.equal((await sign(verdict("ALLOW", twoRows))).signed, 1);
  assert.match(celo.CONNECT_CELO_STOPS, /checks the option your client chose/);
});

test("the keyless step strings are unchanged", () => {
  const expected = [
    "Install the vet402 SDK next to the x402 client. No key is needed for this check.",
    "Put the key of the paying wallet in EVM_PRIVATE_KEY, a server environment variable. Register the hook once. It runs after your client picks a payment option and before your wallet signs.",
    "To read a seller's record in your own app, get a free key and call GET /api/v1/decision.",
  ];
  assert.deepEqual([...celo.CONNECT_CELO_STEPS], expected);
});

test("the code names EVM_PRIVATE_KEY as a hex key and the steps say where it lives", () => {
  assert.ok(celo.CONNECT_CELO_CODE.includes('process.env["EVM_PRIVATE_KEY"] as `0x${string}`'));
  assert.match(celo.CONNECT_CELO_STEPS[1], /EVM_PRIVATE_KEY, a server environment variable/);
  assert.match(celo.CONNECT_CELO_PASSES, /resource URL in the 402, which the seller writes/);
});

test("a WARN with no delivered terms stops on evidence_unavailable, as the page says", async () => {
  const r = await sign(verdict("WARN", accept(false, ["evidence_unavailable"])));
  assert.equal(r.signed, 0);
  assert.ok(r.stopped.includes("evidence_unavailable"), r.stopped);
  for (const code of ["evidence_unavailable", "payee_unverified_on_rail"]) assert.ok(celo.CONNECT_CELO_STOPS.includes(code), code);
});

test("payee_unverified_on_rail on the chosen option stops before signing", async () => {
  const r = await sign(verdict("ALLOW", accept(false, ["payee_unverified_on_rail"])));
  assert.equal(r.signed, 0);
  assert.ok(r.stopped.includes("payee_unverified_on_rail"), r.stopped);
});

test("a resource URL the hook does not look up is not sent to vet402 and follows onUnknown, as the page says", async () => {
  for (const url of ["", "http://seller.example/x", "http://127.0.0.1/x", "https://10.0.0.1/x", "https://vet402.com/x", "ftp://seller.example/x", "not a url"]) {
    const r = await sign(verdict("BLOCK", accept(true)), { onUnknown: "refuse" }, url);
    assert.equal(r.signed, 0, url);
    assert.ok(r.stopped.includes("url_not_looked_up"), r.stopped);
    assert.deepEqual(r.asked, [], url);
    const open = await sign(verdict("BLOCK", accept(true)), {}, url);
    assert.equal(open.signed, 1, `${url}: ${open.stopped}`);
    assert.deepEqual(open.asked, [], url);
  }
  assert.match(celo.CONNECT_CELO_PASSES, /does not ask vet402 when the resource URL is missing, is not https, cannot be parsed, or points to a local or private host or to vet402\.com\. The payment then goes ahead by default\. Pass onUnknown: "refuse" to stop it\./);
  assert.doesNotMatch(celo.CONNECT_CELO_PASSES, /goes ahead even with onUnknown/);
});

test("the alert line names the free limit of the code and the page shows it only while seller watches are open", async () => {
  const { FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT } = await import("@/lib/billing/seller-watch-limits");
  assert.ok(celo.CONNECT_CELO_WATCH.includes(`watch ${FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT} seller hosts`));
  const { readFileSync } = await import("node:fs");
  const page = readFileSync("src/app/connect/page.tsx", "utf8");
  assert.match(page, /paidChangeNotifyEnabled\(\) \? \(\s*<p className=\{styles\.intro\}>\s*\{CONNECT_CELO_WATCH\}/);
});
