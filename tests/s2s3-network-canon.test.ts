// 高: 大小・別名・CAIP-2 は同じ正準形で既知判定・pick・キャッシュ鍵・冪等材料に入る。
// 中: 鍵つき GET /api/v1/decision?url= の判定なし 200 は月次単位を戻す。
// 観察: presign は network_unmatched を残し、無判定は課金・ALLOW にしない。
// 未解消の中: デプロイ前の保存は、主の出品の網が名乗った網と一致するときだけ再送する。
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { parseListingNetworkQuery } from "@/lib/answer/network-query";
import { pickPrimaryListing, type PrimaryPickRow } from "@/lib/answer/pick";
import { checkSellerCacheKey } from "@/lib/api/check-seller-cache";
import { __setCheckSellerCacheForTests } from "@/lib/api/check-seller-cache";
import { usageChainOf } from "@/lib/api/decision-usage";
import { idempotencyKeyHash } from "@/lib/api/idempotency";
import { isNoVerdictAnswer } from "@/lib/api/no-verdict-answer";
import { consumeRateLimit, refundRateLimit } from "@/lib/api/rate-limit";
import { handlePresign } from "@/lib/api/presign-handler";
import { __setDbForTests } from "@/lib/db/client";
import { setMcpDepsForTest } from "@/lib/mcp/deps";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import { canonicalNetworkId, publicChainCanonRows, toCaip2 } from "@/lib/observatory/chains";
import { SOLANA_MAINNET_CAIP2 } from "@/lib/observatory/sol402-payer";

const URL = "https://canon.s2s3.test/pay";
const RID = "c".repeat(64);
const BASE_ID = "a734e597-18a8-41e5-9eb9-d779e3505884";
const SOL_ID = "ef27b27d-7b67-481f-9ef7-ac9949e12406";
const DEV_KEY = "dev-s2s3-canon";
const IDEM = "retry-named-before-deploy";
const SOL = SOLANA_MAINNET_CAIP2;
const SOL_DEV = toCaip2("solana-devnet");

const CHAINS: { listing: string; spellings: string[] }[] = [
  { listing: "eip155:8453", spellings: ["base", "BASE", "eip155:8453", "EIP155:8453"] },
  { listing: "eip155:84532", spellings: ["base-sepolia", "BASE-SEPOLIA", "eip155:84532", "EIP155:84532"] },
  { listing: "eip155:137", spellings: ["polygon", "POLYGON", "eip155:137", "EIP155:137"] },
  { listing: "eip155:1", spellings: ["ethereum", "ETHEREUM", "eip155:1", "EIP155:1"] },
  { listing: "eip155:42161", spellings: ["arbitrum", "ARBITRUM", "eip155:42161", "EIP155:42161"] },
  { listing: "eip155:10", spellings: ["optimism", "OPTIMISM", "eip155:10", "EIP155:10"] },
  { listing: "eip155:43114", spellings: ["avalanche", "AVALANCHE", "eip155:43114", "EIP155:43114"] },
  { listing: "eip155:56", spellings: ["bnb", "BNB", "bsc", "BSC", "eip155:56", "EIP155:56"] },
  { listing: "eip155:42220", spellings: ["celo", "CELO", "eip155:42220", "EIP155:42220"] },
  { listing: "eip155:4217", spellings: ["tempo", "TEMPO", "eip155:4217", "EIP155:4217"] },
  { listing: "eip155:5042", spellings: ["arc", "ARC", "eip155:5042", "EIP155:5042"] },
  { listing: "eip155:5042002", spellings: ["arc-testnet", "ARC-TESTNET", "eip155:5042002", "EIP155:5042002"] },
  { listing: "eip155:4663", spellings: ["eip155:4663", "EIP155:4663"] },
  { listing: SOL, spellings: ["solana", "SOLANA", "solana-mainnet", "SOLANA-MAINNET", SOL, SOL.toUpperCase()] },
  { listing: SOL_DEV ?? "", spellings: ["solana-devnet", "SOLANA-DEVNET", SOL_DEV ?? "", (SOL_DEV ?? "").toUpperCase()] },
  { listing: "xrpl:0", spellings: ["xrpl", "XRPL", "xrpl:0", "XRPL:0", "xrpl:mainnet", "XRPL:MAINNET"] },
  { listing: "xrpl:1", spellings: ["xrpl:1", "XRPL:1"] },
  { listing: "xrpl:2", spellings: ["xrpl:2", "XRPL:2"] },
  { listing: "stellar:pubnet", spellings: ["stellar", "STELLAR", "stellar:pubnet", "STELLAR:PUBNET", "Stellar:pubnet"] },
  { listing: "hedera:mainnet", spellings: ["hedera", "HEDERA", "hedera:mainnet", "HEDERA:MAINNET"] },
];

