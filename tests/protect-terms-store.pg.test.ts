import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { jcsSerialize } from "@/lib/signing/jcs";
import { PROTECT_TERMS_PG_LOCK, holdPgFileLock } from "./helpers/pg-file-lock";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { PROTECT_SELLER_TERMS_TYPE } from "@/lib/protect-terms/parse";
import { BASE_USDC_ADDRESS } from "@/lib/chain/config";
import { runProtectTermsFetch } from "@/lib/protect-terms/fetch";
import { loadProtectTermsSnapshot, protectTermsMonitorOkAtAgeMs, protectTermsMonitorStale } from "@/lib/protect-terms/store";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("protect terms store (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  let unlock = async () => {};
  before(async () => {
    unlock = await holdPgFileLock(TEST_DB, PROTECT_TERMS_PG_LOCK);
    // Another file may have left a newer row, and a newer row is never replaced by an older one.
    const { db, sql } = await setup();
    await db.execute(sql`DELETE FROM protect_terms_snapshot`);
  });
  after(() => unlock());

  async function applySql(file: string) {
    const { spawnSync } = await import("node:child_process");
    const r = spawnSync("psql", [TEST_DB!, "-v", "ON_ERROR_STOP=1", "-f", file], { encoding: "utf8", cwd: process.cwd() });
    assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
  }

  async function setup() {
    await applySql("scripts/sql/2026-12-31-protect-terms-snapshot.sql");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    return { db, sql };
  }

  const TOKEN = BASE_USDC_ADDRESS.toLowerCase();
  /** Unix seconds within skew of Date.now(); fixed 1_700_000_000 made mapRow treat terms as expired. */
  const NOW = Math.floor(Date.now() / 1000) - 30;

  function wire(privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"], over: Record<string, unknown> = {}) {
    const body = {
      type: PROTECT_SELLER_TERMS_TYPE,
      environment: "mainnet",
      as_of: NOW,
      valid_until: NOW + 1200,
      accepting_new: true,
      items: [
        {
          origin: "https://store.example",
          method: "GET",
          path: "/p",
          declaration_hash: `0x${"b".repeat(64)}`,
          required_keys: ["price"],
          status: "active",
          terms_since: NOW - 10,
          offers: [
            {
              network: "eip155:8453",
              token: TOKEN,
              order_min: "500000",
              order_max: "2000000",
              fee_bps: 100,
              fee_min: "10000",
              payer_can_reclaim_after_seconds_max: 3600,
            },
          ],
        },
      ],
      ...over,
    };
    const sig = edSign(null, Buffer.from(jcsSerialize(body), "utf8"), privateKey).toString("hex");
    return { ...body, signature: `0x${sig}` };
  }

  test("store.pg: failure keeps prior terms and increments streak; third failure alerts once", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
    process.env.PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY = `0x${der.subarray(der.length - 32).toString("hex")}`;
    process.env.PROTECT_TERMS_FETCH_ENABLED = "true";
    process.env.PROTECT_SELLER_TERMS_URL = "https://example.com/protect-terms-test";
    await setup();

    const good = JSON.stringify(wire(privateKey));
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      if (calls === 1) return new Response(good, { status: 200, headers: { "content-type": "application/json" } });
      return new Response("{}", { status: 503 });
    };

    const publicResolve = async () => [{ address: "93.184.216.34", family: 4 as const }];
    const deps = {
      fetchImpl,
      nowSec: () => NOW,
      trustForOrigins: async () => ({ "https://store.example": "ALLOW" }),
      safeFetchOptions: { resolve: publicResolve },
    };
    assert.equal((await runProtectTermsFetch(deps)).ok, true);
    const afterOk = await loadProtectTermsSnapshot();
    assert.equal(afterOk?.terms?.items.length, 1);

    await runProtectTermsFetch(deps);
    await runProtectTermsFetch(deps);
    const third = await runProtectTermsFetch(deps);
    assert.equal(third.ok, false);
    if (!third.ok && "error" in third) {
      assert.equal(third.failStreak, 3);
      assert.equal(third.alerted, true);
    } else {
      assert.fail(`expected error result, got ${JSON.stringify(third)}`);
    }
    const afterFail = await loadProtectTermsSnapshot();
    assert.equal(afterFail?.terms?.items.length, 1);
    assert.equal(afterFail?.failStreak, 3);

    const fourth = await runProtectTermsFetch(deps);
    assert.equal(fourth.ok, false);
    if (!fourth.ok && "error" in fourth) {
      assert.equal(fourth.alerted, false);
    } else {
      assert.fail(`expected error result, got ${JSON.stringify(fourth)}`);
    }

    delete process.env.PROTECT_TERMS_FETCH_ENABLED;
  });

  test("store.pg: accepting_new false clears items and resets streak", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
    process.env.PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY = `0x${der.subarray(der.length - 32).toString("hex")}`;
    process.env.PROTECT_TERMS_FETCH_ENABLED = "true";
    process.env.PROTECT_SELLER_TERMS_URL = "https://example.com/protect-terms-test";
    await setup();
    const stop = wire(privateKey, { accepting_new: false, items: [] });
    const publicResolve = async () => [{ address: "93.184.216.34", family: 4 as const }];
    const res = await runProtectTermsFetch({
      fetchImpl: async () => new Response(JSON.stringify(stop), { status: 200 }),
      nowSec: () => NOW,
      trustForOrigins: async () => ({}),
      safeFetchOptions: { resolve: publicResolve },
    });
    assert.equal(res.ok, true);
    const row = await loadProtectTermsSnapshot();
    assert.equal(row?.acceptingNew, false);
    assert.equal(row?.terms?.items.length, 0);
    assert.equal(row?.failStreak, 0);
    process.env.PROTECT_TERMS_FETCH_ENABLED = "";
  });

  test("read: empty items are null", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
    process.env.PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY = `0x${der.subarray(der.length - 32).toString("hex")}`;
    process.env.PROTECT_TERMS_FETCH_ENABLED = "true";
    process.env.PROTECT_SELLER_TERMS_URL = "https://example.com/protect-terms-test";
    await setup();
    const stop = wire(privateKey, { accepting_new: false, items: [] });
    const publicResolve = async () => [{ address: "93.184.216.34", family: 4 as const }];
    await runProtectTermsFetch({
      fetchImpl: async () => new Response(JSON.stringify(stop), { status: 200 }),
      nowSec: () => NOW,
      trustForOrigins: async () => ({}),
      safeFetchOptions: { resolve: publicResolve },
    });
    const { readProtectTermsCached, resetProtectTermsReadCacheForTests } = await import("@/lib/protect-terms/read");
    resetProtectTermsReadCacheForTests();
    assert.equal(await readProtectTermsCached((NOW + 600) * 1000), null);
    delete process.env.PROTECT_TERMS_FETCH_ENABLED;
  });

  test("store.pg: older accepting_new false does not clear a newer row", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
    process.env.PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY = `0x${der.subarray(der.length - 32).toString("hex")}`;
    process.env.PROTECT_TERMS_FETCH_ENABLED = "true";
    process.env.PROTECT_SELLER_TERMS_URL = "https://example.com/protect-terms-test";
    await setup();
    const resolve = async () => [{ address: "93.184.216.34", family: 4 as const }];
    const newer = JSON.stringify(wire(privateKey, { as_of: NOW, valid_until: NOW + 1200 }));
    await runProtectTermsFetch({
      fetchImpl: async () => new Response(newer, { status: 200 }),
      nowSec: () => NOW,
      trustForOrigins: async () => ({ "https://store.example": "ALLOW" }),
      safeFetchOptions: { resolve },
    });
    const olderStop = JSON.stringify(
      wire(privateKey, {
        as_of: NOW - 10,
        valid_until: NOW - 10 + 1200,
        accepting_new: false,
        items: [],
      }),
    );
    await runProtectTermsFetch({
      fetchImpl: async () => new Response(olderStop, { status: 200 }),
      nowSec: () => NOW,
      trustForOrigins: async () => ({}),
      safeFetchOptions: { resolve },
    });
    const row = await loadProtectTermsSnapshot();
    assert.equal(row?.asOf, NOW);
    assert.equal(row?.terms?.items.length, 1);
    delete process.env.PROTECT_TERMS_FETCH_ENABLED;
  });

  test("store.pg: a late older snapshot does not overwrite a newer one", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
    process.env.PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY = `0x${der.subarray(der.length - 32).toString("hex")}`;
    process.env.PROTECT_TERMS_FETCH_ENABLED = "true";
    process.env.PROTECT_SELLER_TERMS_URL = "https://example.com/protect-terms-test";
    const { db, sql } = await setup();
    await db.execute(
      sql`UPDATE protect_terms_snapshot SET as_of = NULL, items = '[]'::jsonb, accepting_new = false WHERE id = 1`,
    );
    const resolve = async () => [{ address: "93.184.216.34", family: 4 as const }];
    let entered = 0;
    let releaseBoth: () => void = () => {};
    const bothEntered = new Promise<void>((r) => {
      releaseBoth = r;
    });
    const wait = async () => {
      entered += 1;
      if (entered >= 2) releaseBoth();
      await bothEntered;
    };
    const newer = JSON.stringify(wire(privateKey, { as_of: NOW, valid_until: NOW + 1200 }));
    const older = JSON.stringify(wire(privateKey, { as_of: NOW - 10, valid_until: NOW - 10 + 1200 }));
    await Promise.all([
      runProtectTermsFetch({
        fetchImpl: async () => {
          await wait();
          return new Response(newer, { status: 200 });
        },
        nowSec: () => NOW,
        trustForOrigins: async () => ({ "https://store.example": "ALLOW" }),
        safeFetchOptions: { resolve },
      }),
      runProtectTermsFetch({
        fetchImpl: async () => {
          await wait();
          await new Promise((r) => setTimeout(r, 300));
          return new Response(older, { status: 200 });
        },
        nowSec: () => NOW,
        trustForOrigins: async () => ({ "https://store.example": "ALLOW" }),
        safeFetchOptions: { resolve },
      }),
    ]);
    const row = await loadProtectTermsSnapshot();
    assert.equal(row?.asOf, NOW);
    delete process.env.PROTECT_TERMS_FETCH_ENABLED;
  });

  test("store.pg: body over 1 MiB is oversize and keeps prior items", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
    process.env.PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY = `0x${der.subarray(der.length - 32).toString("hex")}`;
    process.env.PROTECT_TERMS_FETCH_ENABLED = "true";
    process.env.PROTECT_SELLER_TERMS_URL = "https://example.com/protect-terms-test";
    await setup();
    const resolve = async () => [{ address: "93.184.216.34", family: 4 as const }];
    const good = JSON.stringify(wire(privateKey));
    await runProtectTermsFetch({
      fetchImpl: async () => new Response(good, { status: 200 }),
      nowSec: () => NOW,
      trustForOrigins: async () => ({ "https://store.example": "ALLOW" }),
      safeFetchOptions: { resolve },
    });
    const huge = "x".repeat(1024 * 1024 + 1);
    const failed = await runProtectTermsFetch({
      fetchImpl: async () => new Response(huge, { status: 200 }),
      nowSec: () => NOW,
      trustForOrigins: async () => ({}),
      safeFetchOptions: { resolve },
    });
    assert.equal(failed.ok, false);
    if (failed.ok || !("error" in failed)) assert.fail(JSON.stringify(failed));
    assert.equal(failed.error, "oversize");
    const row = await loadProtectTermsSnapshot();
    assert.equal(row?.terms?.items.length, 1);
    delete process.env.PROTECT_TERMS_FETCH_ENABLED;
  });

  test("store.pg: monitor-health staleness at 61 minutes", async () => {
    process.env.PROTECT_TERMS_FETCH_ENABLED = "true";
    const { db, sql } = await setup();
    const staleAt = new Date(Date.now() - 62 * 60_000).toISOString();
    await db.execute(sql`
      UPDATE protect_terms_snapshot SET last_success_at = ${staleAt}::timestamptz, first_fetch_at = ${staleAt}::timestamptz WHERE id = 1
    `);
    assert.equal(await protectTermsMonitorStale(), "stale");
    assert.equal(protectTermsMonitorOkAtAgeMs(58 * 60_000), true);
    assert.equal(protectTermsMonitorOkAtAgeMs(62 * 60_000), false);
    delete process.env.PROTECT_TERMS_FETCH_ENABLED;
  });
}