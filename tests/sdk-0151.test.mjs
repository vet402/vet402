// sdk-0151: design rows 1 and 7 (packages/sdk rows 2–5 live under packages/sdk/test/sdk-0151-*.test.mjs).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("seller-lint Solana v1 slugs use the payment genesis constants", async () => {
  const ids = await import("../packages/sdk/dist/solana-network-ids.js");
  const terms = await import("../packages/sdk/dist/terms-match.js");
  const ledger = await import("../packages/sdk/dist/spend-ledger.js");
  assert.equal(ids.SOLANA_MAINNET_NETWORK, "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp");
  assert.equal(ids.SOLANA_DEVNET_NETWORK, "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1");
  assert.equal(terms.SOLANA_MAINNET_NETWORK, ids.SOLANA_MAINNET_NETWORK);
  assert.equal(ledger.SOLANA_DEVNET_NETWORK, ids.SOLANA_DEVNET_NETWORK);
  const src = readFileSync(join(ROOT, "packages/sdk/src/seller-lint.ts"), "utf8");
  assert.match(src, /solana:\s*SOLANA_MAINNET_NETWORK/);
  assert.match(src, /"solana-devnet":\s*SOLANA_DEVNET_NETWORK/);
  assert.doesNotMatch(src, /spend-ledger/);
});

test("sdk and mcp keyless decision rate matches server DECISION_KEYLESS_LIMIT", () => {
  const limits = readFileSync(join(ROOT, "src/lib/api/keyless-limits.ts"), "utf8");
  const m = limits.match(/export const DECISION_KEYLESS_LIMIT = (\d+)/);
  assert.ok(m, "DECISION_KEYLESS_LIMIT");
  const server = Number(m[1]);
  const sdk = readFileSync(join(ROOT, "packages/sdk/src/keyless-copy.ts"), "utf8");
  const mcp = readFileSync(join(ROOT, "packages/mcp-server/src/keyless-copy.ts"), "utf8");
  assert.match(sdk, new RegExp(`KEYLESS_DECISION_PER_MINUTE = ${server}`));
  assert.match(mcp, new RegExp(`KEYLESS_DECISION_PER_MINUTE = ${server}`));
  for (const file of ["packages/sdk/src/index.ts", "packages/mcp-server/src/index.ts", "packages/mcp-server/src/api-client.ts"]) {
    assert.doesNotMatch(readFileSync(join(ROOT, file), "utf8"), /\b10\/min per IP/, file);
  }
});
