// /connect: the entry that picks a side. Every snippet is copied from a package
// README or the code it names (tests/connect-page.test.ts checks each package
// name and each vet402.com path against this repo). A stack with no real call
// today is left out, not invented.
//   curl / No-code: src/app/api/v1/resolve/route.ts, src/app/api/v1/resources/[resourceId]/decision/route.ts
//   TypeScript: packages/vet402/README.md (check, vet402/buyer payOrRefuse). tests/connect-snippet-runs-1223.test.ts
//     runs this snippet as it is written against an official x402 seller and fails when it no longer pays.
//   Python: plain HTTP (httpx) on the two routes. vet402-sdk is not on PyPI.
//   MCP: src/lib/docs/mcp-page-text.ts (Cursor), src/app/docs/mcp/page.tsx (Claude Code, Claude Desktop, Claude.ai)
//   Express / Next.js / Hono: packages/middleware/README.md
// Public English: no we / our / us, no semicolons, no dashes.
import { keylessMcpDailyNote } from "@/lib/api/keyless-limits";
import { beforePaySnippets } from "@/lib/find/snippets";
import { MCP_DOCS_CONNECT_CURSOR } from "@/lib/docs/mcp-page-text";
import { HOME_PASTE_EXAMPLE_URL, HOME_PASTE_PLACEHOLDER } from "@/lib/site/paste-example-url";

export const CONNECT_LEAD = "Put vet402 between AI agents. Both sides read the same purchase records.";

/** Curl returns GET /api/v1/check JSON. check() returns the slimmer vet402 package shape. */
export const CONNECT_CHECK_SHAPE_NOTE =
  "The curl line above is the JSON from GET /api/v1/check (recommendation, delivery, reason_codes, verified_terms, and more). The vet402 package check() calls resolve and decision instead, and returns recommendation, reasonCodes, verifiedTerms, resourceId, evidenceUrl, retrievedAt, and scoredAt. It does not return delivery or evidence_age.";

export const CONNECT_SIGNUP_HREF = "/signup";

export type ConnectStack = {
  stack: string;
  /** Short line above the code: where it goes or what it installs. */
  intro: string;
  code: string;
  /** Packages the code installs or imports, by their name in this repo. */
  packages: string[];
};

export type ConnectChoice = {
  id: "buy" | "sell" | "both";
  label: string;
  summary: string;
  steps: [string, string, string];
  stacks: ConnectStack[];
  /** Tabs this choice points to instead of repeating their snippets. */
  switchTo?: ConnectChoice["id"][];
  note?: string;
};

import { keylessDecisionPerMinute } from "@/lib/api/keyless-limits";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL } from "@/lib/keyless-daily/config";

const SAMPLE_URL = HOME_PASTE_EXAMPLE_URL;
const KEYLESS_DECISION = keylessDecisionPerMinute();
const KEYLESS_LIMITS = `${KEYLESS_DECISION} requests a minute and ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} a day per IP`;

/** What the seller gate does with its default policy. Shown next to every seller snippet. */
export const SELLER_GATE_DEFAULT_SENTENCE =
  'With the default policy, a paying wallet that is not ALLOW gets a 403. That includes a wallet with no record yet. The policy option in the package README changes this.';

const keylessCheck = beforePaySnippets(SAMPLE_URL);

/** REST check on /connect (same one-liner as /memo before-pay snippets). */
export const CONNECT_KEYLESS_CHECK_CURL =
  keylessCheck.find((s) => s.id === "curl")?.code ??
  `curl -s 'https://vet402.com/api/v1/check?url=${encodeURIComponent(SAMPLE_URL)}'`;

/** SDK check on /connect (same call pattern as /memo). */
export const CONNECT_KEYLESS_SDK =
  keylessCheck.find((s) => s.id === "ts")?.code ?? `import { check } from "vet402"; const r = await check("${SAMPLE_URL}");`;

