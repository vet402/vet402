// 2026-12-28: the legal pages describe what the code stores, sends and charges. Each test reads the page text and
// the code value it depends on, so a change on one side fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { URL_PREFIX_USAGE_ROUTE } from "@/lib/api/client-usage";
import { callerHashHex } from "@/lib/api/keyless-callers";
import { APPROVAL_HEADER_TTL_MS, APPROVAL_TTL_MS } from "@/lib/approve/constants";
import { x402Payments } from "@/lib/db/schema";
import { lookupCallerHash, lookupCallerMaterial } from "@/lib/decision/lookup-caller";
import { KEY_ISSUANCE_MAIL_SUBJECT, buildKeyIssuanceMail } from "@/lib/onboarding/key-issuance-mail";

const page = (name: string) =>
  readFileSync(`src/app/legal/${name}/page.tsx`, "utf8")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\{" "\}/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, " ");
const privacy = page("privacy");
const terms = page("terms");
const notice = page("notice");

test("privacy: the caller digest formula is the one the code computes", () => {
  const salt = "ab".repeat(32);
  const want = createHash("sha256")
    .update(Buffer.concat([Buffer.from(salt, "hex"), Buffer.from("203.0.113.9\nagent/1")]))
    .digest("hex");
  assert.equal(callerHashHex(salt, "203.0.113.9", "agent/1"), want);
  assert.match(privacy, /sha256\(salt \+ IP address \+ line break \+ User-Agent\)/);
  assert.equal(privacy.match(/sha256\(salt \+ IP address \+ line break\)/g)?.length, 2);
});

test("privacy: distinct decision callers are key owners, with one hash across days", () => {
  assert.equal(lookupCallerMaterial({ apiKeyId: null, ip: "203.0.113.9" }), null);
  const m = lookupCallerMaterial({ apiKeyId: "k", ownerId: "o" });
  assert.ok(m);
  assert.equal(lookupCallerHash(m, "2026-12-27"), lookupCallerHash(m, "2026-12-28"));
  assert.match(privacy, /the same account has the same hash on different days\. Calls without an API key add no row\./);
});

test("privacy: approval links name the signed header and its time limits", () => {
  assert.equal(APPROVAL_TTL_MS, 15 * 60_000);
  assert.equal(APPROVAL_HEADER_TTL_MS, 10 * 60_000);
  assert.match(privacy, /expires after 15 minutes/);
  assert.match(privacy, /cannot be given out later than 10 minutes after the approval/);
  assert.match(privacy, /Payment approval rows have no scheduled deletion/);
});

test("privacy and terms: the API key email is listed, and it does not contain the key", () => {
  const mail = buildKeyIssuanceMail({});
  assert.match(mail.text, /YOUR_KEY/);
  assert.ok(privacy.includes(`"${KEY_ISSUANCE_MAIL_SUBJECT}", with a sample call and without the key`));
  assert.match(terms, /a message with a sample call when an API key is created or replaced/);
  for (const f of ["src/lib/dashboard/signup-core.ts", "src/lib/onboarding/key-issuance-mail.ts"]) {
    assert.match(readFileSync(f, "utf8"), /omitKeyPrefix: true/);
  }
});

test("privacy: rows kept after account deletion are named, and the deletion SQL does not touch them", () => {
  const sql = readFileSync("src/lib/db/account-deletion.ts", "utf8").replace(/^\s*(\/\/|\*).*$/gm, "");
  for (const table of ["api_usage", "owner_usage", "quota_notices", "verdict_outcomes", "x402_payments"]) {
    assert.ok(privacy.includes(table), table);
    assert.ok(!sql.includes(table), table);
  }
  assert.match(privacy, /Deleting your account also leaves these records/);
});

test("privacy: stored repeat answers name the header, the route and the 10 minutes", () => {
  assert.match(privacy, /decision_idempotency.{0,120}API key to \/api\/v1\/resources\/.{0,20}\/decision carries an Idempotency-Key header/);
  assert.match(privacy, /The same request gets that answer for 10 minutes/);
});

