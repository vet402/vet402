// public/.well-known/agent-registration.json の services に VetGate が1件あること。
// EIP-8004 registration-v1 の service は name・endpoint・任意の version
// （OASF は skills・domains）。道・価格・チェーン・リポジトリは description の1文。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FILE = join(process.cwd(), "public/.well-known/agent-registration.json");
const VETGATE_ENDPOINT = "https://vetgate-celo-orcin.vercel.app";
const VETGATE_DESCRIPTION =
  "Permit path /v1/permit is 0.01 USDC over x402 on Celo mainnet (eip155:42220); repository https://github.com/vet402/vetgate-celo.";

test("agent-registration.json parses and lists one VetGate service", () => {
  const raw = readFileSync(FILE, "utf8");
  const doc = JSON.parse(raw) as {
    type?: string;
    x402Support?: boolean;
    services?: Array<Record<string, unknown>>;
  };

  assert.equal(doc.type, "https://eips.ethereum.org/EIPS/eip-8004#registration-v1");
  assert.equal(doc.x402Support, true);
  assert.ok(Array.isArray(doc.services));

  const vetgate = doc.services.filter((s) => s.name === "VetGate");
  assert.equal(vetgate.length, 1);
  const service = vetgate[0];
  assert.equal(service.endpoint, VETGATE_ENDPOINT);
  assert.equal(service.description, VETGATE_DESCRIPTION);
  assert.deepEqual(Object.keys(service).sort(), ["description", "endpoint", "name"]);

  const names = doc.services.map((s) => s.name);
  assert.ok(names.includes("web"));
  assert.ok(names.includes("MCP"));
  assert.equal(names.filter((n) => n === "wallet").length, 2);
});
