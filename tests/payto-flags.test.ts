// ============================================================
// 2026-12-07: pay_to_flags (observe only). A payTo shown on a decision is looked up in the public OFAC SDN
// list (digital currency addresses). Pinned here:
//  1. The sdn.csv reader: quoted fields, several addresses in one row, EVM lowercased, duplicates once.
//  2. payToFlagsOf: EVM case-insensitive, CAIP-10 payees, each payTo once, no hit gives [].
//  3. buildDecision: role=payer carries the flags and BLOCK with pay_to_on_public_sanctions_list on a hit; role=payee always [].
//  4. GET /api/v1/check (check_x402_seller) copies the flags and passes its strict output schema.
//  5. The bundled snapshot is a real read of the list (source URL, date, a few hundred addresses).
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OFAC_SDN_SOURCE_URL,
  SDN_SNAPSHOT,
  parseCsv,
  payToFlagsForPayer,
  payToFlagsOf,
  sdnAddressesFromCsv,
  type SdnSnapshot,
} from "@/lib/payto-flags/ofac-sdn";
import { buildDecision, type DecisionResult, type DecisionSubject } from "@/lib/decision/decide";
import type { SellerFacts } from "@/lib/decision/types";
import { compareAccepts, presignRecommendation, withSanctionedOffer } from "@/lib/api/presign-handler";
import { checkSeller, type McpDeps } from "@/lib/mcp/tools";
import { checkSellerOutput } from "@/lib/mcp/schemas";
import { payOrRefuse } from "../packages/sdk/dist/pay-or-refuse.js";

const LISTED = "0x" + "ab".repeat(20);
const CLEAN = "0x" + "cd".repeat(20);
const SOL_LISTED = "So1ListedAddress1111111111111111111111111";

const CSV = [
  `36,"AEROCARIBBEAN AIRLINES",-0- ,"CUBA",-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,"Havana, Cuba."`,
  `9001,"EXAMPLE, ""TRADING"" LTD",-0- ,"CYBER2",-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,"Digital Currency Address - ETH ${LISTED.toUpperCase().replace("0X", "0x")}; alt. Digital Currency Address - USDC ${LISTED}; Digital Currency Address - SOL ${SOL_LISTED}; Digital Currency Address - ETH ${LISTED.toUpperCase().replace("0X", "0x")};"`,
  "",
].join("\r\n");

const SNAP: SdnSnapshot = {
  list: "ofac_sdn",
  source_url: OFAC_SDN_SOURCE_URL,
  fetched_at: "2026-12-07T00:00:00.000Z",
  addresses_sha256: "x",
  addresses: sdnAddressesFromCsv(CSV),
};

test("parseCsv: quoted commas and doubled quotes stay in one field", () => {
  const rows = parseCsv(CSV);
  assert.equal(rows.length, 2);
  assert.equal(rows[0][11], "Havana, Cuba.");
  assert.equal(rows[1][1], 'EXAMPLE, "TRADING" LTD');
});

test("sdnAddressesFromCsv: every digital currency address, EVM lowercase, the same address and currency once", () => {
  assert.deepEqual(
    SNAP.addresses.map((a) => [a.address, a.currency, a.entry_id]),
    [
      [LISTED, "ETH", "9001"],
      [LISTED, "USDC", "9001"],
      [SOL_LISTED, "SOL", "9001"],
    ].sort((x, y) => (x[0] === y[0] ? 0 : x[0] < y[0] ? -1 : 1)),
  );
  assert.equal(SNAP.addresses[0].entry_name, 'EXAMPLE, "TRADING" LTD');
});

test("payToFlagsOf: EVM case-insensitive, CAIP-10 payees, each payTo once, no hit is []", () => {
  const flags = payToFlagsOf([LISTED.toUpperCase().replace("0X", "0x"), `eip155:8453:${LISTED}`, CLEAN, null, ""], SNAP);
  // One payTo, two SDN rows (ETH and USDC), looked up once even though it is given twice.
  assert.deepEqual(
    flags.map((f) => [f.pay_to, f.currency]),
    [
      [LISTED, "ETH"],
      [LISTED, "USDC"],
    ],
  );
  for (const f of flags) {
    assert.equal(f.list, "ofac_sdn");
    assert.equal(f.source_url, OFAC_SDN_SOURCE_URL);
    assert.equal(f.fetched_at, SNAP.fetched_at);
    assert.equal(f.entry_id, "9001");
  }
  assert.deepEqual(payToFlagsOf([CLEAN], SNAP), []);
  // Base58 is case-sensitive: only the exact spelling matches.
  assert.equal(payToFlagsOf([`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:${SOL_LISTED}`], SNAP).length, 1);
  assert.equal(payToFlagsOf([SOL_LISTED.toLowerCase()], SNAP).length, 0);
});

