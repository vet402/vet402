// Celo と名指しした問いに、別の網の掲載の 402 が受け付ける Celo USDC から答える（規則 2027-01-05.1）。TEST_DATABASE_URL 必須。
// createdb -T tpl0102 cur_celoaccept_$RANDOM
// TEST_DATABASE_URL=postgres://localhost/cur_celoaccept_... timeout 300 npx tsx --test --test-force-exit --test-concurrency=1 tests/celo-accept-verdict-0102.pg.test.ts
import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { canonicalUrl, endpointHash, payeeId, resourceId } from "@/lib/ids/canonical";
import { CATALOG_SOURCE, normalizeResourceKey } from "@/lib/observatory/catalog-source";
import { decisionCache } from "@/lib/decision/cache";
import { CELO_ACCEPT_VERDICT_RULES_ROW } from "@/lib/decision/rules-version";
import { mcpDeps } from "@/lib/mcp/deps";
import { checkSeller } from "@/lib/mcp/tools";
import { checkSellerOutput } from "@/lib/mcp/schemas";
import { handleCheck } from "@/lib/api/check-handler";
import { handlePresign } from "@/lib/api/presign-handler";
import { checkBatchAnswerFieldsFromSeller } from "@/lib/api/check-batch-handler";
import { __resetCheckSellerLatencyHelpersForTests } from "@/lib/api/check-seller-cache";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";
import { SDN_SNAPSHOT } from "@/lib/payto-flags/ofac-sdn";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

const CELO = "eip155:42220";
const BASE = "eip155:8453";
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const CELO_USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PAY = "0x" + "aa".repeat(20);
const PAY_OLD = "0x" + "bb".repeat(20);
const SOL_PAY = "5rB4P9yhYT4BfWKvdy2Duhv6XUwnpqBTe6aJ1uXf35Tg";
const LISTED = SDN_SNAPSHOT.addresses.find((a) => /^0x/.test(a.address))!.address;

const HOST = "celo-accept-0102.example";
const urlOf = (path: string) => `https://${HOST}/${path}`;

const DAY = 86_400_000;
const EFFECTIVE = Date.parse(CELO_ACCEPT_VERDICT_RULES_ROW.effectiveAtUtc);
const NOW_MS = Math.max(Date.now(), EFFECTIVE) + DAY;
const ago = (days: number) => new Date(NOW_MS - days * DAY);

const STOP_TERMS = "The terms of a 402 cannot be compared with this record. Hold the payment until a person decides.";
const STOP_SANCTIONS = "Do not pay this URL. A recipient on this record is on the public OFAC SDN list.";
const STOP_MISMATCH =
  "Do not pay on the terms in this 402. None of its accepts match the terms vet402 recorded for this URL, and at least one names a different recipient, asset or scheme, or a higher price. Tell your user. Read accepts[].reason_codes.";
// REST の口（check・presign）は「(or lower)」を足す。MCP は足さない。
const PAY_REST = "Pay only if what you are about to send matches this record: same recipient, token, network, and amount (or lower). Payment can still fail after you pay.";
const PAY_MCP = "Pay only if what you are about to send matches this record: same recipient, token, network, and amount. Payment can still fail after you pay.";
const RECORD_CODES = ["l0_pass", "l1_delivered", "l2_undeclared"];
const CAPPED_CODES = [...RECORD_CODES, "network_not_delivered"];
const BLOCKED_CODES = [...RECORD_CODES, "pay_to_on_public_sanctions_list"];

type Json = Record<string, unknown>;
type Body = Json & {
  recommendation: string | null;
  reason_codes: string[];
  reasons?: { code: string; text: string }[];
  verified_terms: { network: string; pay_to: string; asset: string; amount: string; verified_at: string } | null;
  listing_recommendation?: string | null;
  next_action?: unknown;
  network_unmatched?: boolean;
  delivery?: { delivered: number; delivered_on_asked_network?: number; paid_attempts: number } | null;
  other_network_delivery?: { network: string; delivered_at: string; note: string };
};
type Raw = Record<string, unknown>;

const celoAccept = (payTo: string, asset: string = CELO_USDC): Raw => ({
  scheme: "exact", network: CELO, amount: "1000", asset, payTo, maxTimeoutSeconds: 60, extra: { name: "USDC", version: "2" },
});
const baseAccept = (payTo: string = PAY): Raw => ({
  scheme: "exact", network: BASE, amount: "1000", asset: BASE_USDC, payTo, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" },
});
const BOTH: Raw[] = [baseAccept(), celoAccept(PAY)];
const ASSET: Record<string, string> = { [BASE]: BASE_USDC, [CELO]: CELO_USDC, [SOL]: SOL_USDC };

