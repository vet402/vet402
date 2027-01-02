// protect_supported=true with the Protect terms on record: the free REST find and MCP find_x402_sellers.
// The one seller with terms ranks below 60 others, so a filter over the top rows alone would miss it.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { BASE_USDC_ADDRESS } from "@/lib/chain/config";
import type { FindListing } from "@/lib/find/reads";
import { PROTECT_TERMS_PG_LOCK, holdPgFileLock } from "./helpers/pg-file-lock";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("protect terms deep find pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  let unlock = async () => {};
  before(async () => {
    unlock = await holdPgFileLock(TEST_DB, PROTECT_TERMS_PG_LOCK);
  });
  // The MCP output schema reads the switch when it loads, as a deployment does.
  process.env.PROTECT_TERMS_ENABLED = "true";
  process.env.PROTECT_TERMS_FETCH_ENABLED = "true";
  delete process.env.PROTECT_RANKING_BLEND_ENABLED;

  const HOST = "pt-deep.example.com";
  const ORIGIN = `https://${HOST}`;
  const HASH = `0x${"ab".repeat(32)}`;
  const TOKEN = BASE_USDC_ADDRESS.toLowerCase();
  const clock = () => new Date();
  const secAt = () => Math.floor(clock().getTime() / 1000);
  /** find のモック行は import 時に 1 回だけ刻む（checkRows の checked_at が試験の途中で変わると deepEqual が落ちる）。 */
  const loadIso = new Date().toISOString();
  const listing = (host: string, i: number, delivered: number): FindListing => ({
    resourceKey: `${host}/api`,
    url: `https://${host}/api`,
    method: "GET",
    description: "Weather forecast API",
    observatoryId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    network: "eip155:8453",
    priceAsset: TOKEN,
    priceAmount: "10000",
    delivered30d: delivered,
    paidAttempts30d: 20,
    resultUnseen30d: 0,
    lastAttemptAt: loadIso,
  });
  const deep = listing(HOST, 1, 18);
  const listings = [...Array.from({ length: 60 }, (_, i) => listing(`better${i}.example.com`, i + 2, 20)), deep];
  const poolLimits: number[] = [];
  let verdict: "ALLOW" | "BLOCK" = "ALLOW";
  /** 50 sellers that also have terms and rank above the deep one. Their check says BLOCK. */
  const blocked = Array.from({ length: 50 }, (_, i) => listing(`pt-blocked${i}.example.com`, i + 200, 20));
  let withBlocked = false;
  let payToFlags: string[] = [];
  const findAlternatives = async (_like: string, limit: number) => {
    poolLimits.push(limit);
    return { fetchedAt: loadIso, listings: withBlocked ? [...blocked, ...listings] : listings };
  };
  /** Two sellers vet402 has not paid in 30 days. The second one has terms on record. */
  const untestedPlain = { ...listing("untested.example.com", 99, 0), paidAttempts30d: 0 };
  const untestedTerms = { ...listing("pt-untested.example.com", 98, 0), paidAttempts30d: 0 };
  let untestedRows = [untestedPlain];
  const findUntested = async () => untestedRows;
  const checkRows = async (rows: readonly { observatoryId: string }[]) =>
    new Map(rows.map((r) => [r.observatoryId, { recommendation: blocked.some((b) => b.observatoryId === r.observatoryId) ? ("BLOCK" as const) : verdict, reason_codes: [], checked_at: loadIso, pay_to_flags: payToFlags }]));

  // Every listing also takes USDC on the network the caller names, with deliveries there.
  const payable = (pw: { network: string; asset: string }) => ({
    accept: { scheme: "exact", network: pw.network, asset: pw.asset, amount: "10000", payTo: `0x${"1".repeat(40)}` },
    paidAttemptsOnAsset30d: 20,
    deliveredOnAsset30d: 20,
    lastDeliveredOnAssetAt: loadIso,
    lastDeliveredOnAssetTx: null,
    lastDeliveredOnAssetNetwork: pw.network,
  });

  const snapshot = async (validUntil: number, only?: string[]) => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const sec = secAt();
    const nowIso = clock().toISOString();
    const origins = only ?? [deep, untestedTerms, ...blocked].map((l) => new URL(l.url).origin);
    const items = origins.map((origin) => ({
      origin,
      method: "GET",
      path: "/api",
      declarationHash: HASH,
      requiredKeys: ["price"],
      termsSince: sec - 7200,
      offers: [{ network: "eip155:8453", token: TOKEN, orderMin: "500000", orderMax: "2000000", payerCanReclaimAfterSecondsMax: 3600 }],
    }));
    await getDb()!.execute(sql`
      INSERT INTO protect_terms_snapshot (id, accepting_new, as_of, valid_until, items, origin_trust, last_success_at)
      VALUES (1, true, ${sec - 60}, ${validUntil}, ${JSON.stringify(items)}::jsonb, ${JSON.stringify(Object.fromEntries(origins.map((o) => [o, "ALLOW"])))}::jsonb, ${nowIso}::timestamptz)
      ON CONFLICT (id) DO UPDATE SET accepting_new = true, as_of = excluded.as_of, valid_until = excluded.valid_until,
        items = excluded.items, origin_trust = excluded.origin_trust, last_success_at = ${nowIso}::timestamptz, fail_streak = 0`);
    const { resetProtectTermsReadCacheForTests } = await import("@/lib/protect-terms/read");
    resetProtectTermsReadCacheForTests();
  };

  const rest = async (query: string, filter = true) => {
    const { handleFind } = await import("@/lib/find/find-handler");
    const res = await handleFind(
      new Request(`https://vet402.com/api/v1/find?q=weather${filter ? "&protect_supported=true" : ""}${query}`),
      { findAlternatives, findUntested, checkRows, payWithRecords: async (ids: readonly string[], pw: { network: string; asset: string }) => new Map(ids.map((id) => [id, payable(pw)])), db: null } as Parameters<typeof handleFind>[1],
      { allowLimit: true, completeUrl: true, shortRule: true },
    );
    return { status: res.status, body: await res.json() };
  };
  const mcp = async (input: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => {
    const { findSellers } = await import("@/lib/mcp/tools");
    const { findSellersOutput } = await import("@/lib/mcp/schemas");
    const out = await findSellers({ findAlternatives, findUntested, checkFindRows: checkRows, ...extra } as unknown as Parameters<typeof findSellers>[0], {
      query: "weather",
      protect_supported: true,
      ...input,
    } as Parameters<typeof findSellers>[1]);
    return findSellersOutput.parse(out);
  };

  before(async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { canonicalUrl, resourceId, endpointHash } = await import("@/lib/ids/canonical");
    const db = getDb()!;
    for (const l of [deep, untestedTerms, ...blocked]) {
    const url = canonicalUrl(l.url)!.url;
    const origin = new URL(url).origin;
    const resourceKey = `${new URL(url).host}/api`;
    await db.execute(sql`DELETE FROM x402_endpoints WHERE canonical_url = ${url}`);
    await db.execute(sql`
      WITH e AS (
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, status, canonical_url, resource_id, endpoint_hash, last_seen_at)
        VALUES (${resourceKey}, ${url}, 'cdp_bazaar', 'GET', 'eip155:8453', ${`0x${"1".repeat(40)}`}, '10000', 'active', ${url}, ${resourceId("GET", url)}, ${endpointHash(url)}, ${clock().toISOString()}::timestamptz)
        RETURNING id)
      INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status, raw_response_meta)
      SELECT id, ${new Date(secAt() * 1000 - 3_600_000).toISOString()}::timestamptz, 'GET', 'pass', 402,
        ${JSON.stringify({ protect: { offers: [{ network: "eip155:8453", asset: TOKEN, amount: "500000" }], origin, declaration_hash: HASH } })}::jsonb
      FROM e`);
    }
  });
  beforeEach(async () => {
    verdict = "ALLOW";
    withBlocked = false;
    untestedRows = [untestedPlain];
    payToFlags = [];
    poolLimits.length = 0;
    await snapshot(secAt() + 1200);
  });
  after(async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    await getDb()!.execute(sql`DELETE FROM protect_terms_snapshot WHERE id = 1`);
    await unlock();
  });

  test("REST finds the seller with terms below 60 others, and lists no untested seller", async () => {
    const { status, body } = await rest("&limit=1");
    assert.equal(status, 200);
    assert.deepEqual(body.alternatives.map((a: { url: string }) => a.url), [deep.url]);
    assert.deepEqual(Object.keys(body.alternatives[0].protect_terms), ["other_payments_covered", "network", "order_min_usdc", "order_max_usdc", "required_keys"]);
    assert.equal((await rest("")).body.untested, undefined);
    assert.ok(poolLimits.every((n) => n === 500), String(poolLimits));
  });

  test("MCP finds the same seller in an answer its output schema accepts", async () => {
    const out = await mcp({ limit: 1 });
    assert.deepEqual(out.sellers.map((s) => s.url), [deep.url]);
    assert.equal((out.sellers[0] as { protect_terms?: { order_max_usdc: string } }).protect_terms?.order_max_usdc, "2.00");
    assert.deepEqual(out.untested, []);
    assert.ok(poolLimits.every((n) => n === 500), String(poolLimits));
  });

  test("a seller that also takes another network has terms on Base only", async () => {
    const onBase = await rest("&network=eip155:8453&pay_asset=USDC");
    assert.deepEqual(onBase.body.alternatives.map((a: { url: string }) => a.url), [deep.url], "control");
    const { body } = await rest("&network=eip155:42220&pay_asset=USDC");
    assert.deepEqual(body.alternatives, []);
    assert.equal(body.no_match.reason, "none_with_protect_terms");
  });

  test("with a pay network, a flagged payee is dropped and a kept seller has the five fields", async () => {
    const keys = ["other_payments_covered", "network", "order_min_usdc", "order_max_usdc", "required_keys"];
    const query = "&pay_network=eip155:8453&pay_asset=USDC";
    const mcpDeps = { payWithRecords: async (ids: readonly string[], pw: { network: string; asset: string }) => new Map(ids.map((id) => [id, payable(pw)])) };
    const both = async () => {
      const { body } = await rest(query);
      return [body, await mcp({ pay_network: "eip155:8453", pay_asset: "USDC" }, mcpDeps)] as const;
    };
    const [http, tool] = await both();
    assert.ok(http.pay_with && tool.pay_with, "both answers matched the pay network");
    for (const rows of [http.alternatives, tool.sellers]) {
      assert.deepEqual(rows.map((r: { url: string }) => r.url), [deep.url]);
      assert.deepEqual(Object.keys((rows[0] as { protect_terms: object }).protect_terms), keys);
    }
    payToFlags = ["payee_mismatch"];
    const [flaggedHttp, flaggedTool] = await both();
    assert.deepEqual([flaggedHttp.alternatives, flaggedHttp.no_match.reason], [[], "none_with_protect_terms"]);
    assert.deepEqual([flaggedTool.sellers, flaggedTool.no_match?.reason], [[], "none_with_protect_terms"]);
  });

  test("Protect taking no new orders is an empty success", async () => {
    await snapshot(secAt() + 1200, []);
    const { status, body } = await rest("");
    assert.deepEqual([status, body.alternatives, body.no_match.reason], [200, [], "none_with_protect_terms"]);
    assert.equal((await mcp()).no_match?.reason, "none_with_protect_terms");
  });

  test("a BLOCK seller is not shown, and both answers say none has terms", async () => {
    verdict = "BLOCK";
    const { status, body } = await rest("");
    assert.equal(status, 200);
    assert.deepEqual(body.alternatives, []);
    assert.equal(body.no_match.reason, "none_with_protect_terms");
    const out = await mcp();
    assert.deepEqual(out.sellers, []);
    assert.equal(out.no_match?.reason, "none_with_protect_terms");
    assert.equal(out.no_match?.message, body.no_match.message);
  });

  test("the refusal lists protect_supported and leaves out the tag filter that is off", async () => {
    const { handleFind } = await import("@/lib/find/find-handler");
    const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=weather&nope=1"), { findAlternatives, db: null } as Parameters<typeof handleFind>[1], { completeUrl: true, shortRule: true });
    const body = await res.json();
    assert.equal(res.status, 400);
    assert.ok(body.allowed.includes("protect_supported"));
    assert.ok(!body.allowed.includes("capability_tags"));
  });

  test("50 BLOCK sellers with terms above it do not hide the one that can be shown", async () => {
    withBlocked = true;
    const { body } = await rest("&limit=1");
    assert.deepEqual(body.alternatives.map((a: { url: string }) => a.url), [deep.url]);
    assert.deepEqual((await mcp({ limit: 1 })).sellers.map((s) => s.url), [deep.url]);
  });

  test("a plain find keeps its rows and their order, and marks only the seller with terms", async () => {
    const first = listings.splice(0, listings.length, listing("plain1.example.com", 2, 20), deep, listing("plain2.example.com", 3, 17));
    try {
      const urls = (rows: { url: string }[]) => rows.map((r) => r.url);
      const marked = (rows: { url: string; protect_terms?: unknown }[]) => urls(rows.filter((r) => "protect_terms" in r));
      const on = await rest("", false);
      const mcpOn = await mcp({ protect_supported: undefined });
      assert.deepEqual(marked(on.body.alternatives), [deep.url]);
      assert.deepEqual(Object.keys(on.body.alternatives[1].protect_terms), ["other_payments_covered", "network", "order_min_usdc", "order_max_usdc", "required_keys"]);
      assert.deepEqual(marked(mcpOn.sellers), [deep.url]);
      payToFlags = ["payee_mismatch"];
      assert.deepEqual(marked((await rest("", false)).body.alternatives), [], "a flagged payee");
      assert.deepEqual(marked((await mcp({ protect_supported: undefined })).sellers), []);
      payToFlags = [];

      await snapshot(secAt() - 10);
      const unread = await rest("", false);
      assert.equal(unread.status, 200, "terms nobody can read take nothing away from a plain find");
      assert.deepEqual(marked(unread.body.alternatives), []);
      assert.deepEqual((await mcp({ protect_supported: undefined })).sellers.map((s) => s.url), urls(mcpOn.sellers));

      process.env.PROTECT_TERMS_ENABLED = "false";
      const off = await rest("", false);
      const strip = (b: { alternatives: Record<string, unknown>[] }) => b.alternatives.map(({ protect_terms: _p, ...rest }) => rest);
      assert.deepEqual(strip(on.body), off.body.alternatives);
      assert.deepEqual(unread.body.alternatives, off.body.alternatives);
    } finally {
      process.env.PROTECT_TERMS_ENABLED = "true";
      listings.splice(0, listings.length, ...first);
    }
  });

  test("a check with terms: every other field stays as it was, and an answer over 9,900 bytes goes without", async () => {
    const { attachProtectTermsToCheck } = await import("@/lib/protect-terms/attach");
    const { CHECK_WITH_PROTECT_TERMS_MAX_BYTES } = await import("@/lib/protect-terms/copy");
    const input = { canonicalUrl: deep.url, method: "GET", recommendation: "ALLOW", notInCatalog: false, payToFlagsCount: 0, fullUrlNeeded: false };
    const body = { recommendation: "ALLOW", reason_codes: ["l0_pass"], next_action: "x", pad: "" };
    const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8");
    const { protect_terms: field, ...others } = await attachProtectTermsToCheck(body, input);
    assert.equal(field?.other_payments_covered, false);
    assert.deepEqual(others, body);
    const room = CHECK_WITH_PROTECT_TERMS_MAX_BYTES - size({ ...body, protect_terms: field });
    const full = await attachProtectTermsToCheck({ ...body, pad: "p".repeat(room) }, input);
    assert.equal(size(full), CHECK_WITH_PROTECT_TERMS_MAX_BYTES);
    assert.ok(full.protect_terms);
    assert.equal("protect_terms" in (await attachProtectTermsToCheck({ ...body, pad: "p".repeat(room + 1) }, input)), false);
    for (const over of [{ recommendation: "BLOCK" }, { notInCatalog: true }, { payToFlagsCount: 1 }, { fullUrlNeeded: true }, { askedNetwork: "eip155:42220" }])
      assert.equal("protect_terms" in (await attachProtectTermsToCheck(body, { ...input, ...over })), false, JSON.stringify(over));
  });

  test("MCP lists an untested seller only when it has terms, and marks it in a plain find", async () => {
    untestedRows = [untestedPlain, untestedTerms];
    const both = await mcp();
    assert.deepEqual([both.sellers.map((s) => s.url), both.untested.map((s) => s.url)], [[deep.url], [untestedTerms.url]]);
    assert.deepEqual(Object.keys((both.untested[0] as { protect_terms?: object }).protect_terms ?? {}), ["other_payments_covered", "network", "order_min_usdc", "order_max_usdc", "required_keys"]);

    const paid = listings.splice(0, listings.length, listing("plain1.example.com", 2, 20));
    try {
      const alone = await mcp();
      assert.deepEqual([alone.sellers, alone.untested.map((s) => s.url)], [[], [untestedTerms.url]]);
      assert.notEqual(alone.no_match?.reason, "none_with_protect_terms", "one seller with terms is in the answer");
      const plain = await mcp({ protect_supported: undefined });
      assert.deepEqual(plain.untested.map((s) => [s.url, "protect_terms" in s]), [[untestedPlain.url, false], [untestedTerms.url, true]]);
      payToFlags = ["payee_mismatch"];
      const flagged = await mcp();
      assert.deepEqual([flagged.untested, flagged.no_match?.reason], [[], "none_with_protect_terms"], "a flagged payee");
      payToFlags = [];
      verdict = "BLOCK";
      const none = await mcp();
      assert.deepEqual([none.untested, none.no_match?.reason], [[], "none_with_protect_terms"]);
    } finally {
      listings.splice(0, listings.length, ...paid);
    }
  });

  test("terms that run low answer the same from the kept row and from a fresh one", async () => {
    const { readProtectTermsForDisplay, resetProtectTermsReadCacheForTests } = await import("@/lib/protect-terms/read");
    const until = secAt() + 1200;
    const at = (left: number) => (until - left) * 1000;
    assert.equal((await readProtectTermsForDisplay(at(400)))?.ok, true);
    const kept = await readProtectTermsForDisplay(at(359));
    resetProtectTermsReadCacheForTests();
    assert.deepEqual([kept, await readProtectTermsForDisplay(at(359))], [{ ok: false, kind: "unreadable" }, { ok: false, kind: "unreadable" }]);
    resetProtectTermsReadCacheForTests();
    assert.equal((await readProtectTermsForDisplay(at(360)))?.ok, true);
  });

  test("off: no answer reads the terms table", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { PgDialect } = await import("drizzle-orm/pg-core");
    const { attachProtectTermsToCheck } = await import("@/lib/protect-terms/attach");
    const { resetProtectTermsReadCacheForTests } = await import("@/lib/protect-terms/read");
    const db = getDb()! as unknown as { execute: (q: never) => unknown };
    const real = db.execute.bind(db);
    let reads = 0;
    db.execute = (q) => {
      if (new PgDialect().sqlToQuery(q).sql.includes("protect_terms_snapshot")) reads += 1;
      return real(q);
    };
    const all = async () => {
      resetProtectTermsReadCacheForTests();
      await rest("", false);
      resetProtectTermsReadCacheForTests();
      await mcp({ protect_supported: undefined });
      resetProtectTermsReadCacheForTests();
      await attachProtectTermsToCheck({}, { canonicalUrl: deep.url, method: "GET", recommendation: "ALLOW", notInCatalog: false, payToFlagsCount: 0, fullUrlNeeded: false });
      return reads;
    };
    try {
      assert.equal(await all(), 3, "control: on, each answer reads it once");
      reads = 0;
      process.env.PROTECT_TERMS_ENABLED = "false";
      assert.equal(await all(), 0);
    } finally {
      process.env.PROTECT_TERMS_ENABLED = "true";
      db.execute = real;
    }
  });

  test("terms that are out of date answer unavailable, never a list", async () => {
    await snapshot(secAt() - 10);
    const { status, body } = await rest("");
    assert.equal(status, 503);
    assert.equal(body.error, "protect_terms_unavailable");
    await assert.rejects(mcp(), { code: "protect_terms_unavailable" });
    await snapshot(Math.floor(Date.now() / 1000) + 300);
    assert.equal((await rest("")).status, 503, "too close to the end to show, so no answer about who has terms");
  });
}