function row(listing: string): PrimaryPickRow {
  return {
    observatory_id: listing,
    status: "active",
    first_seen_key: "2026-01-01T00:00:00.000000",
    network: listing,
  };
}

const listings = CHAINS.map((c) => row(c.listing));

test("公開の鎖は slug・公開ラベル・小文字 CAIP・大文字 CAIP が同じ正準 CAIP になる", () => {
  // 落ちる変更: PUBLIC_CHAIN_LABELS / PUBLIC_CHAIN_NETWORKS に鎖を足し、別名表へその slug と公開ラベルを足さない。
  const rows = publicChainCanonRows();
  assert.ok(rows.length >= 13);
  const networks = new Set<string>();
  for (const row of rows) {
    assert.equal(networks.has(row.network), false, row.label);
    networks.add(row.network);
    assert.match(row.network, /:/, row.label);
    const forms = new Set<string>([...row.spellings, row.label, row.network.toLowerCase(), row.network.toUpperCase()]);
    for (const raw of forms) {
      assert.equal(canonicalNetworkId(raw), row.network, `${row.label} ${JSON.stringify(raw)}`);
    }
  }
});

test("掲載のある鎖は slug・小文字 CAIP・大文字 CAIP・別名が同じ出品を選ぶ", () => {
  assert.ok(SOL_DEV);
  const table: { listing: string; raw: string; picked: string | null }[] = [];
  for (const chain of CHAINS) {
    for (const raw of chain.spellings) {
      const parsed = parseListingNetworkQuery(raw);
      assert.equal(parsed.ok, true, raw);
      if (!parsed.ok) continue;
      assert.equal(parsed.pickOpts.network, chain.listing, raw);
      const picked = pickPrimaryListing(listings, parsed.pickOpts);
      assert.equal(picked?.observatory_id, chain.listing, raw);
      const cache = checkSellerCacheKey(URL, "POST", parsed.pickOpts.network);
      assert.equal(cache?.split("\0")[2], chain.listing, raw);
      table.push({ listing: chain.listing, raw, picked: picked?.observatory_id ?? null });
    }
  }
  assert.equal(parseListingNetworkQuery("foo").ok, false);
  assert.equal(table.length, CHAINS.reduce((n, c) => n + c.spellings.length, 0));
  const stellar = table.filter((r) => r.listing === "stellar:pubnet").map((r) => r.picked);
  const xrpl = table.filter((r) => r.listing === "xrpl:0").map((r) => r.picked);
  assert.ok(stellar.every((id) => id === "stellar:pubnet"));
  assert.ok(xrpl.every((id) => id === "xrpl:0"));
});

test("冪等材料は同じ鎖の表記で同じになり、algorand の genesis の大小は変えない", async () => {
  const { decisionIdempotencyParts } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
  const hash = (raw: string) => {
    const parsed = parseListingNetworkQuery(raw);
    assert.equal(parsed.ok, true, raw);
    if (!parsed.ok) return "";
    return idempotencyKeyHash(
      decisionIdempotencyParts({
        apiKeyId: "key_1",
        resourceId: RID,
        role: "payer",
        payerId: null,
        callerPolicy: null,
        namedNetwork: parsed.pickOpts.network ?? null,
        idemKey: "k",
      }),
    );
  };
  assert.equal(hash("STELLAR:PUBNET"), hash("stellar"));
  assert.equal(hash("XRPL:0"), hash("xrpl:mainnet"));
  assert.equal(hash(SOL.toUpperCase()), hash("solana"));
  assert.notEqual(hash("solana"), hash("base"));
  const algorand = "algorand:wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=";
  assert.equal(usageChainOf(algorand), algorand);
});

function challenge(network: string) {
  return {
    x402Version: 2,
    resource: { url: URL },
    accepts: [
      {
        scheme: "exact",
        network,
        amount: "1000",
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: "0x36038e1d712c5e39f35952164ec58ec2b96caee7",
      },
    ],
  };
}

