// python3 /Users/takeshi/Takeshi_Automation/output/1223/factory/memcap.py -- env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/cur_s14b3 npx tsx --test --test-force-exit --test-concurrency=2 tests/protect-terms-find.pg.test.ts
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { before, after, afterEach, test } from "node:test";
import { jcsSerialize } from "@/lib/signing/jcs";
import { isSubsequence } from "@/lib/protect-terms/find-filter";
import { BASE_USDC_ADDRESS } from "@/lib/chain/config";
import { PROTECT_SELLER_TERMS_TYPE } from "@/lib/protect-terms/parse";
import { runProtectTermsFetch } from "@/lib/protect-terms/fetch";
import { resetProtectTermsReadCacheForTests } from "@/lib/protect-terms/read";
import { REGISTRY_SNAPSHOT_TYPE, resetProtectRegistryCacheForTests } from "@/lib/protect/registry-snapshot";
import { FIND_DISCOVERY_FILTER_POOL_SIZE } from "@/lib/find/pool";
import { PROTECT_TERMS_PG_LOCK, holdPgFileLock } from "./helpers/pg-file-lock";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const FIXED_NOW_MS = Date.UTC(2027, 0, 20, 12, 0, 0);
/** 試験が Date.now を FIXED_NOW_MS に差し替えるので、SQL の日時も同じ基準に揃える（DB の now() だけが進むと 30 日シフトで落ちる）。 */
const fixedAt = (msAgo = 0) => new Date(FIXED_NOW_MS - msAgo);
const TOKEN = BASE_USDC_ADDRESS.toLowerCase();
const HASH_OK = `0x${"ab".repeat(32)}`;
/** The options of the free GET /api/v1/find. The paid find does not read the terms. */
const FREE_FIND = { allowLimit: true, completeUrl: true, shortRule: true } as const;
const HASH_BAD = `0x${"cd".repeat(32)}`;

