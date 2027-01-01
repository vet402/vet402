// Read a 402 JSON file or URL and print whether local spend rules would allow signing.
import { x402Client, x402HTTPClient } from "@x402/fetch";
import type { PaymentRequirements } from "@x402/fetch";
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

const selectionClient = new x402Client();

let toProbe: PaymentRequirements[];
try {
  const select = (
    selectionClient as unknown as {
      selectPaymentRequirements: (version: number, accepts: PaymentRequirements[]) => PaymentRequirements;
    }
  ).selectPaymentRequirements;
  toProbe = [select(paymentRequired.x402Version, paymentRequired.accepts as PaymentRequirements[])];
} catch {
  toProbe = paymentRequired.accepts as PaymentRequirements[];
}

const services = createSpendRulesServices({ rulesFile, historyDir, payer });

if (toProbe.length === 1) {
  const verdict = await probeSpendRules(services, { paymentRequired, selectedRequirements: toProbe[0] });
  console.log(JSON.stringify(verdict));
  process.exit(verdict.allow ? 0 : 1);
}

let anyAllow = false;
for (let i = 0; i < toProbe.length; i += 1) {
  const selectedRequirements = toProbe[i];
  const verdict = await probeSpendRules(services, { paymentRequired, selectedRequirements });
  if (verdict.allow) anyAllow = true;
  console.log(JSON.stringify({ acceptIndex: i, network: selectedRequirements.network, scheme: selectedRequirements.scheme, verdict }));
}
process.exit(anyAllow ? 0 : 1);