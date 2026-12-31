// npm README「質問1つにコマンド1つ」節: 載せた CLI・REST・MCP が src と一致する（2026-12-31）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const VET402_README = read("packages/vet402/README.md");
const MCP_README = read("packages/mcp-server/README.md");
const SDK_README = read("packages/sdk/README.md");
const OPENAPI = read("docs/openapi.yaml");

function section(md: string, heading: string): string {
  const start = md.indexOf(heading);
  assert.ok(start >= 0, `missing ${heading}`);
  const rest = md.slice(start + heading.length);
  const next = rest.search(/\n## /);
  return next === -1 ? rest : rest.slice(0, next);
}

const vet402Qa = section(VET402_README, "## Which command do I need?");
const mcpQa = section(MCP_README, "## Which tool answers which question?");

/** Subcommands handled in packages/vet402/src/cli.ts `main`. */
function vet402CliSubcommands(): Set<string> {
  const src = read("packages/vet402/src/cli.ts");
  const names = new Set<string>();
  for (const m of src.matchAll(/if \(cmd === "([a-z]+)"\)/g)) names.add(m[1]!);
  return names;
}

function mcpRegisteredTools(): Map<string, Set<string>> {
  const file = join(process.cwd(), "packages/mcp-server/src/index.ts");
  const text = read("packages/mcp-server/src/index.ts");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const tools = new Map<string, Set<string>>();
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ["tool", "registerTool"].includes(node.expression.name.getText(sf))
    ) {
      const nameArg = node.arguments[0];
      if (!nameArg || !ts.isStringLiteralLike(nameArg)) return;
      const name = nameArg.text;
      const schemaArg = node.expression.name.getText(sf) === "tool" ? node.arguments[2] : node.arguments[1];
      const keys = new Set<string>();
      if (schemaArg) collectSchemaKeys(schemaArg, sf, keys);
      tools.set(name, keys);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  return tools;
}

function collectSchemaKeys(node: ts.Node, sf: ts.SourceFile, keys: Set<string>) {
  if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
    keys.add(node.name.text);
  }
  ts.forEachChild(node, (child) => collectSchemaKeys(child, sf, keys));
}

function bashBlocks(text: string): string[] {
  return [...text.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]!);
}

function vet402SubcommandFromBlock(block: string): string | null {
  const m = block.match(/npx(?:\s+-y)?\s+vet402(?:@[A-Za-z0-9.]+)?\s+([A-Za-z][A-Za-z0-9-]*)/);
  return m ? m[1]! : null;
}

function curlApiPath(block: string): string | null {
  const m = block.match(/https:\/\/vet402\.com(\/api\/v1\/[a-z0-9-]+)/);
  return m ? m[1]! : null;
}

function toolCallsInSection(text: string): { tool: string; args: string[] }[] {
  const out: { tool: string; args: string[] }[] = [];
  for (const m of text.matchAll(/```json\n([\s\S]*?)```/g)) {
    const body = m[1]!;
    const name = /"name":\s*"([A-Za-z][A-Za-z0-9_]*)"/.exec(body)?.[1];
    if (!name) continue;
    const argsBlock = /"arguments":\s*\{([^}]*)\}/s.exec(body)?.[1] ?? "";
    const args = [...argsBlock.matchAll(/"([A-Za-z_][A-Za-z0-9_]*)":/g)].map((x) => x[1]!);
    out.push({ tool: name, args });
  }
  return out;
}

/** The first limits `setup` writes, read from the source so that a change there turns this red. */
const FIRST_LIMITS = (() => {
  const m = read("packages/vet402/src/setup.ts").match(/FIRST_LIMITS[^=]*=\s*\{([^}]*)\}/);
  assert.ok(m, "FIRST_LIMITS in setup.ts");
  const nums = [...m[1]!.matchAll(/:\s*"?([\d.]+)"?/g)].map((x) => Number(x[1]).toFixed(2));
  assert.equal(nums.length, 2, "two first limits");
  return { perPayment: nums[0]!, perDay: nums[1]! };
})();

function assertVet402Commands(text: string): void {
  const cli = vet402CliSubcommands();
  const blocks = bashBlocks(text);
  const subs = blocks.map(vet402SubcommandFromBlock).filter((x): x is string => x !== null);
  for (const sub of subs) assert.ok(cli.has(sub), `README CLI subcommand ${sub}`);
  assert.deepEqual(subs, ["check", "setup", "lint"]);
  const paths = blocks.map(curlApiPath).filter((x): x is string => x !== null);
  assert.deepEqual(paths, ["/api/v1/find", "/api/v1/after-pay"]);
  for (const path of paths) assert.ok(OPENAPI.includes(`${path}:`), `openapi path ${path}`);
}