const subject: DecisionSubject = {
  type: "resource",
  id: "r".repeat(64),
  endpoint_id: "e".repeat(64),
  observatory_id: "00000000-0000-0000-0000-000000000001",
  canonical_url: "https://api.example.org/x",
  method: "GET",
};
const factsFor = (payTo: string): SellerFacts => ({
  l0: { status: "pass", observed_at: "2026-12-06T00:00:00Z", dialect: "v2", fail_reason: null },
  l1: { n_delivered: 3, n_settled: 3, n_attempts: 3, n_inconclusive: 0, n_probe_error: 0, p50_ms: 1, p95_ms: 1, last_purchase_id: "eip155:8453:0x01", observed_at: "2026-12-06T10:00:00Z", last_attempt_at: "2026-12-06T10:00:00Z" },
  l2: { status: "undeclared", declaration_hash: null, response_hash: null, diff_hash: null, missing_keys: null, observed_at: null },
  availability_7d: 1,
  availability_30d: 1,
  offer_stability: "stable",
  payees: [`eip155:8453:${payTo}`],
  settlement_30d_real: 1,
  settlement_30d_raw: 1,
  settlement_30d_test: 0,
  settlement_30d_measurement: 0,
  unique_payers_30d_real: 1,
  wash_dominated: false,
});
const NOW = new Date("2026-12-07T00:00:00Z");

// A real address from the bundled snapshot, so buildDecision (which reads the bundled list) has a hit.
const REAL_LISTED = SDN_SNAPSHOT.addresses.find((a) => /^0x[0-9a-f]{40}$/.test(a.address))!.address;

function payer(payTo: string): DecisionResult {
  return buildDecision({
    role: "payer",
    subject,
    facts: factsFor(payTo),
    options: {},
    score: null,
    registry: { status: "off", tx_hash: null },
    verifiedTerms: {
      purchase_id: "eip155:8453:0x01",
      pay_to: payTo,
      asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      amount: "1000",
      decimals: 6,
      network: "eip155:8453",
      scheme: "exact",
      protocol: "x402",
      verified_at: "2026-12-06T10:00:00.000Z",
    },
    verifiedPayToByNetwork: [{ network: "eip155:8453", pay_to: payTo, purchase_id: "eip155:8453:0x01", verified_at: "2026-12-06T10:00:00.000Z" }],
    now: NOW,
  });
}

test("buildDecision: role=payer carries pay_to_flags and BLOCK on a hit, clean listings unchanged", () => {
  const hit = payer(REAL_LISTED);
  const clean = payer(CLEAN);
  assert.ok(hit.pay_to_flags.length >= 1, "a listed payTo gives at least one flag");
  assert.ok(hit.pay_to_flags.every((f) => f.pay_to === REAL_LISTED && f.list === "ofac_sdn"));
  assert.deepEqual(clean.pay_to_flags, []);
  assert.equal(hit.recommendation, "BLOCK");
  assert.ok(hit.reason_codes.includes("pay_to_on_public_sanctions_list"));
  assert.deepEqual(
    hit.reason_codes.filter((c) => c !== "pay_to_on_public_sanctions_list"),
    clean.reason_codes,
  );
  assert.equal((hit.facts as SellerFacts).l1.n_delivered, (clean.facts as SellerFacts).l1.n_delivered);
  assert.equal((hit.facts as SellerFacts).l1.n_attempts, (clean.facts as SellerFacts).l1.n_attempts);
  assert.ok(hit.pay_to_flags.length >= 1);
  assert.deepEqual(clean.pay_to_flags, []);
  assert.equal(clean.recommendation, "ALLOW");
  assert.ok(!clean.reason_codes.includes("pay_to_on_public_sanctions_list"));
  assert.equal(hit.degraded, clean.degraded);
  assert.deepEqual(
    payToFlagsForPayer({ verifiedTerms: null, facts: { payees: [`eip155:8453:${REAL_LISTED}`] } }).map((f) => f.pay_to),
    hit.pay_to_flags.map((f) => f.pay_to),
  );
});