if (!TEST_DB) {
  test("celo-accept-verdict pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.API_KEY_PEPPER ??= "celo-accept-0102-pepper";

  const db = () => getDb()!;
  let seq = 0;
  let caller = 0;

  const rowsOf = <T = Json>(raw: unknown): T[] => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
  const deps = (over: Json = {}) => ({ ...mcpDeps(), captureUsageNetwork: () => {}, ...over });
  const fresh = () => {
    decisionCache.clear();
    __resetCheckSellerLatencyHelpersForTests();
  };
  const ip = () => ({ "x-forwarded-for": `203.0.113.${(++caller % 250) + 1}` });
  const strip = (b: Json): Json => {
    const c = { ...b };
    delete c.rules_version;
    delete c.as_of;
    delete c.receipt;
    return c;
  };

  const wipe = async () => {
    const mine = sql`SELECT id FROM x402_endpoints WHERE resource_url LIKE ${`https://${HOST}/%`}`;
    await db().execute(sql`DELETE FROM x402_l0_probes WHERE endpoint_id IN (${mine})`);
    await db().execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (${mine})`);
    await db().execute(sql`DELETE FROM x402_endpoints WHERE resource_url LIKE ${`https://${HOST}/%`}`);
  };

  async function insertBaseListing(
    url: string,
    rawAccepts: Raw[],
    opts: { source?: string; lastSeenAt?: Date; payTo?: string; method?: string; network?: string; status?: string } = {},
  ): Promise<string> {
    const method = opts.method ?? "GET";
    const network = opts.network ?? BASE;
    const payTo = opts.payTo ?? PAY;
    const canon = canonicalUrl(url)!.url;
    const [row] = await db()
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: normalizeResourceKey(url),
        resourceUrl: url,
        canonicalUrl: canon,
        resourceId: resourceId(method, canon),
        source: opts.source ?? `celo0102_${++seq}`,
        network,
        method,
        payTo,
        payeeId: payeeId(network, payTo),
        priceAsset: ASSET[network],
        priceAmount: "1000",
        rawAccepts,
        status: opts.status ?? "active",
        endpointHash: endpointHash(`${canon}#${++seq}`),
        firstSeenAt: ago(90),
        lastSeenAt: opts.lastSeenAt ?? ago(0),
      })
      .returning();
    return row!.id as string;
  }

  async function addProbe(endpointId: string, method = "GET") {
    for (const hours of [1, 3, 5]) {
      await db().insert(schema.x402L0Probes).values({
        endpointId,
        probedAt: new Date(NOW_MS - hours * 3_600_000),
        verdict: "pass",
        method,
        dialect: "x402v2",
        httpStatus: 402,
        has402Challenge: true,
        acceptsValid: true,
        priceConsistent: true,
        metadataConsistent: true,
      });
    }
  }

  async function addPurchase(endpointId: string, opts: { network: string; daysAgo: number; payTo?: string; blindUntil?: Date }) {
    const tx = `0x${(++seq).toString(16).padStart(64, "5")}`;
    await db().insert(schema.x402L1Purchases).values({
      endpointId,
      attemptedAt: ago(opts.daysAgo),
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      settlementVerified: true,
      txHash: tx,
      authNonce: tx,
      network: opts.network,
      payTo: opts.payTo ?? PAY,
      asset: ASSET[opts.network],
      amountUnits: "1000",
      spentUnits: "1000",
      ...(opts.blindUntil ? { blindUntil: opts.blindUntil } : {}),
    });
  }

  /** Base の掲載（L0 pass）と購入。 */
  async function scene(
    path: string,
    purchases: { network: string; daysAgo: number; payTo?: string; blindUntil?: Date }[],
    rawAccepts: Raw[] = BOTH,
    opts: Parameters<typeof insertBaseListing>[2] = {},
  ): Promise<{ url: string; id: string; rid: string }> {
    const url = urlOf(path);
    const id = await insertBaseListing(url, rawAccepts, opts);
    await addProbe(id, opts.method ?? "GET");
    for (const p of purchases) await addPurchase(id, p);
    return { url, id, rid: resourceId(opts.method ?? "GET", canonicalUrl(url)!.url) };
  }

  const t2Scene = (path: string) => scene(path, [{ network: BASE, daysAgo: 1 }]);
  const t6Scene = (path: string) =>
    scene(path, [{ network: CELO, daysAgo: 1 }, { network: BASE, daysAgo: 2 }], [baseAccept(), celoAccept(PAY), celoAccept(LISTED)]);

  async function checkRes(url: string, network: string | null, d = deps()): Promise<Body> {
    const res = await handleCheck(
      new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(url)}${network ? `&network=${encodeURIComponent(network)}` : ""}`, { headers: ip() }),
      d,
      { completeUrl: true, allowEndpointPin: true },
    );
    const text = await res.text();
    assert.equal(res.status, 200, text);
    return JSON.parse(text) as Body;
  }

  async function decisionRes(rid: string, query: string, headers: Record<string, string> = {}): Promise<Response> {
    const { GET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    return GET(new NextRequest(`https://vet402.com/api/v1/resources/${rid}/decision?${query}`, { headers: { ...ip(), ...headers } }), {
      params: Promise.resolve({ resourceId: rid }),
    } as never);
  }

  async function decisionBody(rid: string, network: string | null, extra = ""): Promise<Body> {
    const res = await decisionRes(rid, `role=payer${network ? `&network=${encodeURIComponent(network)}` : ""}${extra}`);
    const text = await res.text();
    assert.equal(res.status, 200, text);
    return JSON.parse(text) as Body;
  }

  async function resolveBody(url: string, network: string): Promise<Json & { resource?: { resource_id: string }; network_unmatched?: boolean }> {
    const { GET } = await import("@/app/api/v1/resolve/route");
    const res = await GET(new NextRequest(`https://vet402.com/api/v1/resolve?q=${encodeURIComponent(url)}&method=GET&network=${network}`, { headers: ip() }));
    const text = await res.text();
    assert.equal(res.status, 200, text);
    return JSON.parse(text);
  }

  async function presignBody(url: string, accepts: Raw[], network: string | null): Promise<Body> {
    const res = await handlePresign(
      new Request("https://vet402.com/api/v1/check/presign", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...ip() },
        body: JSON.stringify({ challenge: { x402Version: 2, accepts }, url, method: "GET", ...(network ? { network } : {}) }),
      }),
      deps(),
    );
    const text = await res.text();
    assert.equal(res.status, 200, text);
    return JSON.parse(text) as Body;
  }

  type Mouths = Record<"check" | "decision" | "batch" | "presign" | "mcp", Body>;

  async function fiveMouths(s: { url: string; rid: string }, offers: Raw[] = [celoAccept(PAY)]): Promise<Mouths> {
    fresh();
    const check = await checkRes(s.url, CELO);
    fresh();
    const decision = await decisionBody(s.rid, CELO);
    fresh();
    const batch = (await checkBatchAnswerFieldsFromSeller(deps(), s.url, "GET", CELO)) as unknown as Body;
    fresh();
    const presign = await presignBody(s.url, offers, CELO);
    fresh();
    const mcp = checkSellerOutput.parse(await checkSeller(deps(), { url: s.url, method: "GET", network: CELO })) as unknown as Body;
    return { check, decision, batch, presign, mcp };
  }

  type Verdict = {
    recommendation: string;
    listing_recommendation?: string;
    reason_codes: string[];
    verified_terms: { network: string; pay_to: string } | null;
    next_action: { check: string; presign: string; mcp: string };
    /** presign は offer の語が足る時がある。 */
    presign_codes?: string[];
  };

  /** 5 つの口を値で比べる。decision と batch の答えには next_action の欄が無い。 */
  function assertSameVerdict(m: Mouths, want: Verdict) {
    for (const [mouth, b] of Object.entries(m) as [keyof Mouths, Body][]) {
      assert.equal(b.network_unmatched, undefined, `${mouth} network_unmatched`);
      assert.equal(b.recommendation, want.recommendation, `${mouth} recommendation ${JSON.stringify(b.reason_codes)}`);
      assert.deepEqual(b.reason_codes, mouth === "presign" ? (want.presign_codes ?? want.reason_codes) : want.reason_codes, `${mouth} reason_codes`);
      assert.deepEqual(
        b.verified_terms && { network: b.verified_terms.network, pay_to: b.verified_terms.pay_to },
        want.verified_terms,
        `${mouth} verified_terms`,
      );
      // check の口だけは、読める形の 2 欄（asset_symbol・amount_decimal）を足す。
      const full = m.mcp.verified_terms && (mouth === "check" ? { ...m.mcp.verified_terms, asset_symbol: "USDC", amount_decimal: "0.001" } : m.mcp.verified_terms);
      assert.deepEqual(b.verified_terms, full, `${mouth} verified_terms in full`);
      // presign だけは下げていない答えにも listing_recommendation（記録の判定）を常に持つ。
      const listing = want.listing_recommendation ?? (mouth === "presign" ? want.recommendation : undefined);
      assert.equal(b.listing_recommendation ?? undefined, listing, `${mouth} listing_recommendation`);
      assert.equal(b.next_action, mouth === "decision" || mouth === "batch" ? undefined : want.next_action[mouth], `${mouth} next_action`);
    }
  }

  const ALLOW_ON_CELO: Verdict = {
    recommendation: "ALLOW",
    reason_codes: RECORD_CODES,
    verified_terms: { network: CELO, pay_to: PAY },
    next_action: { check: PAY_REST, presign: PAY_REST, mcp: PAY_MCP },
  };
  const WARN_NOT_DELIVERED: Verdict = {
    recommendation: "WARN",
    listing_recommendation: "ALLOW",
    reason_codes: CAPPED_CODES,
    presign_codes: [...CAPPED_CODES, "offer_not_checked"],
    verified_terms: null,
    next_action: { check: STOP_TERMS, presign: STOP_TERMS, mcp: STOP_TERMS },
  };

  async function mcpCelo(url: string, d = deps()): Promise<Body> {
    fresh();
    return checkSellerOutput.parse(await checkSeller(d, { url, method: "GET", network: CELO })) as unknown as Body;
  }

  /** check・decision・MCP・batch が「判定なし」で、resolve も同じ。 */
  async function assertUnmatched(s: { url: string; rid: string }) {
    fresh();
    const check = await checkRes(s.url, CELO);
    fresh();
    const decision = await decisionBody(s.rid, CELO);
    fresh();
    const batch = (await checkBatchAnswerFieldsFromSeller(deps(), s.url, "GET", CELO)) as unknown as Body;
    const mcp = await mcpCelo(s.url);
    for (const [mouth, b] of Object.entries({ check, decision, batch, mcp })) {
      assert.equal(b.network_unmatched, true, `${mouth} network_unmatched`);
      assert.equal(b.recommendation, null, `${mouth} recommendation`);
      assert.deepEqual(b.reason_codes, [], `${mouth} reason_codes`);
    }
    const r = await resolveBody(s.url, "celo");
    assert.deepEqual([r.network_unmatched, r.resource!.resource_id], [true, s.rid]);
  }

  beforeEach(async () => {
    mock.timers.enable({ apis: ["Date"], now: NOW_MS });
    await wipe();
    fresh();
  });
  afterEach(async () => {
    setAfterResponseSchedulerForTest(null);
    await wipe();
    mock.timers.reset();
  });

  /** 鍵つきの判定は score 用に外の RPC を読む。届かせず、再試行もさせない（404）。 */
  const offlineFetch = () => {
    const m = mock.method(globalThis, "fetch", async () => new Response("", { status: 404 }));
    return () => m.mock.restore();
  };

  test("T1: a Celo delivery to the declared pay_to answers ALLOW on all five mouths", async () => {
    const s = await scene("t1", [{ network: CELO, daysAgo: 1 }]);
    const m = await fiveMouths(s);
    assertSameVerdict(m, ALLOW_ON_CELO);
    assert.equal(m.mcp.delivery!.delivered_on_asked_network, 1);
  });

  test("T2: a Base delivery only answers WARN network_not_delivered with no verified_terms", async () => {
    const s = await t2Scene("t2");
    const m = await fiveMouths(s);
    assertSameVerdict(m, WARN_NOT_DELIVERED);
    assert.equal(m.mcp.delivery!.delivered_on_asked_network, 0);
    for (const b of [m.check, m.presign, m.mcp]) assert.equal(String(b.next_action).includes("Pay only if what you are about to send matches"), false);
  });

  test("T3: one Celo delivery 10 days ago stays ALLOW after six newer Base deliveries", async () => {
    const s = await scene("t3", [{ network: CELO, daysAgo: 10 }, ...[9, 8, 7, 6, 5, 4].map((daysAgo) => ({ network: BASE, daysAgo }))]);
    const m = await fiveMouths(s);
    assertSameVerdict(m, ALLOW_ON_CELO);
    assert.equal(m.check.verified_terms!.verified_at, ago(10).toISOString());
    assert.equal(m.mcp.delivery!.delivered_on_asked_network, 1);
    assert.deepEqual([m.mcp.other_network_delivery!.network, m.mcp.other_network_delivery!.delivered_at], [BASE, ago(4).toISOString()]);
  });

  test("T4: Celo 35 days ago and Base 1 day ago answers WARN network_not_delivered", async () => {
    const s = await scene("t4", [{ network: CELO, daysAgo: 35 }, { network: BASE, daysAgo: 1 }]);
    const m = await fiveMouths(s);
    assertSameVerdict(m, WARN_NOT_DELIVERED);
  });

  test("T5: a Celo delivery to a recipient the 402 no longer names answers WARN", async () => {
    const s = await scene("t5", [{ network: CELO, daysAgo: 1, payTo: PAY_OLD }]);
    const m = await fiveMouths(s);
    assertSameVerdict(m, {
      ...WARN_NOT_DELIVERED,
      presign_codes: [...CAPPED_CODES, "offer_mismatch"],
      next_action: { check: STOP_TERMS, presign: STOP_MISMATCH, mcp: STOP_TERMS },
    });
    for (const [mouth, b] of Object.entries({ check: m.check, decision: m.decision, mcp: m.mcp })) {
      assert.equal(
        b.reasons!.find((r) => r.code === "network_not_delivered")!.text,
        "vet402's last delivered purchase on the network you named went to a recipient that is not in the USDC payments its 402 offers there and vet402 can test.",
        mouth,
      );
    }
    for (const [mouth, b] of Object.entries(m)) {
      assert.deepEqual([b.other_network_delivery!.network, b.other_network_delivery!.delivered_at], [CELO, ago(1).toISOString()], mouth);
    }
  });

  test("T6: a sanctioned second Celo recipient in the 402 answers BLOCK", async () => {
    const s = await t6Scene("t6");
    const m = await fiveMouths(s, [celoAccept(PAY), celoAccept(LISTED)]);
    assertSameVerdict(m, {
      recommendation: "BLOCK",
      reason_codes: BLOCKED_CODES,
      verified_terms: { network: CELO, pay_to: PAY },
      next_action: { check: STOP_SANCTIONS, presign: STOP_SANCTIONS, mcp: STOP_SANCTIONS },
    });
    for (const [mouth, b] of Object.entries({ check: m.check, decision: m.decision, batch: m.batch, mcp: m.mcp })) {
      assert.deepEqual((b.pay_to_flags as { pay_to: string }[]).map((f) => f.pay_to.toLowerCase()), [LISTED.toLowerCase()], mouth);
    }
    const accepts = m.presign.accepts as { terms_match: boolean; reason_codes: string[]; recommendation?: string }[];
    assert.deepEqual([accepts[1]!.terms_match, accepts[1]!.recommendation, accepts[1]!.reason_codes.includes("pay_to_on_public_sanctions_list")], [false, "BLOCK", true]);
  });

  test("T7: with an active Celo listing the raw_accepts path is not used", async () => {
    const s = await scene("t7", [{ network: CELO, daysAgo: 1 }]);
    const { celoAcceptMaterial } = await import("@/lib/answer/celo-accept-verdict");
    const { getEndpointWithNetwork } = await import("@/lib/resolve/lookup");
    const anchor = (await getEndpointWithNetwork(s.id))!.ref;
    assert.deepEqual((await celoAcceptMaterial(anchor, CELO, new Date()))!.declaredPayTos, [PAY], "without a Celo row the material exists");
    const celoId = await insertBaseListing(s.url, [celoAccept(PAY)], { network: CELO });
    await addProbe(celoId);
    assert.equal(await celoAcceptMaterial(anchor, CELO, new Date()), null);
    const without = { celoAcceptMaterial: async () => null };
    const offers = [celoAccept(PAY)];
    const ask = async (d: ReturnType<typeof deps>) => {
      fresh();
      const check = await checkRes(s.url, CELO, d);
      fresh();
      const batch = (await checkBatchAnswerFieldsFromSeller(d, s.url, "GET", CELO)) as unknown as Body;
      fresh();
      const res = await handlePresign(
        new Request("https://vet402.com/api/v1/check/presign", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...ip() },
          body: JSON.stringify({ challenge: { x402Version: 2, accepts: offers }, url: s.url, method: "GET", network: CELO }),
        }),
        d,
      );
      assert.equal(res.status, 200);
      const presign = (await res.json()) as Body;
      return { check: strip(check), batch: strip(batch), presign: strip(presign), mcp: strip(await mcpCelo(s.url, d)) };
    };
    const normal = await ask(deps());
    assert.deepEqual(normal, await ask(deps(without)));
    assert.equal(normal.mcp.record_url, `https://vet402.com/observatory/e/${celoId}`);
    assert.equal(normal.check.network_unmatched, undefined);
  });

  test("T8: a delisted Celo listing blocks the raw_accepts path", async () => {
    const s = await scene("t8", [{ network: CELO, daysAgo: 1 }]);
    await insertBaseListing(s.url, [celoAccept(PAY)], { network: CELO, status: "delisted" });
    await assertUnmatched(s);
  });

  test("T9: a stale cdp_bazaar listing stays network_unmatched; a fresh one answers", async () => {
    const s = await scene("t9", [{ network: CELO, daysAgo: 1 }], BOTH, { source: CATALOG_SOURCE, lastSeenAt: new Date(NOW_MS - 37 * 3_600_000) });
    await assertUnmatched(s);
    await db().execute(sql`UPDATE x402_endpoints SET last_seen_at = ${new Date(NOW_MS - 35 * 3_600_000).toISOString()}::timestamptz WHERE id = ${s.id}::uuid`);
    assert.equal((await mcpCelo(s.url)).recommendation, "ALLOW");
  });

  test("T10: a Celo accept with another asset stays network_unmatched", async () => {
    const s = await scene("t10", [{ network: CELO, daysAgo: 1 }], [baseAccept(), celoAccept(PAY, "0x" + "11".repeat(20))]);
    await assertUnmatched(s);
  });

  test("T11: Celo purchases of the POST endpoint do not count for the GET ask", async () => {
    const s = await t2Scene("t11");
    const ask = async () => {
      fresh();
      const check = await checkRes(s.url, CELO);
      fresh();
      const decision = await decisionBody(s.rid, CELO);
      const mcp = await mcpCelo(s.url);
      return [check, decision, mcp].map((b) => ({
        recommendation: b.recommendation,
        reason_codes: b.reason_codes,
        verified_terms: b.verified_terms,
        delivery: b.delivery ?? null,
        other: b.other_network_delivery ?? null,
      }));
    };
    const before = await ask();
    await scene("t11", [{ network: CELO, daysAgo: 1 }, { network: CELO, daysAgo: 2 }], BOTH, { method: "POST" });
    const after = await ask();
    assert.deepEqual(after, before);
    for (const b of after) assert.deepEqual([b.recommendation, b.verified_terms], ["WARN", null]);
    assert.deepEqual([after[2]!.delivery!.paid_attempts, after[2]!.delivery!.delivered, after[2]!.delivery!.delivered_on_asked_network], [1, 1, 0]);
  });

  test("T12: Base, Solana and unnamed answers never depend on the Celo material", async () => {
    const s = await scene("t12", [{ network: CELO, daysAgo: 2 }, { network: BASE, daysAgo: 1 }]);
    const solUrl = urlOf("t12-sol");
    const solId = await insertBaseListing(solUrl, [{ scheme: "exact", network: SOL, amount: "1000", asset: SOL_USDC, payTo: SOL_PAY }], { network: SOL, payTo: SOL_PAY });
    await addProbe(solId);
    await addPurchase(solId, { network: SOL, daysAgo: 1, payTo: SOL_PAY });
    const boom = deps({
      celoAcceptMaterial: async () => {
        throw new Error("celoAcceptMaterial must not be read");
      },
    });
    for (const [url, network] of [[s.url, BASE], [s.url, null], [solUrl, SOL], [solUrl, null]] as const) {
      const ask = async (d: ReturnType<typeof deps>) => {
        fresh();
        const check = await checkRes(url, network, d);
        fresh();
        const mcp = (await checkSeller(d, { url, method: "GET", ...(network ? { network } : {}) })) as unknown as Body;
        return [strip(check), strip(mcp)];
      };
      const normal = await ask(deps());
      assert.deepEqual(await ask(boom), normal, `${url} ${network}`);
      assert.deepEqual(normal.map((b) => b.recommendation), ["ALLOW", "ALLOW"], `${url} ${network}`);
    }
    // Celo を先に聞いても、控えを消さずに聞いた Base の答えは変わらない。
    const baseAsk = async () => [
      strip(await checkRes(s.url, BASE)),
      strip(await decisionBody(s.rid, BASE)),
      strip((await checkSeller(deps(), { url: s.url, method: "GET", network: BASE })) as unknown as Body),
    ];
    fresh();
    const before = await baseAsk();
    fresh();
    assert.equal((await checkRes(s.url, CELO)).recommendation, "ALLOW");
    assert.equal((await decisionBody(s.rid, CELO)).recommendation, "ALLOW");
    assert.equal(((await checkSeller(deps(), { url: s.url, method: "GET", network: CELO })) as unknown as Body).recommendation, "ALLOW");
    assert.deepEqual(await baseAsk(), before);
    assert.deepEqual(before.map((b) => (b.verified_terms as Body["verified_terms"])!.network), [BASE, BASE, BASE]);
  });

  test("T13: a Celo purchase still blind is not counted", async () => {
    const s = await scene("t13", [{ network: CELO, daysAgo: 1, blindUntil: new Date(NOW_MS + DAY) }, { network: BASE, daysAgo: 1 }]);
    const m = await fiveMouths(s);
    assertSameVerdict(m, WARN_NOT_DELIVERED);
    assert.deepEqual([m.mcp.delivery!.paid_attempts, m.mcp.delivery!.delivered, m.mcp.delivery!.delivered_on_asked_network], [1, 1, 0]);
    await db().execute(sql`UPDATE x402_l1_purchases SET blind_until = ${ago(30).toISOString()}::timestamptz WHERE blind_until IS NOT NULL`);
    assert.equal((await mcpCelo(s.url)).recommendation, "ALLOW", "after the blind period the same purchase counts");
  });

  test("T14: keyless counts of a Celo verdict match a Base verdict; unmatched is not counted", async () => {
    const env = { DECISION_KEYLESS_READ: process.env.DECISION_KEYLESS_READ, KEYLESS_DAILY_X402: process.env.KEYLESS_DAILY_X402 };
    process.env.DECISION_KEYLESS_READ = "1";
    process.env.KEYLESS_DAILY_X402 = "1";
    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    try {
      const s = await scene("t14", [{ network: CELO, daysAgo: 2 }, { network: BASE, daysAgo: 1 }]);
      const noGate = await scene("t14-nogate", [{ network: BASE, daysAgo: 1 }], [baseAccept()]);
      let host = 0;
      const counts = async (rid: string, network: string) => {
        await db().execute(sql`TRUNCATE client_usage_daily, client_usage_daily_network, keyless_daily_usage, ip_rate_limits`);
        fresh();
        const res = await decisionRes(rid, `role=payer&network=${encodeURIComponent(network)}`, { "x-forwarded-for": `198.51.100.${++host}`, "user-agent": "curl/8.0.0" });
        assert.equal(res.status, 200);
        const body = (await res.json()) as Body;
        while (pending.length) await pending.shift()!();
        await new Promise((r) => setTimeout(r, 300)); // 枠の払い戻しは応答と別に走る。
        const read = async (q: ReturnType<typeof sql>) => [...rowsOf(await db().execute(q))];
        return {
          verdict: [body.recommendation, body.network_unmatched ?? false],
          usage: await read(sql`SELECT client, route, count::int AS count FROM client_usage_daily ORDER BY client, route`),
          network: await read(sql`SELECT client, route, network, count::int AS count FROM client_usage_daily_network ORDER BY client, route, network`),
          daily: (await read(sql`SELECT count::int AS count FROM keyless_daily_usage`)).map((r) => r.count),
          minute: (await read(sql`SELECT count::int AS count FROM ip_rate_limits WHERE bucket_key LIKE 'decision:%'`)).map((r) => r.count),
        };
      };
      const counted = (network: string) => ({
        verdict: ["ALLOW", false],
        usage: [{ client: "other", route: "decision", count: 1 }],
        network: [{ client: "other", route: "decision", network, count: 1 }],
        daily: [1],
        minute: [1],
      });
      assert.deepEqual(await counts(s.rid, CELO), counted(CELO));
      assert.deepEqual(await counts(s.rid, BASE), counted(BASE));
      // 日の枠は答えを引く前に数える。分の枠は戻し、呼び出しの件数は足さない。
      const unmatched = { verdict: [null, true], usage: [], network: [], daily: [1], minute: [0] };
      assert.deepEqual(await counts(noGate.rid, CELO), unmatched);
      assert.deepEqual(await counts(s.rid, "eip155:42161"), unmatched);
    } finally {
      for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test("T15: the rule takes effect exactly at effectiveAtUtc", async () => {
    const s = await scene("t15", [{ network: CELO, daysAgo: 3 }]);
    mock.timers.setTime(EFFECTIVE - 1);
    fresh();
    const checkBefore = await checkRes(s.url, CELO);
    fresh();
    const decisionBefore = await decisionBody(s.rid, CELO);
    for (const b of [checkBefore, decisionBefore]) assert.deepEqual([b.network_unmatched, b.recommendation], [true, null]);
    assert.equal((await resolveBody(s.url, "celo")).network_unmatched, true);
    mock.timers.setTime(EFFECTIVE);
    fresh();
    const check = await checkRes(s.url, CELO);
    fresh();
    const decision = await decisionBody(s.rid, CELO);
    for (const b of [check, decision]) {
      assert.deepEqual([b.network_unmatched, b.recommendation, b.verified_terms!.network, b.rules_version], [undefined, "ALLOW", CELO, CELO_ACCEPT_VERDICT_RULES_ROW.version]);
    }
    const resolved = await resolveBody(s.url, "celo");
    assert.deepEqual([resolved.network_unmatched, resolved.resource!.resource_id], [undefined, s.rid]);
  });

  test("T16: a keyed retry with the same Idempotency-Key replays the same body", async () => {
    const restoreFetch = offlineFetch();
    try {
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { key } = await createApiKey({ plan: "pro", name: "celo0102-idem", ownerRelation: "external" });
      const wrong: string[] = [];
      for (const [mk, want] of [[t2Scene, "WARN"], [t6Scene, "BLOCK"]] as const) {
        const s = await mk(`t16-${want.toLowerCase()}`);
        const twice = async (network: string) => {
          const headers = { authorization: `Bearer ${key}`, "idempotency-key": `celo0102-${want}-${network}-${NOW_MS}` };
          const ask = async () => {
            fresh();
            const res = await decisionRes(s.rid, `role=payer&network=${encodeURIComponent(network)}`, headers);
            const text = await res.text();
            assert.equal(res.status, 200, text);
            return { replay: res.headers.get("Idempotent-Replay"), body: JSON.parse(text) as Body };
          };
          return [await ask(), await ask()] as const;
        };
        const [first, second] = await twice(CELO);
        assert.deepEqual([first.body.recommendation, first.replay], [want, null]);
        assert.deepEqual(second.body, first.body, want);
        // 対照: 掲載のある網（Base）の同じ形の再送は replay になる。
        assert.equal((await twice(BASE))[1].replay, "true", `${want}: Base control`);
        if (second.replay !== "true") wrong.push(`${want}: Celo retry was not replayed (Idempotent-Replay=${second.replay})`);
      }
      assert.deepEqual(wrong, []);
    } finally {
      restoreFetch();
    }
  });

  test("T17: the decision log records the Celo verdict the caller was given", async (t) => {
    const present = rowsOf<{ ok: boolean }>(await db().execute(sql`SELECT to_regclass('public.decision_log_entries') IS NOT NULL AS ok`))[0]!.ok;
    if (!present) {
      for (const f of ["2026-10-26-decision-usage-chain.sql", "2026-12-24-hook-usage-daily.sql", "2026-12-29-batch-usage-count.sql", "2026-12-30-decision-log.sql"]) {
        execFileSync("psql", [TEST_DB!, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", f)], { stdio: "pipe" });
      }
    }
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { DECISION_LOG_CHAIN } = await import("@/lib/api/decision-log");
    const { GET: checkGET } = await import("@/app/api/v1/check/route");
    const { id: keyId, key } = await createApiKey({ plan: "pro", name: "celo0102-log", ownerRelation: "external" });
    await db().execute(sql`
      INSERT INTO decision_log_consents (api_key_id, chain, consented_at, evidence_url)
      VALUES (${keyId}::uuid, ${DECISION_LOG_CHAIN}, now(), 'https://example.com/consent')`);
    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    const drain = async () => {
      while (pending.length) await pending.shift()!();
    };
    const auth = { authorization: `Bearer ${key}`, "user-agent": "curl/8.0.0" };
    const wrong: string[] = [];
    const restoreFetch = offlineFetch();
    t.after(restoreFetch);
    const cases = [
      [await scene("t17-allow", [{ network: CELO, daysAgo: 1 }]), "ALLOW"],
      [await t2Scene("t17-warn"), "WARN"],
      [await t6Scene("t17-block"), "BLOCK"],
    ] as const;
    for (const [s, want] of cases) {
      await db().execute(sql`DELETE FROM decision_log_entries`);
      fresh();
      const checked = await checkGET(new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(s.url)}&network=celo`, { headers: { ...ip(), ...auth } }));
      assert.equal(checked.status, 200);
      assert.equal(((await checked.json()) as Body).recommendation, want);
      await drain();
      fresh();
      const decided = await decisionRes(s.rid, "role=payer&network=celo", auth);
      assert.equal(decided.status, 200);
      assert.equal(((await decided.json()) as Body).recommendation, want);
      await drain();
      const rows = rowsOf<{ entry: string; chain: string; verdict: string }>(
        await db().execute(sql`SELECT entry, chain, verdict FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid ORDER BY entry`),
      );
      const expected = [{ entry: "check", chain: CELO, verdict: want }, { entry: "resource_decision", chain: CELO, verdict: want }];
      if (JSON.stringify(rows) !== JSON.stringify(expected)) wrong.push(`${want}: ${JSON.stringify(rows)}`);
    }
    assert.deepEqual(wrong, []);
  });

  test("T18: resolve drops network_unmatched only when the Celo material exists", async () => {
    const withGate = await t2Scene("t18");
    const noGate = await scene("t18-nogate", [{ network: BASE, daysAgo: 1 }], [baseAccept()]);
    const yes = await resolveBody(withGate.url, "celo");
    assert.deepEqual([yes.network_unmatched, yes.resource!.resource_id], [undefined, withGate.rid]);
    const no = await resolveBody(noGate.url, "celo");
    assert.deepEqual([no.network_unmatched, no.resource!.resource_id], [true, noGate.rid]);
  });

  test("T19: allow_without_l1=true lifts the network cap; role=payee is unchanged", async () => {
    const s = await t2Scene("t19");
    const b = await decisionBody(s.rid, CELO, "&allow_without_l1=true");
    assert.deepEqual([b.recommendation, b.reason_codes, b.verified_terms, b.listing_recommendation], ["ALLOW", RECORD_CODES, null, undefined]);
    const noGate = await scene("t19-nogate", [{ network: BASE, daysAgo: 1 }], [baseAccept()]);
    const payee = async (rid: string) => {
      fresh();
      const res = await decisionRes(rid, `role=payee&payer=0x${"11".repeat(20)}&network=celo`);
      assert.equal(res.status, 200);
      return (await res.json()) as Body;
    };
    const baseline = await payee(noGate.rid);
    assert.deepEqual([baseline.network_unmatched, baseline.recommendation], [true, null]);
    assert.deepEqual(await payee(s.rid), baseline);
  });

  test("T20: an unreadable listing table answers 503 decision_unavailable", async () => {
    const s = await t2Scene("t20");
    await db().execute(sql`ALTER TABLE x402_endpoints RENAME TO x402_endpoints_absent`);
    try {
      const res = await decisionRes(s.rid, "role=payer&network=celo");
      const body = (await res.json()) as Body & { error: string };
      assert.deepEqual([res.status, body.error, body.recommendation], [503, "decision_unavailable", undefined]);
    } finally {
      await db().execute(sql`ALTER TABLE x402_endpoints_absent RENAME TO x402_endpoints`);
    }
  });

  test("T21: a listed second Celo recipient answers BLOCK with operator_blacklist, and a saved ALLOW is not replayed", async () => {
    const offers = [baseAccept(), celoAccept(PAY), celoAccept(PAY_OLD)];
    const s = await scene("t21", [{ network: CELO, daysAgo: 1 }], offers);
    const restoreFetch = offlineFetch();
    try {
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { key } = await createApiKey({ plan: "pro", name: "celo0102-list", ownerRelation: "external" });
      const keyed = async () => {
        fresh();
        const res = await decisionRes(s.rid, `role=payer&network=${encodeURIComponent(CELO)}`, { authorization: `Bearer ${key}`, "idempotency-key": `celo0102-list-${NOW_MS}` });
        const body = (await res.json()) as Body;
        return [res.status, body.recommendation, body.reason_codes.includes("operator_blacklist"), res.headers.get("Idempotent-Replay")];
      };
      assert.deepEqual(await keyed(), [200, "ALLOW", false, null]);
      await db().insert(schema.customerLists).values({ apiKeyId: null, wallet: PAY_OLD, listType: "blacklist" });
      assert.deepEqual(await keyed(), [200, "BLOCK", true, null]);
      assert.deepEqual(await keyed(), [200, "BLOCK", true, "true"]);
      const m = await fiveMouths(s, [celoAccept(PAY), celoAccept(PAY_OLD)]);
      for (const [mouth, b] of Object.entries(m)) {
        assert.deepEqual([b.recommendation, b.reason_codes.includes("operator_blacklist")], ["BLOCK", true], mouth);
      }
    } finally {
      restoreFetch();
      await db().execute(sql`DELETE FROM customer_lists WHERE wallet = ${PAY_OLD}`);
    }
  });

  test("T22: a question that pins the other listing and names Celo checks every Celo recipient", async () => {
    const pinnedCheck = async (s: { url: string; id: string }, d = deps()) => {
      fresh();
      const res = await handleCheck(
        new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(s.url)}&network=celo&endpoint=${s.id}`, { headers: ip() }),
        d,
        { completeUrl: true, allowEndpointPin: true },
      );
      const rest = (await res.json()) as Body;
      fresh();
      const mcp = (await checkSeller(d, { url: s.url, method: "GET", network: CELO, observatoryId: s.id })) as unknown as Body;
      return { rest, mcp };
    };
    const blocked = await pinnedCheck(await t6Scene("t22-block"));
    for (const [mouth, b] of Object.entries(blocked)) assert.deepEqual([b.recommendation, b.reason_codes], ["BLOCK", BLOCKED_CODES], mouth);
    const allowed = await pinnedCheck(await scene("t22-allow", [{ network: CELO, daysAgo: 1 }]));
    for (const [mouth, b] of Object.entries(allowed)) assert.deepEqual([b.recommendation, b.verified_terms!.network], ["ALLOW", CELO], mouth);
    const moved = await pinnedCheck(await scene("t22-moved", [{ network: CELO, daysAgo: 1, payTo: PAY_OLD }]));
    for (const [mouth, b] of Object.entries(moved)) assert.deepEqual([b.recommendation, b.reason_codes, b.verified_terms], ["WARN", CAPPED_CODES, null], mouth);
  });

  test("T23: presign, batch and MCP flip at the effective time, and a chain with no listing stays unmatched", async () => {
    const s = await scene("t23", [{ network: CELO, daysAgo: 1 }]);
    const mouths = async () => {
      fresh();
      const batch = (await checkBatchAnswerFieldsFromSeller(deps(), s.url, "GET", CELO)) as unknown as Body;
      fresh();
      const presign = await presignBody(s.url, [celoAccept(PAY)], CELO);
      fresh();
      const mcp = (await checkSeller(deps(), { url: s.url, method: "GET", network: CELO })) as unknown as Body;
      return [batch, presign, mcp].map((b) => [b.recommendation, b.network_unmatched === true]);
    };
    mock.timers.setTime(EFFECTIVE - 1);
    const before = await mouths();
    mock.timers.setTime(EFFECTIVE);
    const after = await mouths();
    mock.timers.setTime(NOW_MS);
    fresh();
    const arbitrum = await checkRes(s.url, "eip155:42161");
    assert.deepEqual([before.map((b) => b[1]), after], [[true, true, true], [["ALLOW", false], ["ALLOW", false], ["ALLOW", false]]]);
    assert.deepEqual([arbitrum.recommendation, arbitrum.network_unmatched], [null, true]);
  });
}
