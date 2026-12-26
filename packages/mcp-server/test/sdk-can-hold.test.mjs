import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { sdkCanHold, resetSdkCanHoldForTests } from "../dist/sdk-can-hold.js";
import { sdk014Root } from "./helpers/sdk-0.14.0-root.mjs";

test("sdkCanHold is true with the workspace-linked SDK", async () => {
  resetSdkCanHoldForTests();
  assert.equal(await sdkCanHold(), true);
});

test("sdkCanHold is false when @vet402/sdk is 0.14.0 without ack exports", () => {
  const hook = join(import.meta.dirname, "helpers/hook-sdk-0.14.0.mjs");
  const probe = join(import.meta.dirname, "helpers/probe-sdk-can-hold.mjs");
  const oldRoot = sdk014Root();
  const out = spawnSync(
    process.execPath,
    ["--import", hook, probe],
    {
      encoding: "utf8",
      timeout: 30_000,
      env: { ...process.env, DATABASE_URL: undefined, VET402_OLD_SDK_ROOT: oldRoot },
    },
  );
  assert.equal(out.status, 0, out.stderr || out.stdout);
  assert.equal(out.stdout.trim(), "false");
});