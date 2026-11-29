import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL("..", import.meta.url)));
const MOCK_IMPORT = join(ROOT, "test", "cli-mock-fetch.mjs");

test("CLI --file prints warning screen without calling production vet402", () => {
  const dir = mkdtempSync(join(tmpdir(), "wallet-presign-cli-"));
  const file = join(dir, "402.json");
  writeFileSync(
    file,
    JSON.stringify({
      x402Version: 2,
      resource: { url: "https://api.example.com/v1/cli-fixture" },
      accepts: [
        {
          scheme: "exact",
          network: "eip155:42161",
          amount: "100",
          asset: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
          payTo: "0x0000000000000000000000000000000000000e05",
        },
      ],
    }),
  );

  const run = spawnSync(
    "npx",
    ["tsx", "src/cli.ts", "--file", file, "--skip-policy", "--origin", "https://vet402.test"],
    {
      cwd: ROOT,
      env: { ...process.env, NODE_OPTIONS: `--import=${MOCK_IMPORT}` },
      encoding: "utf8",
    },
  );

  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /\[STOP\]/);
  assert.match(run.stdout, /does not sign or pay/);
});