test("buildDecision: role=payee always has pay_to_flags []", () => {
  const payee = buildDecision({
    role: "payee",
    subject,
    payer: `eip155:8453:${REAL_LISTED}`,
    facts: { settled_count_30d: 0, unique_payees_30d: 0, short_interval_payment_rate: 0, retry_burst_rate: 0, sybil: { multi_agent_owner: false, shared_funder: false, cluster_id: null, unavailable: [] }, erc8004: { agent_id: null, feedback_with_payment_proof_ratio: null }, first_seen: null, last_seen: null },
    operatorBlacklist: false,
    registry: { status: "off", tx_hash: null },
    now: NOW,
  });
  assert.deepEqual(payee.pay_to_flags, []);
});

function deps(decision: DecisionResult | null): McpDeps {
  return {
    now: () => NOW,
    resolve: (async () =>
      decision
        ? { resource: { observatory_id: subject.observatory_id, canonical_url: subject.canonical_url, method: "GET" }, endpoints: [] }
        : { resource: null, endpoints: [] }) as unknown as McpDeps["resolve"],
    decide: (async () => decision) as unknown as McpDeps["decide"],
    l1Purchases: async () => [],
    sellerPage: {} as McpDeps["sellerPage"],
    hostExtras: async () => ({}) as never,
  } as unknown as McpDeps;
}

test("check_x402_seller (GET /api/v1/check): copies pay_to_flags and passes the strict output schema", async () => {
  const decision = payer(REAL_LISTED);
  const out = await checkSeller(deps(decision), { url: subject.canonical_url });
  assert.deepEqual(out.pay_to_flags, decision.pay_to_flags);
  checkSellerOutput.parse(out);
  const notFound = await checkSeller(deps(null), { url: "https://unknown.example.org/x" });
  assert.deepEqual(notFound.pay_to_flags, []);
  checkSellerOutput.parse(notFound);
});

test("compareAccepts: uncatalogued URL still BLOCK when readable 402 payTo matches SDN", () => {
  const listed = compareAccepts(
    [{ scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "1000", payTo: REAL_LISTED }],
    null,
    new Map(),
    new Map(),
  );
  assert.equal(listed[0].recommendation, "BLOCK");
  assert.equal(listed[0].terms_match, false);
  assert.deepEqual(listed[0].reason_codes, ["resource_uncatalogued", "pay_to_on_public_sanctions_list"]);
  const clean = compareAccepts(
    [{ scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "1000", payTo: CLEAN }],
    null,
    new Map(),
    new Map(),
  );
  assert.equal(clean[0].recommendation, undefined);
  assert.deepEqual(clean[0].reason_codes, ["resource_uncatalogued"]);
  const unread = compareAccepts([{ scheme: "exact", network: "eip155:8453" }], null, new Map(), new Map());
  assert.equal(unread[0].recommendation, undefined);
  assert.deepEqual(unread[0].reason_codes, ["evidence_unavailable"]);
});

test("presignRecommendation elevates response recommendation when any accept is sanctioned", () => {
  assert.equal(presignRecommendation([{ reason_codes: ["pay_to_on_public_sanctions_list"] }], "ALLOW"), "BLOCK");
  assert.equal(presignRecommendation([{ reason_codes: [] }], "ALLOW"), "ALLOW");
});

