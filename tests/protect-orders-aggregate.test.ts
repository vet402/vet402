// npx tsx --test --test-force-exit tests/protect-orders-aggregate.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { verifiedEmptyAffiliatedListsState, type AffiliatedListsState } from "@/lib/protect/affiliated-lists";
import type { PayerResolution, ProtectOutcomeRow } from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";
import { aggregateProtectOrdersPublic } from "@/lib/protect-orders/aggregate";
import { PROTECT_ORDERS_ABOUT_LINE, protectOrdersSummaryLine } from "@/lib/protect-orders/copy";

const HOST = "shop.example";
const NOW = Date.parse("2027-01-01T12:00:00.000Z");
const DAY = 86_400_000;
const TX = `0x${"cc".repeat(32)}`;
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const base = verifiedEmptyAffiliatedListsState();

type Row = Partial<ProtectOutcomeRow>;
function row(n: number, over: Row = {}): ProtectOutcomeRow {
  return {
    idempotencyKey: `${n}-${over.itemIndex ?? "batch"}`, paymentInfoHash: hash(n), itemIndex: null, lane: "lite", amount: "1000000", verdict: "pass",
    reasonCodes: [], captureTxHash: null, voidTxHash: null, decidedAt: new Date(NOW - 5 * DAY).toISOString(), affiliated: false,
    origin: `${HOST}/api`, receiver: "0x2222222222222222222222222222222222222222", chain: "eip155:8453", ...over,
  };
}
/** The two rows a settled order really arrives as: the judge's item row, then the settlement row. */
const releasedOrder = (n: number, over: Row = {}) => [row(n, { itemIndex: 0, reasonCodes: ["pass_seller_sig"], ...over }), row(n, { captureTxHash: TX, ...over })];
const returnedOrder = (n: number, codes: string[], over: Row = {}) => [row(n, { itemIndex: 0, verdict: "fail", reasonCodes: codes, ...over }), row(n, { verdict: "fail", voidTxHash: TX, ...over })];

/** `payers`: order number → payer key, written on the settlement row only, as the payer job does. */
function agg(rows: ProtectOutcomeRow[], opts: { payers?: Record<number, string>; lists?: AffiliatedListsState } = {}) {
  const payerByUnitKey = new Map<string, PayerResolution>(
    Object.entries(opts.payers ?? {}).map(([n, payerKey]) => [normalizedUnitKey(hash(Number(n)), null), { payerKey, unresolved: false, amountAtomic: 1n }]),
  );
  return aggregateProtectOrdersPublic({ host: HOST, rows, payerByUnitKey, affiliatedLists: opts.lists ?? base, observedAt: new Date(NOW) });
}

test("the two rows of one order count once, and the reasons come from the judge's row", () => {
  const out = agg([...releasedOrder(1), ...returnedOrder(2, ["rule_violation:price"])], { payers: { 1: "a", 2: "b" } });
  assert.deepEqual(out, {
    window_days: 30, environment: "mainnet", released: 1, returned: 1, payers: 2, returned_reasons: { rule_violation: 1 },
    last_decided_at: new Date(NOW - 5 * DAY).toISOString(), payer_identity: "unverified", about: PROTECT_ORDERS_ABOUT_LINE,
  });
});

test("nothing to show is null", () => assert.equal(agg([]), null));

test("a decision with no transaction yet is not counted, in either direction", () => {
  assert.equal(agg([row(1, { itemIndex: 0 })]), null);
  assert.equal(agg([row(1, { itemIndex: 0, verdict: "fail" })]), null);
});

test("the transaction says where the money went, also when the judge's row says otherwise", () => {
  const counts = (rows: ProtectOutcomeRow[]) => [agg(rows)?.released, agg(rows)?.returned, agg([...rows].reverse())?.released, agg([...rows].reverse())?.returned];
  assert.deepEqual(counts([row(1, { itemIndex: 0, verdict: "fail" }), row(1, { captureTxHash: TX })]), [1, 0, 1, 0]);
  assert.deepEqual(counts([row(1, { itemIndex: 0, reasonCodes: ["pass_seller_sig"] }), row(1, { verdict: "fail", voidTxHash: TX })]), [0, 1, 0, 1]);
  assert.deepEqual(agg([row(1, { itemIndex: 0, reasonCodes: ["pass_seller_sig"] }), row(1, { verdict: "fail", voidTxHash: TX })])?.returned_reasons, {}, "a pass code is no reason for a return");
});