export const CONNECT_PASTE_HREF = "https://vet402.com/#lp-paste-url";

/** The `vet402` version the install names. From 0.1.12 on, payOrRefuse returns the answer and paymentState. An older one would pay and lose the answer. */
export const VET402_PAY_VERSION = "0.1.13";

export const CONNECT_MCP: ConnectStack = {
  stack: "MCP",
  intro:
    "Cursor: put this line in .cursor/mcp.json. Claude Code: claude mcp add --transport http vet402 https://vet402.com/mcp. Claude Desktop and Claude.ai add a custom connector in Settings, Connectors with the URL https://vet402.com/mcp. No key." + keylessMcpDailyNote(),
  code: MCP_DOCS_CONNECT_CURSOR,
  packages: [],
};

const BUY: ConnectStack[] = [
  {
    stack: "curl",
    intro:
      `Look up the URL, then read the decision for its resource_id. Needs jq. Works without a key at ${KEYLESS_LIMITS}. When RESOURCE_ID is null, vet402 has no record of the URL.`,
    code: [
      `RESOURCE_ID=$(curl -s --get --data-urlencode 'q=${SAMPLE_URL}' 'https://vet402.com/api/v1/resolve' | jq -r .resource.resource_id)`,
      `curl -s 'https://vet402.com/api/v1/resources/'"$RESOURCE_ID"'/decision?role=payer'`,
    ].join("\n"),
    packages: [],
  },
  {
    stack: "TypeScript",
    intro:
      `npm install vet402@${VET402_PAY_VERSION} viem. Put the private key of a wallet with a little USDC on Base in BUYER_PRIVATE_KEY. This pays real USDC, at most 0.05. check reads what vet402 saw when it paid the URL. payOrRefuse pays after the checks pass and returns the answer.`,
    code: [
      `import { check } from "vet402";`,
      `import { payOrRefuse } from "vet402/buyer";`,
      `import { privateKeyToAccount } from "viem/accounts";`,
      ``,
      `const resource = "${HOME_PASTE_PLACEHOLDER}"; // the x402 URL to pay`,
      `const account = privateKeyToAccount(process.env["BUYER_PRIVATE_KEY"] as \`0x\${string}\`);`,
      ``,
      `const r = await check(resource);`,
      `if (r.recommendation !== "ALLOW" || !r.verifiedTerms) throw new Error("vet402 does not say ALLOW");`,
      `const payee = r.verifiedTerms.pay_to; // the wallet vet402 paid and got content from`,
      ``,
      `// The most this may cost is amountUsd. For a POST seller add method: "POST", headers and body.`,
      `const paid = await payOrRefuse({ payee, resource, amountUsd: 0.05, fetch, account });`,
      `if (paid.status !== "paid") {`,
      `  // paymentState is "paid", "may_have_paid" or "not_paid". Pay again only on "not_paid".`,
      `  throw new Error([paid.status, paid.paymentState, ...paid.decision.reason_codes].join(" "));`,
      `}`,
      `const bought = await paid.response?.text(); // the seller's text`,
      `process.stdout.write(bought || "The money moved and the answer is empty.\\n");`,
    ].join("\n"),
    packages: ["vet402"],
  },
  {
    stack: "Python",
    intro: `pip install httpx. No key needed at ${KEYLESS_LIMITS}.`,
    code: [
      `import httpx`,
      `url = "${SAMPLE_URL}"`,
      `found = httpx.get("https://vet402.com/api/v1/resolve", params={"q": url}).json()`,
      `resource = found.get("resource") or {}`,
      `resource_id = resource.get("resource_id")`,
      `if resource_id:`,
      `    d = httpx.get(f"https://vet402.com/api/v1/resources/{resource_id}/decision", params={"role": "payer"}).json()`,
      `    print(d["recommendation"], d["reason_codes"])`,
    ].join("\n"),
    packages: [],
  },
  {
    stack: "No-code",
    intro: "n8n: two HTTP Request nodes with method GET. The second takes resource.resource_id from the first. Stop when resource is missing.",
    code: [
      `GET https://vet402.com/api/v1/resolve?q={{encodeURIComponent($json.url)}}`,
      `GET https://vet402.com/api/v1/resources/{{$json.resource.resource_id}}/decision?role=payer`,
    ].join("\n"),
    packages: [],
  },
];

