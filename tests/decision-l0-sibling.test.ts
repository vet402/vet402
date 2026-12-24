// ============================================================
// L0 兄弟フォールバック（2026-12-24.2）。判定だけ includeSiblingPurchases のとき。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assembleSellerFacts,
  l0UnverifiedCauseOf,
  l1NotCountedOf,
  l1TimelineOf,
  type ProbeInput,
  type PurchaseInput,
  type SellerFactsInput,
} from "@/lib/decision/seller-facts";
import { decidePayer } from "@/lib/decision/rules";
import { rulesVersionAt, L0_SIBLING_PROBE_RULES_ROW } from "@/lib/decision/rules-version";
import { toIsoUtc } from "@/lib/util/iso-utc";

const RULES_AT = new Date(Date.parse(L0_SIBLING_PROBE_RULES_ROW.effectiveAtUtc) + 60_000);
const rulesAt = () => rulesVersionAt(RULES_AT);

const NOW = new Date("2026-12-24T16:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const pass = (h: number): ProbeInput => ({
  probedAt: hoursAgo(h),
  verdict: "pass",
  dialect: "v2",
  failReason: null,
  priceAmount: "declared",
  priceAsset: null,
  payTo: "declared",
});
const fail = (h: number, reason = "http_error"): ProbeInput => ({
  probedAt: hoursAgo(h),
  verdict: "fail",
  dialect: "v2",
  failReason: reason,
  priceAmount: "declared",
  priceAsset: null,
  payTo: "declared",
});
const DEL = { properties: { output: { properties: { example: { type: "object" } } } } };
const SIB = "ffffffff-ffff-4fff-bfff-ffffffffffff";

let seq = 0;
const l2Delivered = (h: number): PurchaseInput => ({
  attemptedAt: hoursAgo(h),
  status: "settled",
  latencyMs: 50,
  httpStatusPaid: 200,
  payloadNonEmpty: true,
  l2Schema: "match",
  txHash: `0x${(++seq).toString(16).padStart(64, "0")}`,
  network: "eip155:8453",
  l2Detail: null,
  requestMeta: {},
});

function decideInput(over: Partial<SellerFactsInput> = {}) {
  const purchases = over.purchases ?? [l2Delivered(2)];
  const input: SellerFactsInput = {
    probes: [],
    purchases,
    settlements30d: { raw: 1, real: 1, test: 0, uniquePayersReal: 1 },
    payees: [],
    declaredSchema: DEL,
    method: "GET",
    declaredInput: null,
    lastAttemptAt: purchases[0]?.attemptedAt ?? null,
    lastSignedAttemptAt: purchases[0]?.attemptedAt ?? null,
    lastDeliveredAt: purchases[0]?.attemptedAt ?? null,
    ownHasAnyL0Probe: false,
    ...over,
  };
  const l1Timeline = l1TimelineOf(input, NOW.getTime());
  const out: {
    l0FromSibling?: boolean;
    l0SiblingEndpointId?: string | null;
  } = {};
  const facts = assembleSellerFacts(input, { l1Timeline, out });
  const d = decidePayer(facts, {
    l1NotCounted: l1NotCountedOf(input, NOW.getTime()),
    l0UnverifiedCause: l0UnverifiedCauseOf(input.probes),
    l1Timeline,
    now: RULES_AT,
  });
  return { d, facts, out, input };
}

test("(a) 自分 L0 無し・兄弟 pass → ALLOW・l0_pass", () => {
  const sibProbes = [pass(2), pass(5)];
  const { d, facts, out } = decideInput({
    siblingL0: { probes: sibProbes, l0VerdictsBeforeWindow: [], l0HasProbeBeforeWindow: false, endpointId: SIB },
  });
  assert.equal(facts.l0.status, "pass");
  assert.equal(d.recommendation, "ALLOW");
  assert.ok(d.reason_codes.includes("l0_pass"));
  assert.equal(out.l0FromSibling, true);
  assert.equal(out.l0SiblingEndpointId, SIB);
});

test("(b) 兄弟 fail（最新）→ l0_unverified と同系の WARN", () => {
  const { d, facts } = decideInput({
    siblingL0: {
      probes: [fail(1), pass(10)],
      l0VerdictsBeforeWindow: [],
      l0HasProbeBeforeWindow: false,
      endpointId: SIB,
    },
  });
  assert.equal(facts.l0.status, "unverified");
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.some((c) => c.startsWith("l0_unverified")));
});

test("(c) 自分に L0 あり（単発 fail）・兄弟 pass → 兄弟は使わず WARN のまま", () => {
  const { d, facts, out } = decideInput({
    probes: [fail(200)],
    ownHasAnyL0Probe: true,
    siblingL0: { probes: [pass(1)], l0VerdictsBeforeWindow: [], l0HasProbeBeforeWindow: false, endpointId: SIB },
  });
  assert.equal(facts.l0.status, "unverified");
  assert.equal(d.recommendation, "WARN");
  assert.notEqual(out.l0FromSibling, true);
});

test("(d) pay_to 違いの兄弟は使わない", () => {
  const { facts, out } = decideInput({ siblingL0: null });
  assert.equal(facts.l0.status, "unverified");
  assert.notEqual(out.l0FromSibling, true);
});

test("(e) method 違い・network 違いは siblingL0 を渡さない前提で unverified", () => {
  const { facts } = decideInput({ method: "POST", siblingL0: null });
  assert.equal(facts.l0.status, "unverified");
});

test("(f) 兄弟 2 件で最新が fail なら fail 側（unverified）", () => {
  const { facts } = decideInput({
    siblingL0: { probes: [fail(1)], l0VerdictsBeforeWindow: [], l0HasProbeBeforeWindow: false, endpointId: SIB },
  });
  assert.equal(facts.l0.status, "unverified");
});

test("(g) 規則版は発効後", () => {
  const from = Date.parse(L0_SIBLING_PROBE_RULES_ROW.effectiveAtUtc);
  assert.equal(rulesVersionAt(new Date(from + 60_000)), L0_SIBLING_PROBE_RULES_ROW.version);
  assert.notEqual(rulesVersionAt(new Date(from - 60_000)), L0_SIBLING_PROBE_RULES_ROW.version);
});

test("(h) 兄弟 pass の observed_at は兄弟プローブ時刻", () => {
  const at = hoursAgo(3);
  const sibProbes: ProbeInput[] = [{ ...pass(3), probedAt: at }];
  const { facts } = decideInput({
    siblingL0: { probes: sibProbes, l0VerdictsBeforeWindow: [], l0HasProbeBeforeWindow: false, endpointId: SIB },
  });
  assert.equal(facts.l0.observed_at, toIsoUtc(at));
});