test("a deposit whose items went both ways is split by the judge's rows", () => {
  const out = agg([row(1, { itemIndex: 0 }), row(1, { itemIndex: 1, verdict: "fail", reasonCodes: ["undecryptable_body"] }), row(1, { captureTxHash: TX }), row(1, { verdict: "fail", voidTxHash: TX })]);
  assert.deepEqual([out?.released, out?.returned, out?.returned_reasons], [1, 1, { undecryptable_body: 1 }]);
});

test("both transactions and no judge row: one released and one returned, in either order of time", () => {
  const at = (days: number) => ({ decidedAt: new Date(NOW - days * DAY).toISOString() });
  for (const [c, v] of [[1, 2], [2, 1]] as const) {
    const out = agg([row(1, { captureTxHash: TX, ...at(c) }), row(1, { voidTxHash: TX, verdict: "fail", ...at(v) })]);
    assert.deepEqual([out?.released, out?.returned, out?.returned_reasons], [1, 1, {}]);
  }
  const one = agg([row(1, { captureTxHash: TX, voidTxHash: TX })]);
  assert.deepEqual([one?.released, one?.returned], [1, 1]);
});

test("a row dated in the future hides nothing and changes nothing", () => {
  const at = (days: number) => ({ decidedAt: new Date(NOW - days * DAY).toISOString() });
  assert.equal(agg([row(1, { captureTxHash: TX, ...at(1) }), row(1, { captureTxHash: TX, ...at(-1) })])?.released, 1);
  assert.equal(agg([row(1, { captureTxHash: TX, ...at(-1) })]), null);
  const out = agg([row(1, { itemIndex: 0, verdict: "fail", reasonCodes: ["undecryptable_body"], ...at(5) }), row(1, { itemIndex: 0, ...at(-1) }), row(1, { captureTxHash: TX, ...at(1) }), row(1, { verdict: "fail", voidTxHash: TX, ...at(1) })]);
  assert.deepEqual([out?.released, out?.returned, out?.returned_reasons], [0, 1, { undecryptable_body: 1 }]);
});

test("the newest judge row of an item is the one that counts", () => {
  const at = (days: number) => ({ decidedAt: new Date(NOW - days * DAY).toISOString() });
  const rows = [row(1, { itemIndex: 0, verdict: "fail", reasonCodes: ["undecryptable_body"], ...at(3) }), row(1, { itemIndex: 0, verdict: "fail", reasonCodes: ["seller_equivocation"], ...at(2) }), row(1, { verdict: "fail", voidTxHash: TX, ...at(1) })];
  for (const r of [rows, [...rows].reverse()]) assert.deepEqual(agg(r)?.returned_reasons, { seller_equivocation: 1 });
});

test("an order that has only its settlement row counts", () => {
  assert.equal(agg([row(1, { captureTxHash: TX })])?.released, 1);
  assert.deepEqual(agg([row(1, { verdict: "fail", voidTxHash: TX, reasonCodes: ["undecryptable_body"] })])?.returned_reasons, { undecryptable_body: 1 });
});

test("test lanes and test networks are left out", () => {
  assert.equal(agg(releasedOrder(1, { lane: "anvil" })), null);
  assert.equal(agg(releasedOrder(1, { chain: "eip155:84532" })), null);
});

test("an own order is left out when any one of its rows says so", () => {
  const [judge, settled] = releasedOrder(1) as [ProtectOutcomeRow, ProtectOutcomeRow];
  assert.equal(agg([{ ...judge, affiliated: true }, settled]), null);
  assert.equal(agg([judge, { ...settled, affiliated: true }]), null);
  assert.equal(agg([{ ...judge, affiliated: true, lane: "anvil" }, settled]), null, "the mark is on a test-lane row");
  assert.equal(agg([{ ...judge, affiliated: true, chain: "eip155:84532" }, settled]), null, "the mark is on a test-network row");
  const lists = { ok: true as const, receivers: new Set(["0x1111111111111111111111111111111111111111"]), payerKeys: new Set(["own"]), paymentInfoHashes: new Set([hash(9)]) };
  assert.equal(agg([judge, settled], { payers: { 1: "own" }, lists }), null, "own payer, named on the settlement row only");
  assert.equal(agg(releasedOrder(1, { receiver: "0x1111111111111111111111111111111111111111" }), { lists }), null, "own receiver");
  assert.equal(agg(releasedOrder(9), { lists }), null, "listed order");
  assert.equal(agg(releasedOrder(2), { lists })?.released, 1, "an outside order still counts");
});