const SELL: ConnectStack[] = [
  {
    stack: "Express",
    intro: `npm install @vet402/middleware. Mount it after x402 verification so req.payer is set. ${SELLER_GATE_DEFAULT_SENTENCE}`,
    code: [
      `import { createExpressGate } from "@vet402/middleware/express";`,
      ``,
      `app.use("/api/paid", createExpressGate({`,
      `  apiUrl: process.env.VET402_API_URL!,   // https://vet402.com/api/v1`,
      `  apiKey: process.env.VET402_API_KEY!,`,
      `  getAddress: (req) => req.payer,`,
      `}));`,
    ].join("\n"),
    packages: ["@vet402/middleware"],
  },
  {
    stack: "Hono",
    intro: `npm install @vet402/middleware. Mount it after x402 verification so the payer is set. ${SELLER_GATE_DEFAULT_SENTENCE}`,
    code: [
      `import { createHonoGate } from "@vet402/middleware/hono";`,
      ``,
      `app.use("/api/paid/*", createHonoGate({`,
      `  apiUrl: process.env.VET402_API_URL!,`,
      `  apiKey: process.env.VET402_API_KEY!,`,
      `  getAddress: (c) => c.get("payer"),`,
      `}));`,
    ].join("\n"),
    packages: ["@vet402/middleware"],
  },
  {
    stack: "Next.js",
    intro: `npm install @vet402/middleware. App Router route handler. verifiedPayer is your own function: it returns the payer your x402 verification confirmed. ${SELLER_GATE_DEFAULT_SENTENCE}`,
    code: [
      `import { withVouchGate } from "@vet402/middleware/next";`,
      ``,
      `export const POST = withVouchGate(`,
      `  {`,
      `    apiUrl: process.env.VET402_API_URL!,`,
      `    apiKey: process.env.VET402_API_KEY!,`,
      `    getAddress: (req) => verifiedPayer(req), // the payer from the verified payment`,
      `  },`,
      `  async (req, trust) => Response.json({ ok: true, trust }),`,
      `);`,
    ].join("\n"),
    packages: ["@vet402/middleware"],
  },
];

export const CONNECT_CHOICES: ConnectChoice[] = [
  {
    id: "buy",
    label: "I buy",
    summary: "Your agent pays x402 sellers. Read what vet402 saw when it paid the same URL before your agent signs.",
    steps: [
      `Paste a URL on the home page or call GET /api/v1/check?url= with no key (${KEYLESS_LIMITS}).`,
      "Pick your stack below.",
      "Copy the snippet into your agent.",
    ],
    stacks: BUY,
  },
  {
    id: "sell",
    label: "I sell",
    summary: "Your API takes x402 payments. Check the paying wallet before the payment settles.",
    steps: ["A free API key. The seller gate needs one.", "Pick your stack below.", "Copy the snippet into your server."],
    stacks: SELL,
  },
  {
    id: "both",
    label: "Both",
    summary: "Use the I buy snippet on the way out and the I sell snippet on the way in.",
    steps: [
      "A free API key. One key works for both sides.",
      "Pick a stack under I buy and under I sell.",
      "Copy the snippet into each side.",
    ],
    stacks: [],
    switchTo: ["buy", "sell"],
    note:
      "The two sides read different things today. The buyer lines read vet402's record for the seller's URL, built from probes and from purchases vet402 made. The seller gate reads a score for the paying wallet. The record page for the URL lists the transaction hash of each settled purchase, and /api/v1/resolve?q=<tx hash> finds a recent settlement and the URL it paid for.",
  },
];
