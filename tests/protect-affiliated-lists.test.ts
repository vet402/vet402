// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-affiliated-lists.test.ts
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PROTECT_AFFILIATED_LIST_URL,
  buildAffiliatedListsState,
  isAffiliatedForProtect,
  parseAffiliatedListJson,
  parseAffiliatedSha256Sidecar,
  affiliatedListSha256Url,
  verifiedEmptyAffiliatedListsState,
  type AffiliatedListsState,
} from "@/lib/protect/affiliated-lists";
import {
  aggregateProtectEvidence,
  type ProtectOutcomeRow,
  type PayerResolution,
} from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";
import { payerKeyFromAddress } from "@/lib/protect/payer-hash";
import { VET402_ROBINHOOD_L1_PAYER } from "@/lib/kpi/own-payers";
import { fakeDns } from "./helpers/offline-net";

// 名前引きを固定する（外の DNS に頼らない）。
after(fakeDns(["example.com", "vet402.com"]));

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

const ADDR_A = "0x1111111111111111111111111111111111111111";
const ADDR_B = "0x2222222222222222222222222222222222222222";
const HASH_OK = "0x" + "33".repeat(32);

function sha256HexUtf8(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function validListBody(addresses: string[] = [], paymentInfoHashes: string[] = []): string {
  return JSON.stringify({ addresses, paymentInfoHashes });
}

function mockAffiliatedFetch(
  jsonText: string,
  options: { sha256Status?: number; sha256Body?: string; jsonStatus?: number } = {},
) {
  const hash = sha256HexUtf8(jsonText);
  const shaBody = options.sha256Body ?? `${hash} 2026-12-18\n`;
  const jsonStatus = options.jsonStatus ?? 200;
  const shaStatus = options.sha256Status ?? 200;
  return async (url: string) => {
    if (url.endsWith(".sha256") || url === affiliatedListSha256Url(DEFAULT_PROTECT_AFFILIATED_LIST_URL)) {
      return new Response(options.sha256Status === undefined ? shaBody : options.sha256Body ?? "", {
        status: shaStatus,
      });
    }
    return new Response(jsonText, {
      status: jsonStatus,
      headers: { "content-type": "application/json" },
    });
  };
}

test("parseAffiliatedSha256Sidecar accepts uppercase hash with spaces and UTC date", () => {
  const hex = "A".repeat(64);
  assert.equal(parseAffiliatedSha256Sidecar(`${hex} 2026-12-18\n`), hex.toLowerCase());
});

test("parseAffiliatedSha256Sidecar accepts tab-separated hash and date", () => {
  const hex = "b".repeat(64);
  assert.equal(parseAffiliatedSha256Sidecar(`${hex}\t2026-12-18`), hex);
});

test("parseAffiliatedSha256Sidecar accepts CRLF after line", () => {
  const hex = "c".repeat(64);
  assert.equal(parseAffiliatedSha256Sidecar(`${hex} 2026-12-18\r\n`), hex);
});

test("parseAffiliatedSha256Sidecar accepts hash-only line without date", () => {
  const hex = "d".repeat(64);
  assert.equal(parseAffiliatedSha256Sidecar(`${hex}\n`), hex);
});

test("parseAffiliatedSha256Sidecar rejects 65 hex digits without separator", () => {
  assert.equal(parseAffiliatedSha256Sidecar("e".repeat(65)), null);
});

test("parseAffiliatedSha256Sidecar rejects 0x-prefixed 64 hex (Protect sidecar is bare hex)", () => {
  const hex = "a".repeat(64);
  assert.equal(parseAffiliatedSha256Sidecar(`0x${hex}`), null);
  assert.equal(parseAffiliatedSha256Sidecar(`0x${hex} 2026-12-18`), null);
});

test("parseAffiliatedSha256Sidecar accepts UTF-8 BOM before bare hash line", () => {
  const hex = "f".repeat(64);
  assert.equal(parseAffiliatedSha256Sidecar(`\uFEFF${hex}\n`), hex);
  assert.equal(parseAffiliatedSha256Sidecar(`\uFEFF${hex} 2026-12-18`), hex);
});

test("parseAffiliatedListJson rejects extra keys", () => {
  assert.equal(
    parseAffiliatedListJson({ addresses: [], paymentInfoHashes: [], extra: 1 }),
    null,
  );
});

test("parseAffiliatedListJson rejects wrong hex lengths", () => {
  assert.equal(
    parseAffiliatedListJson({
      addresses: ["0x1234"],
      paymentInfoHashes: [],
    }),
    null,
  );
  assert.equal(
    parseAffiliatedListJson({
      addresses: [],
      paymentInfoHashes: ["0x" + "aa".repeat(16)],
    }),
    null,
  );
});

test("buildAffiliatedListsState rejects sha256 mismatch", async () => {
  setEnv("PROTECT_AFFILIATED_LIST_URL", "https://example.com/vet402-affiliated.json");
  const body = validListBody([ADDR_A], []);
  const state = await buildAffiliatedListsState({
    fetchImpl: mockAffiliatedFetch(body, { sha256Body: `${"b".repeat(64)} 2026-12-18\n` }),
  });
  assert.equal(state.ok, false);
});

test("buildAffiliatedListsState fails when sha256 sidecar is missing", async () => {
  setEnv("PROTECT_AFFILIATED_LIST_URL", "https://example.com/vet402-affiliated.json");
  const body = validListBody([], []);
  const state = await buildAffiliatedListsState({
    fetchImpl: mockAffiliatedFetch(body, { sha256Status: 404 }),
  });
  assert.equal(state.ok, false);
});

test("buildAffiliatedListsState accepts verified shape and wires L-8 hashes", async () => {
  setEnv("PROTECT_AFFILIATED_LIST_URL", "https://example.com/vet402-affiliated.json");
  const body = validListBody([ADDR_A], [HASH_OK]);
  const state = await buildAffiliatedListsState({
    fetchImpl: mockAffiliatedFetch(body),
  });
  assert.equal(state.ok, true);
  if (!state.ok) return;
  assert.equal(state.paymentInfoHashes.has(HASH_OK.toLowerCase()), true);
  assert.equal(isAffiliatedForProtect(ADDR_B, null, HASH_OK, state), true);
  assert.equal(
    isAffiliatedForProtect(ADDR_B, null, "0x" + "44".repeat(32), state),
    false,
  );
});

test("default list URL 404 yields fail-closed state", async () => {
  setEnv("PROTECT_AFFILIATED_LIST_URL", undefined);
  const state = await buildAffiliatedListsState({
    fetchImpl: async (url: string) => {
      if (url.endsWith(".sha256")) return new Response("", { status: 404 });
      return new Response("", { status: 404 });
    },
  });
  assert.equal(state.ok, false);
});

test("static own payer receiver is affiliated when list verifies", async () => {
  setEnv("PROTECT_AFFILIATED_LIST_URL", "https://example.com/vet402-affiliated.json");
  setEnv("VET402_PAYER_HASH_SECRET", "y".repeat(32));
  const body = validListBody([], []);
  const state = await buildAffiliatedListsState({
    fetchImpl: mockAffiliatedFetch(body),
  });
  assert.equal(state.ok, true);
  if (!state.ok) return;
  const recv = VET402_ROBINHOOD_L1_PAYER;
  assert.equal(isAffiliatedForProtect(recv, null, HASH_OK, state), true);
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

test("affiliated fetch uses per-fetch timeouts so slow json still allows sha sidecar", async () => {
  setEnv("PROTECT_AFFILIATED_LIST_URL", "https://example.com/vet402-affiliated.json");
  const body = validListBody([], []);
  const hash = sha256HexUtf8(body);
  let jsonCalls = 0;
  const fetchImpl = async (url: string) => {
    if (url.endsWith(".sha256")) {
      return new Response(`${hash} 2026-12-18\n`, { status: 200 });
    }
    jsonCalls += 1;
    await new Promise((r) => setTimeout(r, 1500));
    return new Response(body, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const state = await buildAffiliatedListsState({ fetchImpl });
  assert.equal(jsonCalls, 1);
  assert.equal(state.ok, true);
});

test("affiliated list fetch failure forces insufficient_independence in aggregation", async () => {
  setEnv("PROTECT_AFFILIATED_LIST_URL", "https://example.com/lists.json");
  const row: ProtectOutcomeRow = {
    idempotencyKey: "0x" + "55".repeat(32),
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
  assert.equal(ev.count_bucket, "1-2");
});

test("affiliated lists unavailable masks counts bucket bounds and last_decided_at", () => {
  const decidedAt = "2026-12-01T12:00:00.000Z";
  const row: ProtectOutcomeRow = {
    idempotencyKey: "0x" + "88".repeat(32),
    paymentInfoHash: "0x" + "88".repeat(32),
    itemIndex: null,
    lane: "lite",
    amount: "1",
    verdict: "pass",
    reasonCodes: [],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt,
    affiliated: false,
    origin: "seller.example",
    receiver: "0xcccccccccccccccccccccccccccccccccccccccc",
    chain: "eip155:8453",
  };
  const ev = aggregateProtectEvidence({
    rows: [row],
    payerByUnitKey: new Map(),
    observedAt: new Date("2026-12-18T00:00:00.000Z"),
    vet402WilsonLb: 0.42,
    affiliatedLists: { ok: false },
  });
  assert.equal(ev.status, "insufficient_independence");
  assert.equal(ev.count_bucket, "1-2");
  assert.equal(ev.resolved_30d, null);
  assert.equal(ev.distinct_payers_30d, null);
  assert.equal(ev.pass_30d, null);
  assert.equal(ev.fail_30d, null);
  assert.equal(ev.pass_rate_30d, null);
  assert.equal(ev.wilson_lower_bound, null);
  assert.equal(ev.fail_breakdown, null);
  assert.equal(ev.protect_adjusted_lower_bound, null);
  assert.equal(ev.last_decided_at, null);
});

test("omitted affiliatedLists at runtime masks like list fetch failure", () => {
  const row: ProtectOutcomeRow = {
    idempotencyKey: "0x" + "66".repeat(32),
    paymentInfoHash: "0x" + "66".repeat(32),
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
    receiver: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    chain: "eip155:8453",
  };
  const ev = aggregateProtectEvidence({
    rows: [row],
    payerByUnitKey: new Map(),
    observedAt: new Date(),
    affiliatedLists: undefined as unknown as AffiliatedListsState,
  });
  assert.equal(ev.status, "insufficient_independence");
  assert.equal(ev.count_bucket, "1-2");
  assert.equal(ev.resolved_30d, null);
});

test("verified empty affiliated list allows normal aggregation when payers qualify", () => {
  setEnv("VET402_PAYER_HASH_SECRET", "w".repeat(32));
  const lists = verifiedEmptyAffiliatedListsState();
  const rows: ProtectOutcomeRow[] = [];
  const payers = new Map<string, PayerResolution>();
  for (let j = 0; j < 10; j++) {
    const h = `0x${(j + 10).toString(16).padStart(2, "0")}${"cc".repeat(31)}`;
    rows.push({
      idempotencyKey: h,
      paymentInfoHash: h,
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
      receiver: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      chain: "eip155:8453",
    });
    payers.set(normalizedUnitKey(h, null), { payerKey: `pk${j}`, unresolved: false, amountAtomic: 1n });
  }
  const ev = aggregateProtectEvidence({
    rows,
    payerByUnitKey: payers,
    observedAt: new Date(),
    affiliatedLists: lists,
  });
  assert.equal(ev.status, "qualified");
  assert.equal(ev.count_bucket, "10+");
});

test("list ok false still excludes static operator receiver from eligible set", () => {
  setEnv("VET402_PAYER_HASH_SECRET", "x".repeat(32));
  const row: ProtectOutcomeRow = {
    idempotencyKey: "0x" + "77".repeat(32),
    paymentInfoHash: "0x" + "77".repeat(32),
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
    receiver: VET402_ROBINHOOD_L1_PAYER,
    chain: "eip155:8453",
  };
  const ev = aggregateProtectEvidence({
    rows: [row],
    payerByUnitKey: new Map([
      [normalizedUnitKey(row.paymentInfoHash, row.itemIndex), { payerKey: "only", unresolved: false, amountAtomic: 1n }],
    ]),
    observedAt: new Date(),
    affiliatedLists: { ok: false },
  });
  assert.equal(ev.status, "insufficient_independence");
  assert.equal(ev.count_bucket, "0");
});

test("hashed payer_key from list address matches", async () => {
  setEnv("VET402_PAYER_HASH_SECRET", "z".repeat(32));
  const listed = "0x3333333333333333333333333333333333333333";
  setEnv("PROTECT_AFFILIATED_LIST_URL", "https://example.com/lists.json");
  const body = validListBody([listed], []);
  const state = await buildAffiliatedListsState({
    fetchImpl: mockAffiliatedFetch(body),
  });
  assert.equal(state.ok, true);
  if (!state.ok) return;
  const payerKey = payerKeyFromAddress("eip155:8453", listed);
  assert.ok(payerKey);
  assert.equal(
    isAffiliatedForProtect("0x9999999999999999999999999999999999999999", payerKey!, HASH_OK, state),
    true,
  );
});

// 2026-12-26: 公開の一覧そのもの。隣の sha256 が中身と合わないと一覧は読めない扱いになり、自社の注文を外せない。
test("the published list matches its checksum and covers vet402's own Protect orders", async () => {
  setEnv("PROTECT_AFFILIATED_LIST_URL", "https://example.com/vet402-affiliated.json");
  const json = readFileSync("public/.well-known/vet402-affiliated.json", "utf8");
  const sha256Body = readFileSync("public/.well-known/vet402-affiliated.json.sha256", "utf8");
  const state = await buildAffiliatedListsState({ fetchImpl: mockAffiliatedFetch(json, { sha256Body }) });
  assert.equal(state.ok, true);
  if (!state.ok) return;
  const other = "0x9999999999999999999999999999999999999999";
  assert.equal(isAffiliatedForProtect("0x8c967b0251354723731c917938Ce975f2F399F96", null, HASH_OK, state), true);
  assert.equal(isAffiliatedForProtect("0x260dcd604F0710A8cf469F5D5FED3C5EBe4518a7", null, HASH_OK, state), true);
  for (const order of [
    "0x8ba8177980538a2e852cb6b5dce9b30031b700fd9d2d841560232bc0cef20557",
    "0xa4e42798d04cb97614e6e52a780c405f6648d9a6975d281f5f2f9bb6efc209e1",
    "0xd9eaefd92767bd41402249f6a4707501d2818aab44d1618d091f1cce082f5aee",
  ]) {
    assert.equal(isAffiliatedForProtect(other, null, order, state), true, order);
  }
  assert.equal(isAffiliatedForProtect(other, null, HASH_OK, state), false);
});
