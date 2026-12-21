// /connect#celo: one screen from a Celo x402 key to the first paid call.
// Page and tests read these strings. Monthly count comes from BILLING_PLANS, the same
// source as FREE_MONTHLY_SCORE_LOOKUPS on /signup.
import { BILLING_PLANS } from "@/lib/billing/plans";
import { VERDICT_DOCS } from "@/lib/decision/rules-text";

export const CONNECT_CELO_ID = "celo";

export const CONNECT_CELO_HEADING = "Check a Celo seller before your agent pays";

/** Same figure /signup prints as FREE_MONTHLY_SCORE_LOOKUPS. */
export const FREE_MONTHLY_SCORE_LOOKUPS = BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US");

export const CONNECT_CELO_MONTHLY = `A free key includes ${FREE_MONTHLY_SCORE_LOOKUPS} keyed calls a month.`;

export const CONNECT_CELO_KEY_NOTE =
  "Keep the key in a server environment variable. Leave the key out of browser code.";

export const CONNECT_CELO_STEPS = [
  "Get a free key at /signup. Email only, no card. The key is shown once.",
  "Call GET /api/v1/decision with the Celo seller URL, method POST, and network eip155:42220.",
  "Save the guard and register it on the @x402/fetch client before the first payment.",
] as const;

export const CONNECT_CELO_CURL = [
  `curl -s -H "Authorization: Bearer $VET402_API_KEY" \\`,
  `  "https://vet402.com/api/v1/decision?url=https%3A%2F%2Fgateway.usebuy.ai%2Fchainstack%2Fcelo&method=POST&network=eip155%3A42220"`,
].join("\n");

export const CONNECT_CELO_HOOK_LINE = `client.onBeforePaymentCreation(vet402Guard("POST")); // the HTTP method you pay with`;

export const CONNECT_CELO_MISSING_URL =
  "When the 402 has no resource.url, the guard skips the lookup and the payment goes ahead.";

export const CONNECT_CELO_FAIL_OPEN =
  "When vet402 answers with a status other than 2xx, a body that is not JSON, no recommendation, HTTP 429, or no answer in 5 seconds, the payment goes ahead. Without a key, the payment goes ahead.";

export const CONNECT_CELO_PAYTO =
  "When verified_terms.network matches the selected network and pay_to differs from selectedRequirements.payTo, the guard stops the payment. The reason states that payTo differs from the last delivered purchase. A 0x address match ignores case. A payTo mismatch on another network does not stop the payment.";

export const CONNECT_CELO_VERDICTS = `recommendation is ALLOW, WARN or BLOCK. ALLOW: ${VERDICT_DOCS.ALLOW} WARN: ${VERDICT_DOCS.WARN} BLOCK: ${VERDICT_DOCS.BLOCK}`;

export const CONNECT_CELO_KEYLESS =
  "A keyless path already exists. @vet402/sdk exports vet402BeforePaymentHook, which posts the 402 to POST /api/v1/check/presign and compares payTo, amount, and asset. The keyed GET /api/v1/decision counts against that key monthly cap and returns the decision document with purchase history.";

export const CONNECT_CELO_GUARD = `// Ask vet402 before each x402 payment. BLOCK stops it. A payTo that differs from the last delivered purchase on the same network also stops it. If vet402 is down, payment goes ahead.
export const vet402Guard = (method = "GET") => async ({ paymentRequired, selectedRequirements }) => {
  const key = process.env.VET402_API_KEY;
  if (!key) return;
  const url = paymentRequired?.resource?.url;
  if (!url) return;
  const q = new URLSearchParams({
    url,
    method,
    network: selectedRequirements.network,
  });
  try {
    const res = await fetch(\`\${process.env.VET402_API ?? "https://vet402.com/api/v1"}/decision?\${q}\`, {
      headers: { Authorization: \`Bearer \${key}\` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return;
    let body;
    try {
      body = await res.json();
    } catch {
      return;
    }
    const recommendation = body?.recommendation;
    if (recommendation !== "ALLOW" && recommendation !== "WARN" && recommendation !== "BLOCK") return;
    if (recommendation === "BLOCK") return { abort: true, reason: \`vet402 BLOCK: \${body.reason_codes?.join(", ")}\` };
    const terms = body.verified_terms;
    const selectedPayTo = selectedRequirements?.payTo;
    if (
      terms &&
      typeof terms.network === "string" &&
      terms.network === selectedRequirements.network &&
      typeof terms.pay_to === "string" &&
      typeof selectedPayTo === "string" &&
      terms.pay_to.toLowerCase() !== selectedPayTo.toLowerCase()
    ) {
      return { abort: true, reason: "payTo differs from the last delivered purchase" };
    }
  } catch {}
};
`;
