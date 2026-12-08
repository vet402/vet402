// ============================================================
// 規則 2026-12-09.1: お金が動いた 202 Accepted・支払い付きの要求に HTTP の答えが無い行は、売り手を責める
// l1_paid_not_delivered から外し、払う側には l1_paid_result_unseen（WARN・allow_without_l1 でも免除しない）で残す。
// 第三者点検（12/08）の再現 2 件（配達のある掲載が ALLOW に戻る・allow_without_l1 で ALLOW に戻る）を固定する。
// 材料は tests/decision-sellers-agreement.test.ts と同じ本番の写し（tests/fixtures/r7-decision-sellers.json）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  assembleSellerFacts,
  l0UnverifiedCauseOf,
  l1NotCountedOf,
  l1TimelineOf,
  type ProbeInput,
  type PurchaseInput,
  type SellerFactsInput,
} from "@/lib/decision/seller-facts";
import { decidePayer, l1BasisOf, type PayerOptions } from "@/lib/decision/rules";
import { buildRecordSides, recordRowKey } from "@/lib/sellers/board";
import { SIGNED_ROW_STATUSES, type SellerRowFacts } from "@/lib/sellers/fix-modes";


type FixtureRow = { facts: SellerRowFacts; l2Schema: string | null; latencyMs: number | null; l2Detail?: unknown; bodyHead?: string | null; contentType?: string | null };
type Fixture = {
  endpoint: { id: string; resource_key: string; url: string; method: string | null; status: string; network: string; declared: boolean; declared_schema: unknown; declared_input: unknown };
  probes: { probedAt: string; verdict: string; dialect: string | null; failReason: string | null }[];
  rows: FixtureRow[];
};
const FIX = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/r7-decision-sellers.json"), "utf8")) as { fetchedAt: string; fixtures: Fixture[] };
const NOW = Date.parse(FIX.fetchedAt);
const byUrl = (u: string) => {
  const f = FIX.fixtures.find((x) => x.endpoint.url === u);
  assert.ok(f, u);
  return f;
};

/** 本番（loadSellerFacts → decide.ts）と同じ材料で判定する。分類は記録頁と同じ buildRecordSides（readRecordSides）から。 */
function decisionOf(f: Fixture, rowsOverride?: FixtureRow[], now = NOW, allow = false) {
  const rows = rowsOverride ?? f.rows;
  const facts = rows.map((r) => r.facts);
  const sides = buildRecordSides(facts, now);
  const windowStart = now - 30 * 86_400_000;
  const purchases: PurchaseInput[] = rows
    .filter((r) => Date.parse(r.facts.attemptedAt) > windowStart)
    .sort((a, b) => b.facts.attemptedAt.localeCompare(a.facts.attemptedAt))
    .map((r) => {
      const shown = sides.rows.get(recordRowKey(r.facts.attemptedAt, r.facts.status, r.facts.txHash));
      return {
        attemptedAt: r.facts.attemptedAt,
        status: r.facts.status,
        latencyMs: r.latencyMs,
        httpStatusPaid: r.facts.httpStatusPaid,
        payloadNonEmpty: r.facts.payloadNonEmpty ?? null,
        l2Schema: r.l2Schema,
        l2Detail: (r.l2Detail as PurchaseInput["l2Detail"]) ?? null,
        bodyHead: r.bodyHead ?? null,
        contentType: r.contentType ?? null,
        txHash: r.facts.txHash,
        network: r.facts.network,
        requestMeta: r.facts.meta,
        amountUnits: r.facts.amountUnits ?? null,
        payer: r.facts.payer ?? null,
        settlementConfirmed: r.facts.settlementConfirmed ?? null,
        authNonce: r.facts.authNonce ?? null,
        sellerView: shown ? { bucket: shown.bucket, modeKey: shown.mode?.key ?? null, held: shown.held, money: shown.money, delivered: shown.bucket === "delivered" } : null,
      };
    });
  const probes: ProbeInput[] = f.probes.map((p) => ({ ...p, priceAmount: "declared", priceAsset: null, payTo: "declared" }));
  const signed = rows.filter((r) => SIGNED_ROW_STATUSES.has(r.facts.status)).map((r) => r.facts.attemptedAt).sort();
  const input: SellerFactsInput = {
    probes,
    purchases,
    settlements30d: { raw: 0, real: 0, test: 0, uniquePayersReal: 0 },
    payees: [],
    declaredSchema: f.endpoint.declared_schema ?? null,
    method: f.endpoint.method,
    declaredInput: f.endpoint.declared_input ?? null,
    lastAttemptAt: purchases[0]?.attemptedAt ?? null,
    lastSignedAttemptAt: signed.at(-1) ?? null,
    lastDeliveredAt: null,
  };
  const factsOut = assembleSellerFacts(input);
  const options: PayerOptions = {
    l1NotCounted: l1NotCountedOf(input, now),
    l0UnverifiedCause: l0UnverifiedCauseOf(probes),
    l1Timeline: l1TimelineOf(input, now),
    now: new Date(now),
    allowWithoutL1: allow,
  };
  return { d: decidePayer(factsOut, options), basis: l1BasisOf(factsOut, options), facts: factsOut, sides, purchases, input };
}

