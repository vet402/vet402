// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-p1b-blend.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  aggregateProtectEvidence,
  type ProtectOutcomeRow,
  type PayerResolution,
} from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";
import { verifiedEmptyAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import { applyProtectVerdictAdjust } from "@/lib/protect/verdict-adjust";
import { rankFindAlternatives } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";
import { protectRankingBlendEnabled } from "@/lib/protect/config";
import { isProtectAggregateChain } from "@/lib/protect/mainnet-chain";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function listing(url: string, delivered: number, paid: number): FindListing {
  return {
    observatoryId: "00000000-0000-0000-0000-000000000001",
    resourceKey: url,
    url,
    description: null,
    priceAsset: null, priceAmount: null,
    network: "eip155:8453",
    delivered30d: delivered,
    paidAttempts30d: paid,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-18T00:00:00.000Z",
  };
}

test("testnet and affiliated-only rows yield no_data on mainnet aggregation", () => {
  const lists = verifiedEmptyAffiliatedListsState();
  const base: ProtectOutcomeRow = {
    idempotencyKey: "0x" + "11".repeat(32),
    paymentInfoHash: "0x" + "aa".repeat(32),
    itemIndex: null,
    lane: "lite",
    amount: "1000000",
    verdict: "pass",
    reasonCodes: [],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt: new Date().toISOString(),
    affiliated: false,
    origin: "seller.example",
    receiver: "0x1111111111111111111111111111111111111111",
    chain: "eip155:8453",
  };
  const testnet: ProtectOutcomeRow = {
    ...base,
    paymentInfoHash: "0x" + "bb".repeat(32),
    chain: "eip155:84532",
  };
  const affiliated: ProtectOutcomeRow = {
    ...base,
    paymentInfoHash: "0x" + "cc".repeat(32),
    affiliated: true,
  };
  const ev = aggregateProtectEvidence({
    rows: [testnet, affiliated],
    payerByUnitKey: new Map(),
    observedAt: new Date(),
    vet402WilsonLb: 0.5,
    vet402Settled30d: 0,
    affiliatedLists: lists,
  });
  assert.equal(isProtectAggregateChain(testnet.chain), false);
  assert.equal(ev.status, "no_data");
  assert.equal(ev.count_bucket, "0");
  assert.equal(ev.resolved_30d, null);
});

test("flag off: protect verdict adjust leaves recommendation and reason_codes", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
  assert.equal(protectRankingBlendEnabled(), false);
  const evidence = aggregateProtectEvidence({
    rows: [],
    payerByUnitKey: new Map(),
    observedAt: new Date(),
    vet402WilsonLb: 0.9,
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
  });
  const base = { recommendation: "ALLOW" as const, reason_codes: ["l0_pass"] };
  const out = applyProtectVerdictAdjust({
    ...base,
    evidence,
    consecutiveFailBlock: true,
  });
  assert.deepEqual(out, { recommendation: "ALLOW", reason_codes: ["l0_pass"] });
});

test("flag off: find rank order matches legacy Wilson sort", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
  const pool = [
    listing("https://a.example/x", 9, 10),
    listing("https://b.example/x", 8, 10),
  ];
  const legacy = rankFindAlternatives(pool, null, 3, null, null);
  const withOff = rankFindAlternatives(pool, null, 3, null, { enabled: false, lowerBoundFor: () => 1 });
  assert.deepEqual(
    legacy.alternatives.map((s) => s.url),
    withOff.alternatives.map((s) => s.url),
  );
});

test("flag on: protect lower bound can reorder find results", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const pool = [
    listing("https://a.example/x", 9, 10),
    listing("https://b.example/x", 8, 10),
  ];
  const legacy = rankFindAlternatives(pool, null, 2, null, null);
  assert.equal(legacy.alternatives[0]?.url, "https://a.example/x");
  const blended = rankFindAlternatives(pool, null, 2, null, {
    enabled: true,
    lowerBoundFor: (s) => (s.url.includes("b.example") ? 0.99 : 0.1),
    protectSupportedFor: () => true,
  });
  assert.equal(blended.alternatives[0]?.url, "https://b.example/x");
});