function assertMcpCalls(text: string): void {
  const tools = mcpRegisteredTools();
  assert.ok(tools.size >= 12, "registered tools");
  const calls = toolCallsInSection(text);
  assert.equal(calls.length, (text.match(/```json/g) ?? []).length, "every JSON block is a tool call");
  assert.ok(calls.length >= 3 && calls.length <= 5, "tool examples count");
  for (const { tool, args } of calls) {
    assert.ok(tools.has(tool), `tool ${tool}`);
    for (const a of args) assert.ok(tools.get(tool)!.has(a), `${tool} arg ${a}`);
  }
}

test("vet402 README Q&A: CLI subcommands and REST paths exist; setup limits match FIRST_LIMITS", () => {
  assertVet402Commands(vet402Qa);
  const mcpLimits = `\`$${FIRST_LIMITS.perPayment}\` per payment and \`$${FIRST_LIMITS.perDay}\` per 24 hours`;
  assert.ok(mcpQa.includes(mcpLimits), "mcp-server README limits");
  assert.ok(vet402Qa.includes(mcpLimits), "vet402 README prose limits");
  assert.ok(vet402Qa.includes(`$${FIRST_LIMITS.perPayment} per payment, $${FIRST_LIMITS.perDay} per 24 hours`));
  assert.match(vet402Qa, /### Is this x402 API safe to pay\?/);
  assert.match(vet402Qa, /### How do I cap what Claude or Cursor can spend on x402 APIs\?/);
  assert.match(vet402Qa, /### How do I find an x402 API that has delivered\?/);
  assert.match(vet402Qa, /### I paid and got nothing back\. What happened\?/);
  assert.match(vet402Qa, /### Is my own x402 endpoint set up correctly\?/);
});

test("mcp-server README Q&A: tool names and argument keys are registered", () => {
  assertMcpCalls(mcpQa);
});

test("the answer about a payment with no content never shows a tool call that pays", () => {
  const start = mcpQa.indexOf("### I paid and got nothing back.");
  const answer = mcpQa.slice(start, mcpQa.indexOf("\n### ", start + 5));
  assert.ok(start >= 0 && answer.includes("Do not pay again"));
  assert.equal(toolCallsInSection(answer).length, 0);
});

test("sdk README: quick example before Install uses pay and maxUsd", () => {
  const beforeInstall = SDK_README.split("```bash")[0]!;
  assert.match(beforeInstall, /import \{ pay \} from "@vet402\/sdk"/);
  assert.match(beforeInstall, /maxUsd:/);
  const sdkSource = readFileSync("packages/sdk/src/pay-or-refuse.ts", "utf8");
  const sdkDefault = /export const DEFAULT_MAX_PER_TX_USD = ([0-9.]+);/.exec(sdkSource)?.[1];
  assert.ok(sdkDefault, "SDK default limit");
  assert.ok(beforeInstall.includes(`(\`maxUsd\` defaults to $${sdkDefault})`), "sdk README default limit");
  const lines = beforeInstall.match(/```typescript\n([\s\S]*?)```/)?.[1]?.trim().split("\n") ?? [];
  assert.ok(lines.length > 0 && lines.length <= 15, `typescript quick example lines: ${lines.length}`);
  assert.match(SDK_README, /^## Check a seller with vet402 before mppx signs/m);
});

test("mutation: a wrong vet402 CLI subcommand is rejected", () => {
  const changes = [
    ["npx vet402 check https", "npx vet402 checK https"],
    ["vet402@latest setup --dry-run", "vet402@latest setuo --dry-run"],
  ] as const;
  for (const [from, to] of changes) {
    assert.ok(vet402Qa.includes(from), from);
    assert.throws(() => assertVet402Commands(vet402Qa.replace(from, to)), /README CLI subcommand (checK|setuo)/);
  }
});

test("mutation: a wrong MCP tool or argument name is rejected", () => {
  const changes = [
    ['"name": "check_resource_decision"', '"name": "check_resource_decisioN"'],
    ['"mode": "quote"', '"modE": "quote"'],
  ] as const;
  for (const [from, to] of changes) {
    assert.ok(mcpQa.includes(from), from);
    assert.throws(() => assertMcpCalls(mcpQa.replace(from, to)), /(tool check_resource_decisioN|arg modE)/);
  }
});
