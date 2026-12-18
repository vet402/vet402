import { test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash, createHmac } from "node:crypto";
import { __setDbForTests } from "@/lib/db/client";
import {
  createDashboardSession,
  LEGACY_DASHBOARD_SESSION_HASH_UNTIL,
  resolveDashboardSession,
} from "@/lib/dashboard/session";

test("dashboard session tokens use HMAC-SHA256 with pepper", () => {
  const src = readFileSync("src/lib/dashboard/session.ts", "utf8");
  assert.match(src, /createHmac\("sha256"/);
  assert.match(src, /DASHBOARD_SESSION_PEPPER/);
  assert.doesNotMatch(src, /createHash\("sha256"\).*sessionSecret/s);
});

test("pepper changes the stored hash", () => {
  const token = "a".repeat(64);
  const h1 = createHmac("sha256", "pepper-a").update(token).digest("hex");
  const h2 = createHmac("sha256", "pepper-b").update(token).digest("hex");
  assert.notEqual(h1, h2);
});

const envSnapshot = { ...process.env };

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in envSnapshot)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(envSnapshot)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  __setDbForTests(null);
  mock.timers.reset();
});

test("production uses API_KEY_PEPPER when DASHBOARD_SESSION_PEPPER is unset", async () => {
  process.env.APP_ENV = "production";
  delete process.env.DASHBOARD_SESSION_PEPPER;
  process.env.API_KEY_PEPPER = "prod-api-key-pepper";
  delete process.env.DASHBOARD_SESSION_SECRET;
  let storedHash: string | undefined;
  __setDbForTests({
    delete: () => ({ where: async () => undefined }),
    insert: () => ({
      values: async (row: { tokenHash: string }) => {
        storedHash = row.tokenHash;
      },
    }),
  } as never);
  const token = await createDashboardSession("00000000-0000-0000-0000-000000000001");
  assert.equal(
    storedHash,
    createHmac("sha256", "prod-api-key-pepper").update(token).digest("hex"),
  );
});

test("production refuses legacy session secret when both peppers are unset", async () => {
  process.env.APP_ENV = "production";
  delete process.env.DASHBOARD_SESSION_PEPPER;
  delete process.env.API_KEY_PEPPER;
  process.env.DASHBOARD_SESSION_SECRET = "legacy-only";
  __setDbForTests({
    delete: () => ({ where: async () => undefined }),
    insert: () => ({ values: async () => undefined }),
  } as never);
  await assert.rejects(
    () => createDashboardSession("00000000-0000-0000-0000-000000000001"),
    /DASHBOARD_SESSION_PEPPER or API_KEY_PEPPER/,
  );
});

test("createDashboardSession stores only the HMAC hash, not the raw token", async () => {
  process.env.DASHBOARD_SESSION_PEPPER = "test-session-pepper";
  let storedHash: string | undefined;
  const storedRows: Record<string, unknown>[] = [];
  __setDbForTests({
    delete: () => ({ where: async () => undefined }),
    insert: () => ({
      values: async (row: { tokenHash: string; apiKeyId: string }) => {
        storedHash = row.tokenHash;
        storedRows.push(row);
      },
    }),
  } as never);
  const token = await createDashboardSession("00000000-0000-0000-0000-000000000001");
  assert.equal(storedRows.length, 1);
  assert.equal(storedHash, createHmac("sha256", "test-session-pepper").update(token).digest("hex"));
  assert.notEqual(storedHash, token);
  assert.equal((storedRows[0] as { tokenHash: string }).tokenHash, storedHash);
});

test("legacy session cookie resolves once and upgrades stored token_hash to HMAC", async () => {
  process.env.DASHBOARD_SESSION_SECRET = "legacy-dashboard-secret";
  process.env.DASHBOARD_SESSION_PEPPER = "test-session-pepper";
  const token = "c".repeat(64);
  const apiKeyId = "00000000-0000-0000-0000-000000000010";
  // Pin the clock before the cutoff: this case is about the window when legacy hashes are still accepted.
  // It started failing on the real clock once LEGACY_DASHBOARD_SESSION_HASH_UNTIL passed (2026-12-16T00:00Z).
  mock.timers.enable({ apis: ["Date"], now: new Date(LEGACY_DASHBOARD_SESSION_HASH_UNTIL.getTime() - 60_000) });
  const legacyHash = createHash("sha256")
    .update(`legacy-dashboard-secret:${token}`)
    .digest("hex");
  const hmacHash = createHmac("sha256", "test-session-pepper").update(token).digest("hex");

  let selectCalls = 0;
  let upgraded = false;

  __setDbForTests({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            selectCalls++;
            if (selectCalls === 1) return [];
            if (selectCalls === 2) return [{ apiKeyId }];
            return [];
          },
        }),
      }),
    }),
    execute: async () => {
      upgraded = true;
    },
  } as never);

  const session = await resolveDashboardSession(token);
  assert.deepEqual(session, { apiKeyId });
  assert.equal(selectCalls, 2);
  assert.equal(upgraded, true);
  assert.notEqual(legacyHash, hmacHash);
});

test("legacy session cookie is rejected after the cutoff date", async () => {
  process.env.DASHBOARD_SESSION_SECRET = "legacy-dashboard-secret";
  process.env.DASHBOARD_SESSION_PEPPER = "test-session-pepper";
  const token = "d".repeat(64);

  const afterCutoff = new Date(LEGACY_DASHBOARD_SESSION_HASH_UNTIL.getTime() + 60_000);
  const clock = mock.timers;
  clock.enable({ apis: ["Date"], now: afterCutoff });

  let selectCalls = 0;
  __setDbForTests({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            selectCalls++;
            return [];
          },
        }),
      }),
    }),
    execute: async () => {
      assert.fail("legacy upgrade must not run after cutoff");
    },
  } as never);

  const session = await resolveDashboardSession(token);
  assert.equal(session, null);
  assert.equal(selectCalls, 1);

  clock.reset();
});