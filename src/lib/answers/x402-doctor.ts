// /blog/x402-doctor-seller-list の本文。x402 Doctor の Frits Zwager が全文の事実を確かめ、公開を了承した文（2027-01-01）なので、言い回しを変えない。
// 了承の後に変えたのは、同じ返事の中で相手が示した 2 か所だけ（90 日の前は 30 日・最大でも 6 時間ごと）。
import type { AnswerBlock } from "./types";

export const X402_DOCTOR_BLOCKS: readonly AnswerBlock[] = [
  { kind: "p", text: "x402 Doctor checks whether an AI agent can pay an x402 endpoint. vet402 pays x402 endpoints with real money and publishes what came back. Since 26 December 2026, x402 Doctor has used vet402's public lists for two things, and these are two separate reads." },
  { kind: "p", text: "The daily scan uses the full seller list to find endpoints. It takes the address and the method of each row, and then x402 Doctor tests the endpoint itself. On 26 December 2026, 187 endpoints on the seller list were not in the Trust Index yet, and 31 of those 187 were on Celo. The seller list and the Trust Index have both changed since that day." },
  { kind: "p", text: "The preflight, the check before a payment, uses only the Celo deliveries. It reads the endpoints that vet402 paid on Celo and got an answer from in the last 90 days (30 days until 1 January 2027). When the endpoint you check is one of them, you see the date of the purchase, the transaction on Celoscan and a link to the vet402 record. For `https://x402atlas.xyz/api/chain/block-number`, that is a purchase of 27 November 2026. x402 Doctor downloads these deliveries at most every six hours. It does not send the URL you are checking to vet402." },
  { kind: "p", text: "The verdict comes from x402 Doctor's own check. A delivery at vet402 is shown next to it as information and does not change it." },
  { kind: "p", text: "Both lists are public, need no key and have a CC BY 4.0 licence." },
  {
    kind: "ul",
    items: [
      "The full seller list: `https://vet402.com/api/v1/delivery/sellers.json`",
      "The Celo deliveries of the last 90 days: `https://vet402.com/api/v1/delivery/sellers.json?window_days=90&network=eip155:42220`",
      "The code for both reads: [Fizzl13/x402-doctor on GitHub](https://github.com/Fizzl13/x402-doctor)",
    ],
  },
];