test("presign は network_unmatched を残し、無判定は課金・ALLOW にしない", async () => {
  const resolve = (async (_url: string, opts?: { network?: string }) => {
    if (opts?.network) return { resource: null, endpoints: [] };
    return {
      resource: {
        observatory_id: BASE_ID,
        resource_id: RID,
        canonical_url: URL,
        method: "POST",
        endpoint_id: BASE_ID,
        payee_id: null,
        catalog_status: "listed",
        first_seen: null,
        last_seen: null,
      },
      endpoints: [],
    };
  }) as unknown as CheckSellerDeps["resolve"];
  const deps = {
    now: () => new Date("2026-12-11T00:00:00.000Z"),
    resolve,
    resolveForRoute: (async (url: string, opts?: { network?: string }) => ({
      result: await (resolve as unknown as (u: string, o?: { network?: string }) => Promise<{ resource: unknown; endpoints: unknown[] }>)(url, opts),
      usageNetwork: undefined,
    })) as unknown as CheckSellerDeps["resolveForRoute"],
    decide: (async () => ({ recommendation: "ALLOW" })) as unknown as CheckSellerDeps["decide"],
    l1Purchases: async () => [],
    sameResourceListings: async () => [
      {
        ref: {
          endpoint_id: BASE_ID,
          resource_id: RID,
          observatory_id: BASE_ID,
          canonical_url: URL,
          method: "POST",
          payee_id: null,
          catalog_status: "listed" as const,
          first_seen: null,
          last_seen: null,
        },
        network: "eip155:8453",
      },
    ],
  } as CheckSellerDeps;
  __setCheckSellerCacheForTests(((cb: () => Promise<unknown>) => async () => cb()) as never);
  try {
    const res = await handlePresign(
      new Request(`https://vet402.com/api/v1/check/presign?network=solana`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(challenge(SOL)),
      }),
      deps,
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { recommendation?: unknown; network_unmatched?: unknown };
    assert.equal(body.recommendation, null);
    assert.equal(body.network_unmatched, true);
    assert.equal(isNoVerdictAnswer(body), true);
    assert.notEqual(body.recommendation, "ALLOW");
  } finally {
    __setCheckSellerCacheForTests(null);
  }
});

async function held(apiKeyId: string): Promise<number> {
  const r = await consumeRateLimit(apiKeyId, "free", 1);
  await refundRateLimit(apiKeyId, "free", 1);
  return r.usage - 1;
}

test("鍵つき GET /api/v1/decision?url= は判定なしの 200 で月次単位を戻す", async () => {
  process.env.DEV_API_KEY = DEV_KEY;
  process.env.APP_ENV = "development";
  const prevDb = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  __setDbForTests(null);
  __setCheckSellerCacheForTests(((cb: () => Promise<unknown>) => async () => cb()) as never);
  const resolve = (async (_url: string, opts?: { network?: string }) => {
    if (opts?.network && opts.network !== "eip155:8453") return { resource: null, endpoints: [] };
    return {
      resource: {
        observatory_id: BASE_ID,
        resource_id: RID,
        canonical_url: URL,
        method: "POST",
        endpoint_id: BASE_ID,
        payee_id: null,
        catalog_status: "listed",
        first_seen: null,
        last_seen: null,
      },
      endpoints: [],
    };
  }) as unknown as CheckSellerDeps["resolve"];
  const deps = {
    now: () => new Date("2026-12-11T00:00:00.000Z"),
    resolve,
    resolveForRoute: (async (url: string, opts?: { network?: string }) => ({
      result: await (resolve as unknown as (u: string, o?: { network?: string }) => Promise<{ resource: unknown; endpoints: unknown[] }>)(url, opts),
      usageNetwork: "eip155:8453",
    })) as unknown as CheckSellerDeps["resolveForRoute"],
    decide: (async () => ({
      recommendation: "BLOCK",
      reason_codes: [],
      reasons: [],
      facts: {
        l0: { status: "pass", observed_at: null, dialect: null, fail_reason: null },
        l1: { n_attempts: 0, n_delivered: 0, n_settled: 0, last_attempt_at: null },
        l2: { status: "undeclared" },
        payees: [],
      },
      scoredAt: "2026-12-11T00:00:00.000Z",
      freshness: { l0: null, l1: null, l2: null },
      spending_halted: false,
      evidence_age: null,
    })) as unknown as CheckSellerDeps["decide"],
    l1Purchases: async () => [],
    sameResourceListings: async () => [
      {
        ref: {
          endpoint_id: SOL_ID,
          resource_id: RID,
          observatory_id: SOL_ID,
          canonical_url: URL,
          method: "POST",
          payee_id: null,
          catalog_status: "listed" as const,
          first_seen: null,
          last_seen: null,
        },
        network: SOL,
      },
    ],
  } as CheckSellerDeps;
  setMcpDepsForTest(deps as never);
  const { GET } = await import("@/app/api/v1/decision/route");
  const call = (network: string | null) => {
    const q = network ? `&network=${encodeURIComponent(network)}` : "";
    return GET(
      new NextRequest(`https://vet402.com/api/v1/decision?url=${encodeURIComponent(URL)}&method=POST${q}`, {
        headers: { authorization: `Bearer ${DEV_KEY}`, "x-real-ip": "198.51.100.41" },
      }),
    );
  };
  try {
    const before = await held("dev");
    const unmatched = await call("solana");
    const unmatchedBody = (await unmatched.json()) as { recommendation?: unknown; network_unmatched?: unknown };
    assert.equal(unmatched.status, 200);
    assert.equal(unmatchedBody.network_unmatched, true);
    assert.equal(isNoVerdictAnswer(unmatchedBody), true);
    assert.equal(await held("dev"), before, "unmatched");
    const missing = await call("base-sepolia");
    assert.equal(missing.status, 200);
    assert.equal(isNoVerdictAnswer(await missing.json()), true);
    assert.equal(await held("dev"), before, "not_in_catalog or unmatched");
    const bad = await call("foo");
    assert.equal(bad.status, 400);
    assert.equal(await held("dev"), before, "invalid_network");
    const verdict = await call(null);
    assert.equal(verdict.status, 200);
    const verdictBody = (await verdict.json()) as { recommendation?: unknown };
    assert.equal(verdictBody.recommendation, "BLOCK");
    assert.equal(isNoVerdictAnswer(verdictBody), false);
    assert.equal(await held("dev"), before + 1, "verdict keeps a unit");
  } finally {
    setMcpDepsForTest(null);
    __setCheckSellerCacheForTests(null);
    __setDbForTests(null);
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
  }
});

