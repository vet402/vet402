// npm 説明・README 冒頭・repository を製品の現行文に固定する（2026-12-02 s02_npm）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(rel, "utf8");

const FORBIDDEN_PUBLIC = /\b(we|our|us)\b|—|–|;/;

const REPO_URL = "git+https://github.com/vet402/vet402.git";

const BUYER_OPENING =
  "Check an x402 seller before your agent pays: read vet402 purchase records and an ALLOW, WARN, or BLOCK recommendation from purchases vet402 makes with its own funds.";

const ANSWER_URLS = [
  "https://vet402.com/x402/check-a-seller",
  "https://vet402.com/docs/mcp",
  "https://vet402.com/x402/agent-payment-safety",
  "https://vet402.com/observatory",
] as const;

// The MCP server README says where the records come from in plain words (2026-12-07). The other READMEs
// keep BUYER_OPENING until their next release.
const MCP_OPENING =
  "Check an x402 seller before your agent pays: read vet402 purchase records and an ALLOW, WARN, or BLOCK recommendation from vet402's own paid purchases.";

type PkgSpec = {
  dir: string;
  description: string;
  /** README opening line. Default BUYER_OPENING. */
  opening?: string;
  version?: string;
  homepage?: string;
  keywordsMustNot?: string[];
};

const PACKAGES: PkgSpec[] = [
  {
    dir: "packages/sdk",
    version: "0.15.1",
    description:
      "Check an x402 seller before paying: independent trust and reputation records. payOrRefuse pays on a supported chain only after every check passes.",
    homepage: "https://vet402.com",
    keywordsMustNot: ["trust-score"],
  },
  {
    dir: "packages/vet402",
    version: "0.1.13",
    description:
      "Verify an x402 seller before paying: check its reputation from real purchases. CLI, payOrRefuse for buyers, middleware and lint for sellers.",
    homepage: "https://vet402.com/connect",
  },
  {
    dir: "packages/mcp-server",
    version: "0.5.1",
    description:
      "MCP server to check an x402 seller before paying: verify its reputation from vet402's own purchases. Hosted at vet402.com/mcp or run locally with npx.",
    homepage: "https://vet402.com/docs/mcp",
    opening: MCP_OPENING,
    keywordsMustNot: ["trust-score"],
  },
  {
    dir: "packages/middleware",
    version: "0.5.4",
    description:
      "Check an x402 payment counterparty before settlement: ALLOW, WARN, or BLOCK from vet402 decision records. Express, Next.js, and Hono adapters. Fail-closed by default.",
    homepage: "https://vet402.com/x402/agent-payment-safety",
    keywordsMustNot: ["trust-score"],
  },
  {
    dir: "packages/ai-sdk",
    version: "0.1.2",
    description:
      "Vercel AI SDK tool that checks an x402 seller with vet402, then pays through payOrRefuse only after checks pass.",
    homepage: "https://vet402.com/x402/agent-payment-safety",
  },
  {
    dir: "packages/langchain",
    version: "0.1.2",
    description:
      "LangChain tool that checks an x402 seller with vet402, then pays through payOrRefuse only after checks pass.",
    homepage: "https://vet402.com/x402/agent-payment-safety",
  },
  {
    dir: "packages/agentkit",
    version: "0.1.2",
    description:
      "Coinbase AgentKit action provider that checks an x402 seller with vet402, then pays through payOrRefuse only after checks pass.",
    homepage: "https://vet402.com/x402/agent-payment-safety",
  },
];

function readmeOpening(rel: string): string[] {
  const lines = read(rel).split("\n");
  const out: string[] = [];
  for (let i = 1; i < lines.length && out.length < 2; i++) {
    const t = lines[i]!.trim();
    if (t) out.push(t);
  }
  return out;
}

for (const spec of PACKAGES) {
  const pkgPath = `${spec.dir}/package.json`;
  test(`${pkgPath} description, repository, and public English rules`, () => {
    const pkg = JSON.parse(read(pkgPath)) as {
      description: string;
      version: string;
      homepage?: string;
      keywords?: string[];
      repository?: { type: string; url: string; directory: string };
    };
    assert.equal(pkg.description, spec.description);
    assert.doesNotMatch(pkg.description, FORBIDDEN_PUBLIC);
    if (spec.version) assert.equal(pkg.version, spec.version);
    if (spec.homepage) assert.equal(pkg.homepage, spec.homepage);
    assert.equal(pkg.repository?.type, "git");
    assert.equal(pkg.repository?.url, REPO_URL);
    assert.equal(pkg.repository?.directory, spec.dir.replace(/^packages\//, "packages/"));
    if (spec.keywordsMustNot) {
      for (const bad of spec.keywordsMustNot) {
        assert.equal(pkg.keywords?.includes(bad), false, `${bad} in keywords`);
      }
    }
  });

  test(`${spec.dir}/README.md opening and answer page URLs`, () => {
    const rel = `${spec.dir}/README.md`;
    const opening = readmeOpening(rel);
    assert.equal(opening[0], spec.opening ?? BUYER_OPENING);
    assert.doesNotMatch(opening.join(" "), FORBIDDEN_PUBLIC);
    if (opening[1]) assert.doesNotMatch(opening[1], FORBIDDEN_PUBLIC);
    const body = read(rel);
    for (const url of ANSWER_URLS) {
      assert.ok(body.includes(url), `${rel} missing ${url}`);
    }
  });
}

test("published package versions sit above the versions on npm (2026-12-02)", () => {
  const floors: Record<string, string> = {
    "@vet402/sdk": "0.10.5",
    vet402: "0.1.7",
    "@vet402/mcp-server": "0.3.3",
    "@vet402/middleware": "0.5.1",
  };
  for (const spec of PACKAGES) {
    const pkg = JSON.parse(read(`${spec.dir}/package.json`)) as { name: string; version: string };
    const floor = floors[pkg.name];
    if (!floor) continue;
    assert.ok(compareSemver(pkg.version, floor) > 0, `${pkg.name} ${pkg.version} must be > npm ${floor}`);
  }
});

function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}