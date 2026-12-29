// ============================================================
// /docs/sdk-program.md: 1 つの x402 の答えを買って保存する、そのまま動く TypeScript（2026-12-29）。
// tests/sdk-program-1229.test.ts がこの文字列を取り出し、公開中の @vet402/sdk と手元の店で、止まり方ごとに動かす。
// 入口: renderSdkProgramMarkdown。
// ============================================================
/** 結果の欄の型と、聞かれやすい 2 つの場面。 */
export const RESULT_FACTS: readonly string[] = [
  "response is a fetch Response or null. Read its body one time, with text(), json() or arrayBuffer().",
  "previousPayment is null or the record of an earlier payment for the job, with idempotencyKey, resource, network, chainId, payer, payTo, asset, amount, nonce, validAfter, validBefore, recordedAt, state (signing, paid, failed or unsigned) and txHash (null when not known).",
  "With another wallet and the same idempotencyKey, an earlier payment still holds the job. Nothing is signed, and previousPayment.payer is the wallet of that payment.",
  "A 404, or another error status that is not 402, is refused with no_payment_request and not_paid. no_payment_required needs a 2xx answer to the call without a payment.",
];

export const SDK_PROGRAM = `import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { createFilePaymentJournal, safePay } from "@vet402/sdk";
import { privateKeyToAccount } from "viem/accounts";

const url = "https://api.example.com/v1/quote";
const init: RequestInit = {}; // or { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: "x" }) }
const maxUsd = 0.05;
const job = "quote-1234"; // a new name for each purchase
if (!/^[a-z0-9-]{1,100}$/.test(job)) throw new Error("job: use a-z, 0-9 and -");

const dir = join(homedir(), "x402-jobs"); // absolute, so other folders find it
const request = createHash("sha256").update(JSON.stringify([url, init.method, init.body])).digest("hex").slice(0, 16);
const answer = join(dir, job + "." + request + ".answer");
mkdirSync(dir, { recursive: true, mode: 0o700 });
// A second run stops here with EADDRINUSE.
await once(createServer().listen(14021, "127.0.0.1").unref(), "listening");

if (existsSync(answer)) {
  process.stdout.write(readFileSync(answer));
} else {
  const result = await safePay(url, init, {
    account: privateKeyToAccount(process.env["BUYER_PRIVATE_KEY"] as \`0x\${string}\`),
    maxUsd,
    fallback: "off", // this URL or nobody
    idempotencyKey: job,
    paymentJournal: createFilePaymentJournal(dir),
  });
  const ok = result.status === "paid" || result.status === "no_payment_required";
  const bytes = Buffer.from((await result.response?.arrayBuffer()) ?? new ArrayBuffer(0));
  if (!ok || !bytes.some((b) => b > 32) || result.reasonCodes.includes("answer_incomplete")) {
    console.error(result.status, result.paymentState, result.reasonCodes, result.previousPayment ?? result.attempts);
    process.exit(1);
  }
  process.stdout.write(bytes); // first, in case the save fails
  writeFileSync(answer + ".part", bytes);
  renameSync(answer + ".part", answer);
}`;

export function renderSdkProgramMarkdown(): string {
  return `# Buy one x402 answer and save it

1. \`npm install @vet402/sdk@0.15.0 viem tsx\` (Node 20+)
2. Save the code as \`buy.mts\` and set \`url\`, \`init\`, \`maxUsd\` and \`job\`.
3. Put the key of a wallet with USDC on Base in \`BUYER_PRIVATE_KEY\`, then run \`npx tsx buy.mts\`.

\`\`\`ts
${SDK_PROGRAM}
\`\`\`

## What a run does

- Same \`job\`, \`url\` and body after a saved answer: prints it and pays nothing.
- Same \`job\`, other \`url\` or body, after a payment: prints \`already_paid\` and signs nothing. Use a new \`job\`.
- Another user or \`HOME\`, or a deleted \`dir\`: finds no earlier payment and pays again. In a container, set \`dir\` to a volume that outlives it.
- Killed after the payment and before the save: the next run signs nothing and prints \`already_paid\`. Ask the seller for the answer with the \`txHash\`. When that is null, find the transfer to \`payTo\` in the wallet's token transfers.
- Two runs at once on one machine, of any job: the second stops before it calls the seller. Containers and other machines do not share the port, so give each job to one of them.
- A price above \`maxUsd\` or the last delivered purchase, another payTo, network or asset, WARN, BLOCK, NO RECORD or NOT CHECKED: nothing is signed.

## When it exits with 1

After a call it prints \`status\`, \`paymentState\`, the reasons, and the earlier payment or this attempt.

- \`not_paid\`: no money moved.
- \`may_have_paid\`: run the same file again later, with the same \`job\`. It reads the chain before it signs. With \`journal_unreadable\` or \`journal_record_invalid\` the record is damaged. Check the wallet's transfers before you delete it.
- \`paid\`: the money moved and no answer was saved (\`answer_empty\`: it was empty). Do not pay again under a new \`job\`. Send the transaction to the seller.

## Result fields

${RESULT_FACTS.map((t) => `- ${t}`).join("\n")}
`;
}
