// /connect#celo: one screen from npm install to a Celo x402 payment that vet402 checks first.
// The page and tests/connect-celo-guard.test.ts read these strings.
// The hook lines and what the page says about them match @vet402/sdk 0.16.0 (packages/sdk/src/before-payment.ts).
// Monthly count comes from BILLING_PLANS, the same source /signup reads.
import { FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT } from "@/lib/billing/seller-watch-limits";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { VERDICT_DOCS, VERDICT_WARN_PREFIX } from "@/lib/decision/rules-text";
import { VERDICT_WARN_PAYMENT_GUARDS_SENTENCE } from "@/lib/decision/warn-payment-guards";

export const CONNECT_CELO_ID = "celo";

export const CONNECT_CELO_HEADING = "Check a Celo seller before your agent pays";

export const CONNECT_CELO_STEPS = [
  "Install the vet402 SDK next to the x402 client. No key is needed for this check.",
  "Put the key of the paying wallet in EVM_PRIVATE_KEY, a server environment variable. Register the hook once. It runs after your client picks a payment option and before your wallet signs.",
  "To read a seller's record in your own app, get a free key and call GET /api/v1/decision.",
] as const;

export const CONNECT_CELO_SDK_VERSION = "0.16.0";

export const CONNECT_CELO_INSTALL = `npm install @vet402/sdk@${CONNECT_CELO_SDK_VERSION} @x402/fetch @x402/evm viem`;

export const CONNECT_CELO_HOOK_LINE = "client.onBeforePaymentCreation(vet402BeforePaymentHook());";

export const CONNECT_CELO_HOOK_LINE_KEYED =
  'client.onBeforePaymentCreation(vet402BeforePaymentHook({ apiKey: process.env["VET402_API_KEY"] }));';

export const CONNECT_CELO_CODE = `import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";
import { vet402BeforePaymentHook } from "@vet402/sdk";

const signer = privateKeyToAccount(process.env["EVM_PRIVATE_KEY"] as \`0x\${string}\`);
const client = new x402Client().register("eip155:42220", new ExactEvmScheme(signer));
${CONNECT_CELO_HOOK_LINE}
export const payFetch = wrapFetchWithPayment(fetch, client);`;

export const CONNECT_CELO_STOPS =
  "The payment stops before signing when the verdict is BLOCK, or when vet402 reports that the payTo, amount, or asset of the chosen option does not match its record. That includes price_unverified, when vet402 cannot compare the amount, evidence_unavailable, when vet402 has no delivered terms to compare with, and payee_unverified_on_rail, when vet402 has not seen that payTo deliver on this network. The error names the reason code. The hook checks the option your client chose, by network, asset, amount and payTo. It also stops when it cannot find that option in vet402's answer. It also stops when vet402 answers for the URL and cannot read the payment terms.";

export const CONNECT_CELO_PASSES =
  "The payment goes ahead when the verdict is ALLOW or WARN and the terms match. The hook has no setting that holds a WARN. To hold one until a person decides, call GET /api/v1/check first and pay only on ALLOW. It also goes ahead when vet402 has no record of the URL, or does not answer. vet402 looks the seller up by the resource URL in the 402, which the seller writes. When that URL differs from the URL vet402 paid, vet402 may have no record of it. Pass onUnknown: \"refuse\" to stop when there is no record, and onLookupError: \"refuse\" to stop when vet402 does not answer. The hook does not ask vet402 when the resource URL is missing, is not https, cannot be parsed, or points to a local or private host or to vet402.com. The payment then goes ahead by default. Pass onUnknown: \"refuse\" to stop it.";

export const CONNECT_CELO_MONTHLY = `A free key includes ${BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US")} keyed calls a month.`;

export const CONNECT_CELO_KEY_NOTE =
  "Keep the key in a server environment variable. Leave the key out of browser code.";

export const CONNECT_CELO_KEYED_HEADING = "Use a key on the server";

export const CONNECT_CELO_KEYED_STEPS = [
  "Get a free API key",
  "Put the secret in a server environment variable named VET402_API_KEY.",
  `Use @vet402/sdk ${CONNECT_CELO_SDK_VERSION} or later and replace the hook line above with this one.`,
] as const;

/** One-line change against CONNECT_CELO_CODE above; the connect page shows this snippet beside the keyless sample. */
export const CONNECT_CELO_CODE_KEYED = CONNECT_CELO_HOOK_LINE_KEYED;

export const CONNECT_CELO_KEYED_FACTS =
  "The payment check before signing returns the same verdict with or without a key, except that a wallet on the block list of the key's account returns BLOCK. With a key, each Celo answer that names ALLOW, WARN, or BLOCK is counted in the public monthly totals, which show a chain once 3 owners are counted. It does not use up the monthly keyed calls of your plan.";

/** Order 5 (Celo): the alert that already exists. Shown only while seller watches are open (paidChangeNotifyEnabled). */
export const CONNECT_CELO_WATCH = `A free key can also watch ${FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT} seller hosts. The key owner gets one email when the payTo or the delivery verdict of a watched seller changes.`;

// VERDICT_DOCS.WARN ends with payment-guard defaults. The hook on this page lets a WARN pay, so that sentence is left out here.
const WARN_GUARD_SENTENCE = ` ${VERDICT_WARN_PAYMENT_GUARDS_SENTENCE}`;
const CELO_WARN_DOC = VERDICT_DOCS.WARN.endsWith(WARN_GUARD_SENTENCE)
  ? VERDICT_WARN_PREFIX
  : VERDICT_DOCS.WARN;

export const CONNECT_CELO_VERDICTS = `recommendation is ALLOW, WARN or BLOCK. ALLOW: ${VERDICT_DOCS.ALLOW} WARN: ${CELO_WARN_DOC} The hook above lets a WARN pay only when vet402 has delivered terms that match the chosen option. BLOCK: ${VERDICT_DOCS.BLOCK}`;
