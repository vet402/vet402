// ============================================================
// AGENT_PAYMENT_SAFETY_PUBLISHED、AGENT_PAYMENT_SAFETY_PAGE、AGENT_PAYMENT_SAFETY_CLI、AGENT_PAYMENT_SAFETY_PAY_OR_REFUSE を export する。
// 入口: AGENT_PAYMENT_SAFETY_PUBLISHED、AGENT_PAYMENT_SAFETY_PAGE、AGENT_PAYMENT_SAFETY_CLI、AGENT_PAYMENT_SAFETY_PAY_OR_REFUSE。
// ============================================================
import { keylessDailyNote } from "@/lib/api/keyless-limits";
import { KEYLESS_READ_STOP, keylessResolvePerMinute } from "@/lib/api/keyless-limits";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL, KEYLESS_DAILY_MCP_LIMIT, keylessDailyEnabled, overagePriceUsdcLabel } from "@/lib/keyless-daily/config";
import { VET402_PAY_VERSION } from "@/lib/connect/snippets";

/** First published 2026-11-29 (AI citation check: the one question with no answer page). */
export const AGENT_PAYMENT_SAFETY_PUBLISHED = "2026-11-29";

/** Body copy for /x402/agent-payment-safety (HTML and .md share these strings). */
export const AGENT_PAYMENT_SAFETY_PAGE = {
  path: "/x402/agent-payment-safety",
  h1: "Stop an AI agent before it pays an x402 seller that does not deliver",
  title: "How to stop an AI agent paying an x402 seller that does not deliver",
  description:
    "Checks an AI agent can run before it signs an x402 payment: refuse plain http, cap the amount, read the seller's delivery record, scan the 402, and refuse in code with payOrRefuse.",
  lead: [
    "An x402 seller answers HTTP 402 with a price and a recipient. The agent signs, pays, and only then sees what comes back.",
    "This page lists the checks an agent can run before the signature exists, so a payment that would not deliver is stopped while it can still be stopped.",
  ] as const,
  sections: {
    local: {
      title: "Checks the agent can make on its own",
      body:
        "Refuse a 402 that arrived over plain http. Set a maximum amount per call and per day in the agent's own code, and refuse any 402 above it. safePay in @vet402/sdk takes both: maxUsd for one call, and spendLedger with a file of limits for 24 hours. Keep the payTo address the agent paid before for each URL, and stop when a 402 names a different one. These checks need no outside service.",
    },
    record: {
      title: "Read the seller's delivery record",
      body:
        `vet402 pays x402 sellers with its own funds and records whether each paid call delivered. GET /api/v1/check?url= returns that record with an ALLOW, WARN, or BLOCK recommendation. It needs no API key and allows ${keylessResolvePerMinute()} requests a minute per IP.` +
        (keylessDailyEnabled()
          ? ` Without a key, the first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} seller checks per IP each UTC day are free, and decision calls share that count. Past it, checking a URL that has a verdict costs ${overagePriceUsdcLabel()} USDC on Base over HTTP. Most hosted MCP calls have a separate count of ${KEYLESS_DAILY_MCP_LIMIT}, and past it they need an API key.`
          : "") +
        ` ${KEYLESS_READ_STOP}`,
    },
    cli: {
      title: "Stop a script from the terminal",
      body:
        "npx vet402 check followed by the URL prints vet402's decision for that URL. It exits 0 for ALLOW, 1 for BLOCK, 2 for WARN or UNKNOWN, and 3 for a usage or network error, so a script can stop on any code other than 0. It needs no key and no wallet, and nothing is paid." + keylessDailyNote(),
    },
    presign: {
      title: "Scan the 402 before signing",
      body:
        "POST /api/v1/check/presign takes the 402 body the seller returned. For each accept it reports terms_match and reason codes such as payee_mismatch, price_above_declared, and chain_or_asset_mismatch, compared with the terms of the last purchase vet402 saw delivered. The route does not pay, and vet402 does not store the 402 body or the URL.",
    },
    refuse: {
      title: "Refuse in code before the signer is reached",
      body:
        `npm install vet402@${VET402_PAY_VERSION} viem. Put the private key of a wallet with a little USDC on Base in BUYER_PRIVATE_KEY. This pays real USDC, at most 0.05. payOrRefuse in the vet402 package reads the decision first. On BLOCK, and on WARN by default, it refuses before the 402 is fetched, and the signer is not called. When vet402 has no record of the URL, it refuses on Solana before the 402 is fetched, and it refuses on Base when vet402 knows another URL on that host. For a host vet402 does not know, on Base, it fetches the 402 and judges its payTo by the payee score instead. Before it signs, it compares the 402 with the pay_to, currency, network and amount of the last delivered purchase on record. A lower amount passes, and a different pay_to does not. safePay in @vet402/sdk makes the same comparison, and by default it may pay another seller with the same input shape after a stop. Set fallback to "off" to pay this URL or nobody. A 0x payee pays on Base and a base58 payee pays on Solana.`,
    },
    after: {
      title: "After the payment",
      body:
        "Keep the transaction hash with the response. Use the response when status is paid. A paymentState of paid says that the money moved, and it can come with the status failed and a part of an answer. A paymentState of may_have_paid says that it moved or can still move. A new run of the code above does not remember that payment, so run the authorization check at https://vet402.com/errors/settle-unconfirmed first, and pay again after it says EXPIRED UNUSED. If the payment settled and nothing usable came back, the x402 refunds page explains when a refund is possible. vet402 records past purchases. It does not insure a payment, hold customer funds, or refund one.",
    },
  },
} as const;

export const AGENT_PAYMENT_SAFETY_CLI = `npx vet402 check https://api.example.com/v1/quote
echo $?   # 0 ALLOW, 1 BLOCK, 2 WARN or UNKNOWN, 3 usage or network error`;

export const AGENT_PAYMENT_SAFETY_PAY_OR_REFUSE = `import { check } from "vet402";
import { payOrRefuse } from "vet402/buyer";
import { privateKeyToAccount } from "viem/accounts";

const resource = "https://api.example.com/v1/quote"; // the x402 URL to pay
const record = await check(resource);
if (record.recommendation !== "ALLOW" || !record.verifiedTerms) throw new Error("vet402 does not say ALLOW");
const payee = record.verifiedTerms.pay_to; // the wallet vet402 paid and got content from

const paid = await payOrRefuse({ payee, resource, amountUsd: 0.05, fetch, account: privateKeyToAccount(process.env["BUYER_PRIVATE_KEY"] as \`0x\${string}\`) });
if (paid.status !== "paid") {
  throw new Error([paid.status, paid.paymentState, ...paid.decision.reason_codes].join(" "));
}
const bought = await paid.response?.text();
process.stdout.write(bought || "The money moved and the answer is empty.\\n");`;
