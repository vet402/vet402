// Read only: fetches the 402, reads its payment requirements and runs the check.
// It signs nothing and pays nothing. Usage: npm run dry-run -- <x402 url>
import { x402Client, x402HTTPClient } from "@x402/fetch";
import { vet402Check } from "./check.ts";

const url = process.argv[2];
if (!url) {
  console.error("usage: npm run dry-run -- <x402 url>");
  process.exit(2);
}
const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20_000) }).catch(() => null);
if (!res) {
  console.error("no usable answer, or a redirect");
  process.exit(1);
}
if (res.status !== 402) {
  console.log(`not a 402: HTTP ${res.status}`);
  process.exit(0);
}
const body: unknown = await res.json().catch(() => undefined);
const paymentRequired = new x402HTTPClient(new x402Client()).getPaymentRequiredResponse((n) => res.headers.get(n), body);
const selectedRequirements = paymentRequired.accepts[0];
console.log(JSON.stringify({ network: selectedRequirements.network, payTo: selectedRequirements.payTo, amount: selectedRequirements.amount }));
console.log(JSON.stringify(await vet402Check({ paymentRequired, selectedRequirements })));
