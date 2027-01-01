// Read a 402 JSON file or URL and print whether local spend rules would allow signing.
import { x402Client, x402HTTPClient } from "@x402/fetch";
import { createSpendRulesServices, probeSpendRules } from "./hook.ts";
import { loadPaymentRequired } from "./dry-run-load.ts";

const args = process.argv.slice(2);
const rulesFile = process.env.SPEND_RULES_FILE;
const historyDir = process.env.SPEND_LEDGER_DIR;
const payer = process.env.SPEND_PAYER ?? `0x${"aa".repeat(20)}`;

if (!args[0] || !rulesFile || !historyDir) {
  console.error("usage: SPEND_RULES_FILE=<path> SPEND_LEDGER_DIR=<dir> npm run dry-run -- <402.json-or-url>");
  process.exit(2);
}

const loaded = await loadPaymentRequired(args[0]);
if (!loaded) {
  console.error("could not read a 402 response from the target");
  process.exit(1);
}

let paymentRequired: import("@x402/fetch").PaymentRequired;
const body = loaded.paymentRequired;
if (body && typeof body === "object" && "x402Version" in body && (body as { x402Version: number }).x402Version === 2) {
  paymentRequired = body as import("@x402/fetch").PaymentRequired;
} else {
  const http = new x402HTTPClient(new x402Client());
  paymentRequired = http.getPaymentRequiredResponse((n) => loaded.headers.get(n), body);
}
const selectedRequirements = paymentRequired.accepts[0];
if (selectedRequirements === undefined) {
  console.error("402 response has no payment accepts");
  process.exit(1);
}

const services = createSpendRulesServices({ rulesFile, historyDir, payer });
const verdict = await probeSpendRules(services, { paymentRequired, selectedRequirements });
console.log(JSON.stringify(verdict));
process.exit(verdict.allow ? 0 : 1);