test("privacy: Dexter and Robinhood Chain wording follows the USDG lane flag", () => {
  assert.match(privacy, /const usdgLaneOpen = rwaUsdgLaneOpen\(\)/);
  assert.match(privacy, /usdgLaneOpen \? null : " This payment route is closed at the moment\./);
  assert.match(privacy, /usdgLaneOpen \? null : "The USDG payment route is closed at the moment/);
});

/** Renders the "Paid calls without a subscription" row of the Legal Notice with the current environment. */
async function paidRoutesPayment(): Promise<string> {
  const { default: LegalNoticePage } = await import("@/app/legal/notice/page");
  const store = { forceStatic: true, route: "/legal/notice" } as unknown as Parameters<typeof workAsyncStorage.run>[0];
  const root = await workAsyncStorage.run(store, () => LegalNoticePage());
  const find = (node: ReactNode): ReactElement | null => {
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = find(child);
        if (hit) return hit;
      }
      return null;
    }
    if (!isValidElement<{ id?: string; children?: ReactNode }>(node)) return null;
    return node.props.id === "paid-calls-without-subscription" ? node : find(node.props.children);
  };
  const row = find(root);
  assert.ok(row);
  const p = renderToStaticMarkup(row).match(/<p><strong>Payment:<\/strong>.*?<\/p>/);
  assert.ok(p);
  return p[0].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

const PAY = "Payment: USDC on Base over x402.";
const BASE_CLOSED = "The paid seller check and the paid seller search take no payment on Base at the moment.";
const SOLANA_CLOSED = "Payment in USDC on Solana over MPP is closed at the moment.";
const RAILS = [
  {
    base: true,
    solana: true,
    text: `${PAY} The paid seller check at /api/v1/paid/check can also be paid in USDC on Solana over MPP. The paid seller search and the RWA facts record take USDC on Base.`,
  },
  {
    base: false,
    solana: true,
    text: `${PAY} ${BASE_CLOSED} The paid seller check at /api/v1/paid/check can be paid in USDC on Solana over MPP. The RWA facts record takes USDC on Base.`,
  },
  { base: true, solana: false, text: `${PAY} ${SOLANA_CLOSED}` },
  { base: false, solana: false, text: `${PAY} ${BASE_CLOSED} ${SOLANA_CLOSED}` },
] as const;

for (const { base, solana, text } of RAILS) {
  test(`notice: payment methods with Base ${base ? "open" : "closed"} and Solana ${solana ? "open" : "closed"}`, async () => {
    const env: Record<string, string | undefined> = {
      PAID_CHECK_BASE_PAYTO: base ? "0x000000000000000000000000000000000000dEaD" : undefined,
      PAID_CHECK_SOLANA_RECIPIENT: solana ? "11111111111111111111111111111111" : undefined,
      MPP_SECRET_KEY: solana ? "test-only" : undefined,
      SOLANA_RPC_URL: solana ? "http://127.0.0.1:1" : undefined,
      KEYLESS_DAILY_X402: undefined,
    };
    const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    const apply = (values: Record<string, string | undefined>) => {
      for (const [k, v] of Object.entries(values)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    };
    apply(env);
    try {
      assert.equal(await paidRoutesPayment(), text);
    } finally {
      apply(before);
    }
  });
}

test("notice: the page date is the revision date", () => {
  assert.doesNotMatch(notice, /November 2026/);
});

test("privacy: the sessionStorage items are named, and each one is in the code", () => {
  assert.match(privacy, /sessionStorage for the open tab: a service status message, recent decision answers, a marker that you signed in/);
  const writers = [
    "src/components/site/StatusBanner.tsx",
    "src/components/site/sellers/DecisionAnswer.tsx",
    "src/lib/dashboard/client.ts",
    "src/app/dashboard/billing/page.tsx",
    "src/components/sellers/SellerPlanBrowserPay.tsx",
    "src/lib/observatory/token-page.ts",
  ];
  const found = (readdirSync("src", { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => `src/${f}`)
    .filter((f) => /sessionStorage(\.setItem|\))/.test(readFileSync(f, "utf8").replace(/^\s*(\/\/|\*).*$/gm, "")))
    .sort();
  assert.deepEqual(found, [...writers].sort());
});

test("terms: section 16 names the keyed calls that use the quota", () => {
  assert.doesNotMatch(terms, /quota on the score API/);
  assert.match(terms, /uses one lookup for each URL it accepts/);
  assert.match(readFileSync("src/app/connect/page.tsx", "utf8"), /When you need a key/);
});

test("privacy: checks opened with a seller URL after vet402.com are in the three counts", () => {
  assert.match(privacy, /Since 2026-12-27 it also counts seller checks opened as https:\/\/vet402\.com\/ followed by a seller URL, under the route rest:url-prefix\./);
  assert.match(privacy, /the \/check page, a seller URL put after https:\/\/vet402\.com\/, \/api\/v1\/decision/);
  assert.match(privacy, /and since 2026-12-27 a seller URL put after https:\/\/vet402\.com\/ \(HTTP 429\), counted under the route rest:check\)/);
  assert.equal(URL_PREFIX_USAGE_ROUTE, "rest:url-prefix");
  const route = readFileSync("src/app/check/text/route.ts", "utf8");
  assert.match(route, /handleKeylessCheckRoute\(checkRequest\(request, target\.url\), URL_PREFIX_USAGE_ROUTE, undefined, "rest:check"\)/);
});

test("privacy: a reported payment lists the columns of x402_payments", () => {
  assert.match(privacy, /the amount you reported, the amount read from the chain and whether the two match/);
  assert.match(privacy, /the time of the transaction and the time the report arrived\. The signature is not stored\./);
  assert.ok(x402Payments.onchainAmount && x402Payments.amountVerified && x402Payments.blockTimestamp && x402Payments.createdAt);
  assert.ok(!Object.keys(x402Payments).some((k) => /signature/i.test(k)));
});