const m2m = byUrl("https://api.m2msentinel.com/v1/dex/metrics");
const deliveredRow = m2m.rows.find((r) => r.facts.httpStatusPaid === 200 && r.facts.payloadNonEmpty)!;

test("base: the delivered listing is ALLOW", () => {
  assert.equal(decisionOf(m2m).d.recommendation, "ALLOW");
});

test("配達のある掲載: 配達の後に 202・応答なしが 3 回 → WARN（l1_paid_result_unseen）・l1_paid_not_delivered は付けない", () => {
  const t0 = Date.parse(deliveredRow.facts.attemptedAt);
  for (const code of [null, 202] as const) {
    const extra: FixtureRow[] = [1, 2, 3].map((i) => ({
      ...deliveredRow,
      l2Schema: null,
      l2Detail: null,
      bodyHead: code === 202 ? '{"status":"processing"}' : null,
      facts: {
        ...deliveredRow.facts,
        attemptedAt: new Date(Math.min(t0 + i * 3_600_000, NOW - 60_000 * (100 + i))).toISOString(),
        status: "settled",
        httpStatusPaid: code,
        payloadNonEmpty: code === 202 ? true : null,
        txHash: "0x" + String(i).repeat(64),
        meta: { ...(deliveredRow.facts.meta ?? {}), paidTimeoutMs: 20000 },
      },
    }));
    const r = decisionOf(m2m, [...extra.reverse(), ...m2m.rows]);
    assert.equal(r.d.recommendation, "WARN", `${code}: ${r.d.reason_codes.join(",")}`);
    assert.ok(r.d.reason_codes.includes("l1_paid_result_unseen"), String(code));
    assert.ok(!r.d.reason_codes.includes("l1_paid_not_delivered"), String(code));
    assert.equal(r.basis.n_paid_undelivered_since_last_delivery, 0);
  }
});

test("配達 0・応答なしだけ: allow_without_l1 でも WARN（l1_paid_result_unseen は免除しない）", () => {
  const m = { ...m2m, endpoint: { ...m2m.endpoint, declared_schema: null, declared_input: null } };
  const rows: FixtureRow[] = [1, 2, 3].map((i) => ({
    ...deliveredRow,
    l2Schema: null,
    l2Detail: null,
    bodyHead: null,
    facts: {
      ...deliveredRow.facts,
      attemptedAt: new Date(NOW - i * 86_400_000).toISOString(),
      status: "settled",
      httpStatusPaid: null,
      payloadNonEmpty: null,
      txHash: "0x" + String(i).repeat(64),
      meta: { ...(deliveredRow.facts.meta ?? {}), paidTimeoutMs: 20000 },
    },
  }));
  for (const allow of [false, true]) {
    const r = decisionOf(m, rows, NOW, allow);
    assert.equal(r.d.recommendation, "WARN", `allow=${allow}: ${r.d.reason_codes.join(",")}`);
    assert.ok(r.d.reason_codes.includes("l1_paid_result_unseen"));
    assert.ok(!r.d.reason_codes.includes("l1_waived_by_operator"));
    assert.ok(!r.d.reason_codes.includes("l1_paid_not_delivered"));
  }
});