const envSaved: Record<string, string | undefined> = {};
function setEnv(k: string, v: string | undefined) {
  if (!(k in envSaved)) envSaved[k] = process.env[k];
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

afterEach(() => {
  for (const [k, v] of Object.entries(envSaved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(envSaved)) delete envSaved[k];
  resetProtectTermsReadCacheForTests();
  resetProtectRegistryCacheForTests();
});

function installSignedRegistry(items: { origin: string; deliveryKey: string }[]) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const body = {
    type: REGISTRY_SNAPSHOT_TYPE,
    asOf: Math.floor(FIXED_NOW_MS / 1000),
    items: items.map((it) => ({ ...it, declarations: [] })),
  };
  const sig = edSign(null, Buffer.from(jcsSerialize(body), "utf8"), privateKey).toString("hex");
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  setEnv("PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY", `0x${der.subarray(der.length - 32).toString("hex")}`);
  setEnv("PROTECT_REGISTRY_SNAPSHOT_JSON", JSON.stringify({ ...body, signature: `0x${sig}` }));
  setEnv("PROTECT_REGISTRY_SNAPSHOT_URL", undefined);
  resetProtectRegistryCacheForTests();
}

if (!TEST_DB) {
  test("protect terms find filter pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  let unlock = async () => {};
  before(async () => {
    unlock = await holdPgFileLock(TEST_DB, PROTECT_TERMS_PG_LOCK);
  });
  after(() => unlock());

  async function applySql(file: string) {
    const { spawnSync } = await import("node:child_process");
    const r = spawnSync("psql", [TEST_DB!, "-v", "ON_ERROR_STOP=1", "-f", file], { encoding: "utf8", cwd: process.cwd() });
    assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
  }

  function protectMark(origin: string, hash: string, amount = "500000") {
    return {
      offers: [{ network: "eip155:8453", asset: TOKEN, amount }],
      origin,
      declaration_hash: hash,
    };
  }

  function wireTerms(privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"], items: unknown[]) {
    const sec = Math.floor(FIXED_NOW_MS / 1000);
    const body = {
      type: PROTECT_SELLER_TERMS_TYPE,
      environment: "mainnet",
      as_of: sec - 60,
      valid_until: sec - 60 + 1200,
      accepting_new: true,
      items,
    };
    const sig = edSign(null, Buffer.from(jcsSerialize(body), "utf8"), privateKey).toString("hex");
    return { body, sig: `0x${sig}` };
  }

  test("find: filtered rows are a subsequence of the unfiltered rank (flags x blend)", async (t) => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { readFindAlternatives } = await import("@/lib/find/reads");
    const { readFindUntested } = await import("@/lib/mcp/reads");
    const { handleFind } = await import("@/lib/find/find-handler");
    type FindDeps = import("@/lib/find/find-handler").FindDeps;
    const { FIND_WINDOW_DAYS, FIND_MIN_DELIVERED_RATE } = await import("@/lib/find/rank");
    const db = getDb()!;

    await applySql("scripts/sql/2026-12-31-protect-terms-snapshot.sql");
    await db.execute(
      sql`TRUNCATE protect_outcome_payers_internal, protect_outcomes, x402_l0_probes, x402_l1_purchases, x402_endpoints, protect_terms_snapshot RESTART IDENTITY CASCADE`,
    );

    const termsKeys = generateKeyPairSync("ed25519");
    const termsDer = termsKeys.publicKey.export({ format: "der", type: "spki" }) as Buffer;
    setEnv(
      "PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY",
      `0x${termsDer.subarray(termsDer.length - 32).toString("hex")}`,
    );

    const sec = Math.floor(FIXED_NOW_MS / 1000);
    const wireItem = (originHost: string) => ({
      origin: `https://${originHost}`,
      method: "GET",
      path: "/api",
      declaration_hash: HASH_OK,
      required_keys: ["price"],
      status: "active",
      terms_since: sec - 7200,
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
    });
    const signed = wireTerms(termsKeys.privateKey, [wireItem("pt-ok.example.com"), wireItem("pt-stale.example.com")]);
    const termsWire = JSON.stringify({ ...signed.body, signature: signed.sig });
    setEnv("PROTECT_TERMS_FETCH_ENABLED", "true");
    setEnv("PROTECT_SELLER_TERMS_URL", "https://protect-terms-find.test/terms");
    const fetchImpl = async () => new Response(termsWire, { status: 200, headers: { "content-type": "application/json" } });
    const fetchRes = await runProtectTermsFetch({
      fetchImpl,
      nowSec: () => sec,
      trustForOrigins: async () => ({
        "https://pt-ok.example.com": "ALLOW",
        "https://pt-stale.example.com": "ALLOW",
        "https://pt-block.example.com": "BLOCK",
        "https://pt-unknown.example.com": "UNKNOWN",
      }),
      safeFetchOptions: { resolve: async () => [{ address: "93.184.216.34", family: 4 as const }] },
    });
    if (!fetchRes.ok) assert.fail(`runProtectTermsFetch: ${JSON.stringify(fetchRes)}`);
    delete process.env.PROTECT_TERMS_FETCH_ENABLED;

    const { canonicalUrl, resourceId, endpointHash } = await import("@/lib/ids/canonical");
    const N = 520;
    const named = ["ok", "stale", "block", "flags", "badhash", "unknown"] as const;
    // Every row ties, so the name decides who is in the pool of 500. pt-* sorts before wx* with or without the hyphen (Linux collations skip it).
    for (let n = 1; n <= N; n++) {
      const url =
        n <= named.length
          ? `https://pt-${named[n - 1]}.example.com/api`
          : `https://wx${n}.example.com/api`;
      const c = canonicalUrl(url)!;
      const rid = resourceId("GET", c.url);
      const eh = endpointHash(c.url);
      const u = new URL(c.url);
      const resourceKey = `${u.host}${u.pathname}`.toLowerCase();
      await db.execute(sql`
        INSERT INTO x402_endpoints (
          resource_key, resource_url, source, method, network, pay_to, price_amount, description,
          status, canonical_url, resource_id, endpoint_hash, last_seen_at
        ) VALUES (
          ${resourceKey}, ${url}, 'cdp_bazaar', 'GET', 'eip155:8453',
          ${"0x" + n.toString(16).padStart(40, "0")},
          '10000',
          ${`Weather forecast API endpoint number ${n} for protect find subsequence test.`},
          'active', ${c.url}, ${rid}, ${eh},
          ${fixedAt((n % 5) * 3_600_000).toISOString()}::timestamptz
        )`);
    }

    const idsRaw = await db.execute(sql`
      SELECT id::text, resource_url, (regexp_replace(resource_url, '^https://([^/]+).*', '\\1')) AS host
      FROM x402_endpoints ORDER BY resource_url`);
    const idRows = (Array.isArray(idsRaw) ? idsRaw : (idsRaw as unknown as { rows: { id: string; resource_url: string; host: string }[] }).rows) as {
      id: string;
      resource_url: string;
      host: string;
    }[];

    const special: Record<string, { verdict: string | null; payFlags?: number; hash?: string; probedAgoMs?: number }> = {
      "pt-ok.example.com": { verdict: "ALLOW" },
      "pt-stale.example.com": { verdict: "ALLOW", probedAgoMs: 49 * 3_600_000 },
      "pt-block.example.com": { verdict: "BLOCK" },
      "pt-flags.example.com": { verdict: "ALLOW", payFlags: 1 },
      "pt-badhash.example.com": { verdict: "ALLOW", hash: HASH_BAD },
      "pt-unknown.example.com": { verdict: "ALLOW" },
    };
    for (const n of [7, 42, 99, 200, 400]) {
      special[`wx${n}.example.com`] = { verdict: "ALLOW" };
    }

    await db.execute(sql`
      INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, network, http_status_paid, payload_non_empty, tx_hash, spent_units, amount_units)
      SELECT e.id,
        ${fixedAt(0).toISOString()}::timestamptz - (g.i || ' hours')::interval,
        CASE WHEN g.i <= 12 THEN 'settled' ELSE 'settle_failed' END,
        'eip155:8453',
        CASE WHEN g.i <= 12 THEN 200 ELSE 500 END,
        CASE WHEN g.i <= 12 THEN true ELSE NULL END,
        '0x' || md5(e.id::text || '-' || g.i::text || '-ptfind'),
        '1000', '1000'
      FROM x402_endpoints e
      CROSS JOIN generate_series(1, 15) g(i)
      WHERE e.description LIKE 'Weather%'`);
    assert.equal(idRows.length, N);

    const okRow = idRows.find((r) => r.host === "pt-ok.example.com");
    assert.ok(okRow);
    const okPayRaw = await db.execute(sql`SELECT pay_to FROM x402_endpoints WHERE id = ${okRow!.id}::uuid`);
    const okPayRows = (Array.isArray(okPayRaw) ? okPayRaw : (okPayRaw as unknown as { rows: { pay_to: string }[] }).rows) as {
      pay_to: string;
    }[];
    installSignedRegistry([{ origin: "pt-ok.example.com", deliveryKey: okPayRows[0]!.pay_to }]);
    setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
    setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
    await db.execute(sql`
      INSERT INTO protect_outcomes (
        type, idempotency_key, payment_info_hash, item_index, batch_id, lane, chain, token, receiver, origin,
        amount, verdict, reason_codes, capture_tx_hash, void_tx_hash, decided_at, affiliated, key_id, signature, body_jcs
      ) VALUES (
        'protect_outcome.v1',
        '0x' || lpad('ptfind1', 64, 'b'),
        '0x' || lpad('ptfind2', 64, 'c'),
        null, null, 'lite', 'eip155:8453',
        '0x' || lpad('3', 40, 'd'),
        ${okPayRows[0]!.pay_to},
        'pt-ok.example.com',
        '1000000', 'pass', '[]'::jsonb,
        '0x' || lpad('5', 64, 'f'), null,
        ${fixedAt().toISOString()}::timestamptz, false, 'kid1', '0xab', '{}'
      )`);
    for (const row of idRows) {
      const spec = special[row.host];
      if (!spec) continue;
      const probedAt = new Date(FIXED_NOW_MS - (spec.probedAgoMs ?? 3_600_000));
      const mark = protectMark(`https://${row.host}`, spec.hash ?? HASH_OK);
      await db.execute(sql`
        INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status, raw_response_meta)
        VALUES (${row.id}::uuid, ${probedAt.toISOString()}::timestamptz, 'GET', 'pass', 402, ${JSON.stringify({ protect: mark })}::jsonb)`);
    }

    const verdictOf = new Map<
      string,
      { recommendation: string | null; pay_to_flags?: string[]; reason_codes: string[]; checked_at: string }
    >();
    for (const row of idRows) {
      const spec = special[row.host];
      if (!spec) continue;
      if (spec.verdict === "BLOCK")
        verdictOf.set(row.id, { recommendation: "BLOCK", pay_to_flags: [], reason_codes: [], checked_at: new Date(FIXED_NOW_MS).toISOString() });
      else if (spec.payFlags)
        verdictOf.set(row.id, {
          recommendation: "ALLOW",
          pay_to_flags: ["payee_mismatch"],
          reason_codes: [],
          checked_at: new Date(FIXED_NOW_MS).toISOString(),
        });
      else
        verdictOf.set(row.id, {
          recommendation: spec.verdict,
          reason_codes: [],
          checked_at: new Date(FIXED_NOW_MS).toISOString(),
        });
    }

    const opts = {
      limit: FIND_DISCOVERY_FILTER_POOL_SIZE,
      minDeliveredPct: Math.round(FIND_MIN_DELIVERED_RATE * 100),
      windowDays: FIND_WINDOW_DAYS,
    };
    const query = "weather";
    const depsBase = {
      findAlternatives: (like: string, limit: number, ctx?: unknown) => readFindAlternatives(db, like, { ...opts, limit, ...(ctx as object) }),
      findUntested: (like: string) => readFindUntested(db, like),
      db: null,
      checkRows: async (rows: readonly { observatoryId: string }[]) => {
        const m = new Map<
          string,
          { recommendation: string | null; pay_to_flags?: string[]; reason_codes: string[]; checked_at: string }
        >();
        for (const r of rows) {
          const v = verdictOf.get(r.observatoryId);
          if (v) m.set(r.observatoryId, v);
          else
            m.set(r.observatoryId, {
              recommendation: "ALLOW",
              pay_to_flags: [],
              reason_codes: [],
              checked_at: new Date(FIXED_NOW_MS).toISOString(),
            });
        }
        return m;
      },
    };

    const realNow = Date.now;
    const combos = [
      { blend: false, terms: false },
      { blend: true, terms: false },
      { blend: false, terms: true },
      { blend: true, terms: true },
    ] as const;

    for (const c of combos) {
      resetProtectRegistryCacheForTests();
      if (c.blend) setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
      else delete process.env.PROTECT_RANKING_BLEND_ENABLED;
      if (c.terms) {
        setEnv("PROTECT_TERMS_ENABLED", "true");
        setEnv("PROTECT_TERMS_FETCH_ENABLED", "true");
      } else {
        delete process.env.PROTECT_TERMS_ENABLED;
        delete process.env.PROTECT_TERMS_FETCH_ENABLED;
      }
      resetProtectTermsReadCacheForTests();
      if (c.terms) Date.now = () => FIXED_NOW_MS;
      else Date.now = realNow;

      const deps = {
        ...depsBase,
        ...(c.blend && !c.terms
          ? {
              protectRegistrationForRequest: async () => ({
                registry: {
                  ok: true as const,
                  active: new Map([["pt-ok.example.com", okPayRows[0]!.pay_to.toLowerCase()]]),
                },
              }),
            }
          : {}),
      } as FindDeps;

      const plain = await handleFind(
        new Request(`https://vet402.com/api/v1/find?q=${encodeURIComponent(query)}`),
        deps,
        FREE_FIND,
      );
      assert.equal(plain.status, 200);
      const plainUrls = ((await plain.json()) as { alternatives: { url: string }[] }).alternatives.map((a) => a.url);

      const filtered = await handleFind(
        new Request(`https://vet402.com/api/v1/find?q=${encodeURIComponent(query)}&protect_supported=true`),
        deps,
        FREE_FIND,
      );
      const filteredBody = await filtered.json();
      if (c.terms) {
        assert.equal(filtered.status, 200, JSON.stringify({ c, filteredBody }));
        const filteredUrls = (filteredBody.alternatives as { url: string }[]).map((a) => a.url);
        assert.ok(
          isSubsequence(filteredUrls, plainUrls, (a, b) => a === b),
          `not a subsequence blend=${c.blend} terms=${c.terms}`,
        );
        const banned = [
          "https://pt-block.example.com/api",
          "https://pt-flags.example.com/api",
          "https://pt-badhash.example.com/api",
          "https://pt-stale.example.com/api",
        ];
        for (const u of banned) assert.equal(filteredUrls.includes(u), false, u);
        assert.ok(filteredUrls.some((u) => u.includes("pt-ok.example.com")), "pt-ok should match");
      } else if (c.blend) {
        assert.equal(filtered.status, 200, JSON.stringify(filteredBody));
      } else {
        assert.equal(filtered.status, 400);
      }
    }
    Date.now = realNow;
  });

  test("find: one protect filter pass uses bounded L0 and snapshot reads", async () => {
    const realNow = Date.now;
    Date.now = () => FIXED_NOW_MS;
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { filterFindListingsByProtectTerms, findListingVerdict } = await import("@/lib/protect-terms/find-filter");
    const db = getDb()!;
    await applySql("scripts/sql/2026-12-31-protect-terms-snapshot.sql");
    const sec = Math.floor(FIXED_NOW_MS / 1000);
    const items = [
      {
        origin: "https://pt-ok.example.com",
        method: "GET",
        path: "/api",
        declarationHash: HASH_OK,
        requiredKeys: ["price"],
        termsSince: sec - 7200,
        offers: [
          {
            network: "eip155:8453",
            token: TOKEN,
            orderMin: "500000",
            orderMax: "2000000",
            payerCanReclaimAfterSecondsMax: 3600,
          },
        ],
      },
    ];
    await db.execute(sql`
      UPDATE protect_terms_snapshot SET
        accepting_new = true, as_of = ${sec - 60}, valid_until = ${sec + 1200},
        items = ${JSON.stringify(items)}::jsonb,
        origin_trust = '{"https://pt-ok.example.com":"ALLOW"}'::jsonb,
        last_success_at = ${fixedAt().toISOString()}::timestamptz, fail_streak = 0 WHERE id = 1`);
    setEnv("PROTECT_TERMS_ENABLED", "true");
    setEnv("PROTECT_TERMS_FETCH_ENABLED", "true");
    resetProtectTermsReadCacheForTests();

    const listings = Array.from({ length: 520 }, (_, i) => ({
      resourceKey: i === 0 ? "pt-ok.example.com/api" : `pt${i}.example.com/api`,
      url: i === 0 ? "https://pt-ok.example.com/api" : `https://pt${i}.example.com/api`,
      method: "GET",
      description: "weather",
      observatoryId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      network: "eip155:8453",
      priceAsset: null,
      priceAmount: "10000",
      delivered30d: 5,
      paidAttempts30d: 5,
      resultUnseen30d: 0,
      lastAttemptAt: new Date(FIXED_NOW_MS).toISOString(),
    }));

    let l0Sql = 0;
    let snapSql = 0;
    const origExecute = db.execute.bind(db);
    const wrapped = async (q: unknown) => {
      const text = JSON.stringify((q as { queryChunks?: unknown }).queryChunks ?? "");
      if (text.includes("x402_l0_probes")) l0Sql += 1;
      if (text.includes("protect_terms_snapshot")) snapSql += 1;
      return origExecute(q as never);
    };
    (db as { execute: typeof db.execute }).execute = wrapped as typeof db.execute;

    try {
      const pass = await filterFindListingsByProtectTerms(
        listings,
        FIXED_NOW_MS,
        () => findListingVerdict({ recommendation: "ALLOW", pay_to_flags: [] }),
        null,
      );
      assert.ok(pass.ok, JSON.stringify(pass));
      assert.deepEqual(pass.listings.map((l) => l.url), ["https://pt-ok.example.com/api"]);
      assert.equal(l0Sql, 1);
      assert.equal(snapSql, 1);
    } finally {
      (db as { execute: typeof db.execute }).execute = origExecute;
      Date.now = realNow;
    }
  });

  test("a snapshot of another shape adds no field and keeps the check answer", async () => {
    const realNow = Date.now;
    Date.now = () => FIXED_NOW_MS;
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { attachProtectTermsToCheck } = await import("@/lib/protect-terms/attach");
    const db = getDb()!;
    setEnv("PROTECT_TERMS_ENABLED", "true");
    setEnv("PROTECT_TERMS_FETCH_ENABLED", "true");
    const input = {
      canonicalUrl: "https://pt-ok.example.com/api",
      method: "GET",
      recommendation: "ALLOW",
      notInCatalog: false,
      payToFlagsCount: 0,
      fullUrlNeeded: false,
      nowMs: FIXED_NOW_MS,
    };
    const body = { recommendation: "ALLOW" };
    try {
      resetProtectTermsReadCacheForTests();
      assert.ok("protect_terms" in (await attachProtectTermsToCheck(body, input)), "control: the field is there");
      await db.execute(sql`UPDATE protect_terms_snapshot SET items = '[{"origin":"https://pt-ok.example.com"}]'::jsonb WHERE id = 1`);
      resetProtectTermsReadCacheForTests();
      assert.deepEqual(await attachProtectTermsToCheck(body, input), body);
    } finally {
      Date.now = realNow;
    }
  });
}