test("payOrRefuse refuses when /decision is BLOCK for SDN-listed payTo (signer never called)", async () => {
  const answer = payer(REAL_LISTED);
  assert.equal(answer.recommendation, "BLOCK");
  assert.equal(answer.reason_codes.includes("pay_to_on_public_sanctions_list"), true);
  const payTo = answer.verified_terms!.pay_to;
  const resource = subject.canonical_url;
  const rid = "r".repeat(64);
  const signs = { n: 0 };
  const account = {
    address: "0xDB62BD202914609830fA656F87996b91be3Aa673",
    signTypedData: async () => {
      signs.n++;
      return "0x" + "ab".repeat(65);
    },
  };
  const accept = {
    scheme: "exact",
    network: "eip155:8453",
    amount: answer.verified_terms!.amount,
    asset: answer.verified_terms!.asset,
    payTo,
  };
  const b64 = (o: unknown) => btoa(JSON.stringify(o));
  const fetchFn = (async (url: unknown) => {
    const u = String(url);
    if (u.includes("/resolve")) {
      return { ok: true, status: 200, json: async () => ({ resource: { resource_id: rid } }), headers: new Map() };
    }
    if (u.includes("/decision")) {
      const now = Date.now();
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ...answer,
          subject: { type: "resource", id: rid },
          scoredAt: new Date(now).toISOString(),
          cacheExpiresAt: new Date(now + 300_000).toISOString(),
        }),
        headers: new Map(),
      };
    }
    if (u.startsWith(resource)) {
      return {
        ok: false,
        status: 402,
        json: async () => ({}),
        headers: new Map([["payment-required", b64({ x402Version: 2, accepts: [accept] })]]),
      };
    }
    throw new Error(`unexpected: ${u}`);
  }) as unknown as typeof fetch;
  const paid = await payOrRefuse({ payee: payTo, resource, resourceId: rid, amountUsd: 0.01, fetch: fetchFn, account: account as never });
  assert.equal(signs.n, 0);
  assert.notEqual(paid.status, "paid");
  assert.equal(paid.decision.reason_codes.includes("payee_recommendation_block"), true);
});

test("bundled snapshot: a real read of the OFAC SDN list", () => {
  assert.equal(SDN_SNAPSHOT.list, "ofac_sdn");
  assert.equal(SDN_SNAPSHOT.source_url, OFAC_SDN_SOURCE_URL);
  assert.ok(!Number.isNaN(Date.parse(SDN_SNAPSHOT.fetched_at)), "fetched_at is a date");
  assert.ok(SDN_SNAPSHOT.addresses.length >= 200, `addresses: ${SDN_SNAPSHOT.addresses.length}`);
  assert.match(SDN_SNAPSHOT.addresses_sha256, /^[0-9a-f]{64}$/);
  for (const a of SDN_SNAPSHOT.addresses) {
    if (a.address.startsWith("0x")) assert.match(a.address, /^0x[0-9a-f]{40}$/, "EVM addresses are lowercase");
  }
});

test("compareAccepts: 2件のうち2件目の payTo だけが SDN なら、応答の recommendation は BLOCK", () => {
  const rows = compareAccepts(
    [
      { scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "1000", payTo: CLEAN },
      { scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "1000", payTo: REAL_LISTED },
    ],
    null,
    new Map(),
    new Map(),
  );
  assert.equal(rows[0].recommendation, undefined);
  assert.deepEqual(rows[0].reason_codes, ["resource_uncatalogued"]);
  assert.equal(rows[1].recommendation, "BLOCK");
  assert.deepEqual(rows[1].reason_codes, ["resource_uncatalogued", "pay_to_on_public_sanctions_list"]);
  assert.equal(presignRecommendation(rows, "ALLOW"), "BLOCK");
  assert.equal(presignRecommendation([rows[0]], "ALLOW"), "ALLOW");
  // 文と次の一手も、残りの offer を勧めない。
  const pay = { summary: "accepts[0] matches. Pay it.", recommendation: "ALLOW" as const, reason_codes: ["l1_settled_30d"], next_action: "Pay accepts[0]." };
  const text = "Do not pay this 402. The recipient in accepts[1] matches an entry on a public sanctions list vet402 reads (OFAC SDN digital currency addresses).";
  const said = withSanctionedOffer(pay, rows, "ALLOW") as typeof pay & { reasons: { code: string }[] };
  assert.deepEqual([said.recommendation, said.summary, said.next_action], ["BLOCK", text, `${text} Tell your user.`]);
  assert.deepEqual(said.reason_codes, ["l1_settled_30d", "pay_to_on_public_sanctions_list"]);
  assert.deepEqual(said.reasons.map((r) => r.code), ["pay_to_on_public_sanctions_list"]);
  assert.equal(withSanctionedOffer(pay, [rows[0]], "ALLOW"), pay);
  const stopped = withSanctionedOffer({ ...pay, summary: "Do not pay.", recommendation: "BLOCK" as const }, rows, "BLOCK");
  assert.deepEqual([stopped.recommendation, stopped.summary], ["BLOCK", "Do not pay."]);
});
