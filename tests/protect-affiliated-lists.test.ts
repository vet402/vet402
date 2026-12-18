// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-affiliated-lists.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  buildAffiliatedListsState,
  isAffiliatedForProtect,
  parseAffiliatedListPayload,
} from "@/lib/protect/affiliated-lists";
import {
  aggregateProtectEvidence,
  type ProtectOutcomeRow,
} from "@/lib/protect/evidence";
import { payerKeyFromAddress } from "@/lib/protect/payer-hash";
import { VET402_ROBINHOOD_L1_PAYER } from "@/lib/kpi/own-payers";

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

test("parseAffiliatedListPayload accepts address arrays and l12/l8 objects", () => {
  const a = "0x1111111111111111111111111111111111111111";
  const b = "0x2222222222222222222222222222222222222222";
  assert.deepEqual(parseAffiliatedListPayload([a, b]), new Set([a.toLowerCase(), b.toLowerCase()]));
  const merged = parseAffiliatedListPayload({ l12: [a], l8: [b] });
  assert.deepEqual(merged, new Set([a.toLowerCase(), b.toLowerCase()]));
});

test("static own payer receiver is affiliated", async () => {
  setEnv("PROTECT_AFFILIATED_LIST_URL", undefined);
  setEnv("VET402_PAYER_HASH_SECRET", "y".repeat(32));
  const state = await buildAffiliatedListsState({ fetchImpl: async () => new Response("[]") });
  assert.equal(state.ok, true);
  if (!state.ok) return;
  const recv = VET402_ROBINHOOD_L1_PAYER;
  assert.equal(isAffiliatedForProtect(recv, null, state), true);
});

test("fetch failure when URL is set yields fail-closed state", async () => {
  setEnv("PROTECT_AFFILIATED_LIST_URL", "https://example.com/lists.json");
  const state = await buildAffiliatedListsState({
    fetchImpl: async () => {
      throw new Error("network");
    },
  });
  assert.equal(state.ok, false);
});

test("affiliated list fetch failure forces insufficient_independence in aggregation", async () => {
  setEnv("PROTECT_AFFILIATED_LIST_URL", "https://example.com/lists.json");
  const row: ProtectOutcomeRow = {
    paymentInfoHash: "0x" + "55".repeat(32),
    itemIndex: null,
    lane: "lite",
    amount: "1",
    verdict: "pass",
    reasonCodes: [],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt: new Date().toISOString(),
    affiliated: false,
    origin: "seller.example",
    receiver: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    chain: "eip155:8453",
  };
  const lists = await buildAffiliatedListsState({ fetchImpl: async () => new Response("", { status: 500 }) });
  assert.equal(lists.ok, false);
  const ev = aggregateProtectEvidence({
    rows: [row],
    payerByUnitKey: new Map(),
    observedAt: new Date(),
    affiliatedLists: lists,
  });
  assert.equal(ev.status, "insufficient_independence");
  assert.equal(ev.resolved_30d, null);
});

test("hashed payer_key from list address matches", async () => {
  setEnv("VET402_PAYER_HASH_SECRET", "z".repeat(32));
  const listed = "0x3333333333333333333333333333333333333333";
  setEnv("PROTECT_AFFILIATED_LIST_URL", "https://example.com/lists.json");
  const state = await buildAffiliatedListsState({
    fetchImpl: async () => Response.json([listed]),
  });
  assert.equal(state.ok, true);
  if (!state.ok) return;
  const payerKey = payerKeyFromAddress("eip155:8453", listed);
  assert.ok(payerKey);
  assert.equal(isAffiliatedForProtect("0x9999999999999999999999999999999999999999", payerKey!, state), true);
});