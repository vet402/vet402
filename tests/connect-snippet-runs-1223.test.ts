// Every TypeScript sample that pays, run as it is written on the page, against an official x402 seller
// (tests/_official-x402-seller.mjs). Only the network is replaced: the sample's URL is answered by that seller.
// A sample that no longer matches the packages, the chain or the seller fails here.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { CONNECT_CHOICES } from "@/lib/connect/snippets";
import { FETCH_WRAPPER, PAY_FUNCTION, SAFE_PAY_ACROSS_PROCESSES } from "@/lib/docs/safe-pay-page-text";
import { createOfficialWorld, SELLER } from "./_official-x402-seller.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const PRICE = 10_000n;
const MODULES: Record<string, string> = {
  vet402: pathToFileURL(resolve("packages/vet402/dist/index.js")).href,
  "vet402/buyer": pathToFileURL(resolve("packages/vet402/dist/buyer.js")).href,
  "@vet402/sdk": pathToFileURL(resolve("packages/sdk/dist/index.js")).href,
  "viem/accounts": pathToFileURL(createRequire(resolve("package.json")).resolve("viem/accounts")).href,
};

/** The code block that starts under a heading or a line of a README. */
function readmeBlock(file: string, after: string): string {
  const text = readFileSync(resolve(file), "utf8");
  const at = text.indexOf(after);
  assert.ok(at >= 0, `${file} has no "${after}"`);
  const block = /```(?:ts|typescript)\n([\s\S]*?)```/.exec(text.slice(at));
  assert.ok(block, `${file}: no TypeScript under "${after}"`);
  return block[1];
}

/** Runs one sample. `given` are the values the text around the sample says the reader already has. */
async function run(code: string, opts: { path?: string; payTo?: `0x${string}`; given?: Record<string, Any>; after?: string } = {}) {
  const w: Any = createOfficialWorld(opts.payTo ? { payTo: opts.payTo } : {});
  const imports: string[] = [];
  const body = code.replace(/^import .*;$/gm, (line) => {
    const from = /from "([^"]+)"/.exec(line)?.[1] ?? "";
    assert.ok(MODULES[from], `the sample imports ${from}, which this test does not know`);
    imports.push(line.replace(`"${from}"`, JSON.stringify(MODULES[from])));
    return "";
  });
  const given = { account: w.buyer, ...opts.given };
  const names = Object.keys(given).filter((n) => !new RegExp(`(const|let) ${n}\\b`).test(body));
  const source = [
    ...imports,
    `export default async ({ ${names.join(", ")} }: any, console: any) => {`,
    body.replace(/^export /gm, ""),
    opts.after ?? "",
    `};`,
  ].join("\n");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true });
  assert.deepEqual(js.diagnostics?.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")), []);
  const file = join(mkdtempSync(join(tmpdir(), "vet402-sample-")), "sample.mjs");
  writeFileSync(file, js.outputText);

  const lines: string[] = [];
  const realFetch = globalThis.fetch;
  const realKey = process.env.BUYER_PRIVATE_KEY;
  process.env.BUYER_PRIVATE_KEY = w.buyerKey;
  globalThis.fetch = (async (input: Any, init: Any) => {
    const url = new URL(String(input?.url ?? input));
    const ours = ["vet402.com", "mainnet.base.org"].includes(url.hostname);
    return w.fetch(ours ? url.href : `${SELLER}${opts.path ?? "/v2/quote"}${url.search}`, init);
  }) as Any;
  try {
    const sample = (await import(pathToFileURL(file).href)) as { default: (g: Any, c: Any) => Promise<Any> };
    const value = await sample.default(given, { log: (...a: unknown[]) => lines.push(a.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(" ")) });
    return { w, lines, value };
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.BUYER_PRIVATE_KEY;
    else process.env.BUYER_PRIVATE_KEY = realKey;
  }
}

const connect = CONNECT_CHOICES.find((c) => c.id === "buy")!.stacks.find((s) => s.stack === "TypeScript")!.code;
const complete: [string, string][] = [
  ["/connect, TypeScript", connect],
  ["packages/vet402/README.md", readmeBlock("packages/vet402/README.md", "## Buyer: pay when the rule passes")],
];

for (const [where, code] of complete) {
  test(`${where}: pays a live Base seller and prints what was bought`, async () => {
    const { w, lines } = await run(code);
    assert.equal(w.moved(), PRICE);
    assert.match(lines.join("\n"), /"ok":true/);
  });

  test(`${where}: when the answer is lost after the payment, it prints that the money moved`, async () => {
    const { w, lines } = await run(code, { path: "/v2/drop" });
    assert.equal(w.moved(), PRICE);
    assert.match(lines.join("\n"), /failed paid /);
  });

  test(`${where}: names no test network, no empty value and no signer the reader has to invent`, () => {
    assert.doesNotMatch(code, /sepolia|0x\.\.\.|yourSigner|your_/i);
  });
}

const parts: [string, string, { path?: string; payTo?: `0x${string}`; given?: Record<string, Any>; after?: string }][] = [
  ["packages/sdk/README.md, Check, then pay", readmeBlock("packages/sdk/README.md", "## Check, then pay"), { after: "return result.paymentState;" }],
  ["packages/sdk/README.md, safePay", readmeBlock("packages/sdk/README.md", "`safePay` finishes the job"), { after: "return result.paymentState;" }],
  ["skills/pay-or-refuse/SKILL.md, Path B", readmeBlock("skills/pay-or-refuse/SKILL.md", "## Path B"), { payTo: "0x36038e1d712c5e39f35952164ec58ec2b96caee7", after: "return result.paymentState;" }],
  ["/docs/safe-pay, pay function", PAY_FUNCTION, { after: 'const r = await payX402({ url: "https://api.example.com/v1/quote", maxUsd: 0.05 }, account); return r.ok ? "paid" : r.paymentState;' }],
  ["/docs/safe-pay, fetch wrapper", FETCH_WRAPPER, { path: "/v2/echo", given: { body: '{"q":1}', log: () => {} } }],
  ["/docs/safe-pay, journal", SAFE_PAY_ACROSS_PROCESSES, { given: { url: "https://api.example.com/v1/quote", init: undefined }, after: "return result.paymentState;" }],
];
for (const [where, code, opts] of parts) {
  test(`${where}: runs and pays once`, async () => {
    const home = process.cwd();
    process.chdir(mkdtempSync(join(tmpdir(), "vet402-cwd-")));
    try {
      const { w, value } = await run(code, opts);
      assert.equal(w.moved(), PRICE);
      if (typeof value === "string") assert.equal(value, "paid");
      else assert.equal(value.ok, true);
    } finally {
      process.chdir(home);
    }
  });
}

test("/docs/safe-pay, pay function: after a lost answer it does not offer other sellers", async () => {
  const { value } = await run(PAY_FUNCTION, {
    path: "/v2/drop",
    after: 'return payX402({ url: "https://api.example.com/v1/quote", maxUsd: 0.05 }, account);',
  });
  assert.deepEqual([value.ok, value.paymentState, value.alternatives], [false, "paid", []]);
});