test("デプロイ前の ALLOW（Base）は network=base だけ再送し、solana は再送しない", async () => {
  process.env.DEV_API_KEY = DEV_KEY;
  process.env.APP_ENV = "development";
  const prevDb = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  const { decisionIdempotencyParts, GET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
  const oldHash = idempotencyKeyHash(
    decisionIdempotencyParts({
      apiKeyId: "dev",
      resourceId: RID,
      role: "payer",
      payerId: null,
      callerPolicy: null,
      namedNetwork: null,
      idemKey: IDEM,
    }),
  );
  const saved = {
    recommendation: "ALLOW",
    saved: "before-deploy",
    reason_codes: [],
    subject: { observatory_id: BASE_ID, canonical_url: URL },
    facts: {},
  };
  const baseRow = {
    observatory_id: BASE_ID,
    endpoint_hash: "e".repeat(64),
    resource_id: RID,
    canonical_url: URL,
    method: "POST",
    payee_id: null,
    status: "active",
    first_seen: "2026-02-01T00:00:00.000Z",
    last_seen: "2026-02-01T00:00:00.000Z",
    network: "eip155:8453",
    first_seen_key: "2026-02-01T00:00:00.000000",
  };
  const solRow = {
    ...baseRow,
    observatory_id: SOL_ID,
    endpoint_hash: "f".repeat(64),
    network: SOL,
    first_seen_key: "2026-01-01T00:00:00.000000",
  };
  const idemStore = new Map<string, unknown>([[oldHash, saved]]);
  const stringsOf = (value: unknown, found: string[] = []): string[] => {
    if (typeof value === "string") found.push(value);
    else if (Array.isArray(value)) for (const v of value) stringsOf(v, found);
    else if (value && typeof value === "object") for (const v of Object.values(value as object)) stringsOf(v, found);
    return found;
  };
  __setDbForTests({
    execute: async (q: unknown) => {
      const strings = stringsOf(q);
      const text = strings.join("\n");
      if (text.includes("decision_idempotency")) {
        const hash = strings.find((s) => /^[0-9a-f]{64}$/.test(s));
        if (text.includes("INSERT INTO decision_idempotency") && hash && !idemStore.has(hash)) idemStore.set(hash, { recommendation: "SAVED" });
        if (hash && idemStore.has(hash)) return { rows: [{ body: idemStore.get(hash) }] };
        return { rows: [] };
      }
      if (text.includes("LIMIT 1")) {
        const id = strings.find((s) => s === BASE_ID || s === SOL_ID);
        const row = id === SOL_ID ? solRow : id === BASE_ID ? baseRow : null;
        return { rows: row ? [row] : [] };
      }
      if (text.includes("x402_endpoints")) return { rows: [solRow, baseRow] };
      return { rows: [] };
    },
  });
  const call = async (network: string) => {
    const before = await held("dev");
    const res = await GET(
      new NextRequest(`http://localhost/api/v1/resources/${RID}/decision?role=payer&network=${encodeURIComponent(network)}`, {
        headers: { authorization: `Bearer ${DEV_KEY}`, "x-real-ip": "198.51.100.42", "idempotency-key": IDEM },
      }),
      { params: Promise.resolve({ resourceId: RID }) },
    );
    const body = (await res.json().catch(() => null)) as { recommendation?: unknown; saved?: unknown } | null;
    return { before, after: await held("dev"), replay: res.headers.get("idempotent-replay"), body, status: res.status };
  };
  try {
    const base = await call("base");
    assert.equal(base.status, 200);
    assert.equal(base.replay, "true");
    assert.equal(base.body?.saved, "before-deploy");
    assert.equal(base.body?.recommendation, "ALLOW");
    assert.equal(base.after, base.before);
    const sol = await call("solana");
    assert.notEqual(sol.replay, "true");
    assert.notEqual(sol.body?.saved, "before-deploy");
  } finally {
    __setDbForTests(null);
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
  }
});