test("nothing is shown when the own-address list cannot be read", () => {
  assert.equal(agg(releasedOrder(1), { lists: { ok: false } }), null);
});

test("the 30 days run back from the settlement, and a time in the future is left out", () => {
  const at = (ms: number) => ({ decidedAt: new Date(ms).toISOString() });
  assert.equal(agg(releasedOrder(1, at(NOW - 30 * DAY)))?.released, 1);
  assert.equal(agg(releasedOrder(1, at(NOW - 30 * DAY - 1))), null);
  assert.equal(agg(releasedOrder(1, at(NOW + 1))), null);
  const [judge, settled] = returnedOrder(1, ["seller_equivocation"]) as [ProtectOutcomeRow, ProtectOutcomeRow];
  assert.deepEqual(agg([{ ...judge, ...at(NOW - 31 * DAY) }, { ...settled, ...at(NOW - 29 * DAY) }])?.returned_reasons, { seller_equivocation: 1 }, "the judge's row stays with its order");
  assert.equal(agg([{ ...judge, ...at(NOW - DAY) }, { ...settled, ...at(NOW - 31 * DAY) }]), null, "a new judge row does not make an old settlement new");
  const late = agg([{ ...judge, ...at(NOW + DAY) }, { ...settled, ...at(NOW - 2 * DAY) }]);
  assert.deepEqual([late?.returned, late?.last_decided_at], [1, new Date(NOW - 2 * DAY).toISOString()]);
});

test("each item of a deposit is an order, and the deposit has one payer", () => {
  const rows = [row(1, { itemIndex: 0 }), row(1, { itemIndex: 1 }), row(1, { itemIndex: 1 }), row(1, { captureTxHash: TX })];
  const out = agg(rows, { payers: { 1: "a" } });
  assert.equal(out?.released, 2);
  assert.equal(out?.payers, 1);
  assert.equal(agg([...releasedOrder(1), ...releasedOrder(2)], { payers: { 1: "a", 2: "a" } })?.payers, 1);
});

test("payers is null as soon as one counted order has no known payer", () => {
  const out = agg([...releasedOrder(1), ...releasedOrder(2)], { payers: { 1: "a" } });
  assert.equal(out?.released, 2);
  assert.equal(out?.payers, null);
});

test("only the https host counts", () => {
  for (const origin of [HOST, `${HOST}/x`, `https://${HOST}`, `https://${HOST}/x`, `Https://${HOST}/x`, `https://${HOST}:443/x`]) assert.equal(agg(releasedOrder(1, { origin }))?.released, 1, origin);
  for (const origin of [`http://${HOST}/x`, `https://${HOST}:8443/x`, `${HOST}:8443/x`, `sub.${HOST}/x`, `${HOST}.evil.example/x`, `other.example/${HOST}`, ""]) assert.equal(agg(releasedOrder(1, { origin })), null, origin);
});

test("the reasons are a fixed set of keys: no text a seller wrote, and no key twice for one order", () => {
  const out = agg(returnedOrder(1, ["rule_violation:Any_text", "rule_violation:<b>x</b>", "mystery_code", "__proto__", "delivered_hash_mismatch"]));
  assert.deepEqual(out?.returned_reasons, { rule_violation: 1, other: 1, delivered_hash_mismatch: 1 });
  assert.doesNotMatch(JSON.stringify(out), /Any_text|mystery|<b>/);
});

test("the sentence: one and many, with and without payers, and no claim about who paid", () => {
  assert.equal(protectOrdersSummaryLine(1, 0, 1), "In the last 30 days, the Protect judge released 1 order to this seller and returned 0 orders to the payer. They came from 1 payer.");
  assert.equal(protectOrdersSummaryLine(12, 1, null), "In the last 30 days, the Protect judge released 12 orders to this seller and returned 1 order to the payer.");
  assert.match(PROTECT_ORDERS_ABOUT_LINE, /^vet402 has not checked who the payers are\./);
  assert.doesNotMatch(PROTECT_ORDERS_ABOUT_LINE + protectOrdersSummaryLine(2, 2, 2), /\b(we|us|our|external|verified|guarantee|insur)/i);
});
