// スイッチ（runtime_flags.l1_async_result_follow）が止まっているときの、公開の判定の数と文（2026-12-08）。
// tests/fixtures/async-follow-off-main-snapshot.json は、このファイルを origin/main 70176566 の上で打った出力:
//   git worktree add --detach <dir> 70176566 && cd <dir> && npx tsx <このファイル> > async-follow-off-main-snapshot.json
// tests/l1-async-result-follow.test.ts が、変更後のコードで同じ関数を打って一致を確かめる。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  assembleSellerFacts,
  l0UnverifiedCauseOf,
  l1NotCountedOf,
  l1SettledNotDeliveredCount,
  l1TimelineOf,
  type ProbeInput,
  type PurchaseInput,
  type SellerFactsInput,
} from "@/lib/decision/seller-facts";
import { decidePayer, l1BasisOf, type PayerOptions } from "@/lib/decision/rules";
import { buildRecordSides, recordRowKey } from "@/lib/sellers/board";
import { SIGNED_ROW_STATUSES, type SellerRowFacts } from "@/lib/sellers/fix-modes";
import { decisionRulesTextAt, openapiReasonCodesTextAt } from "@/lib/decision/rules-text";
import { REASON_TEXT } from "@/lib/decision/reason-text";
import { rulesVersionAt } from "@/lib/decision/rules-version";

type FixtureRow = { facts: SellerRowFacts; l2Schema: string | null; latencyMs: number | null; l2Detail?: unknown; bodyHead?: string | null; contentType?: string | null };
type Fixture = {
  endpoint: { url: string; method: string | null; declared_schema: unknown; declared_input: unknown };
  probes: { probedAt: string; verdict: string; dialect: string | null; failReason: string | null }[];
  rows: FixtureRow[];
};
const FIX = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/r7-decision-sellers.json"), "utf8")) as { fetchedAt: string; fixtures: Fixture[] };
const NOW = Date.parse(FIX.fetchedAt);

function decide(f: Fixture, allow: boolean) {
  const facts = f.rows.map((r) => r.facts);
  const sides = buildRecordSides(facts, NOW);
  const windowStart = NOW - 30 * 86_400_000;
  const purchases: PurchaseInput[] = f.rows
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
  const signed = f.rows.filter((r) => SIGNED_ROW_STATUSES.has(r.facts.status)).map((r) => r.facts.attemptedAt).sort();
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
  const out = assembleSellerFacts(input);
  const options: PayerOptions = {
    l1NotCounted: l1NotCountedOf(input, NOW),
    l0UnverifiedCause: l0UnverifiedCauseOf(probes),
    l1Timeline: l1TimelineOf(input, NOW),
    now: new Date(NOW),
    allowWithoutL1: allow,
  };
  const d = decidePayer(out, options);
  return {
    recommendation: d.recommendation,
    reason_codes: d.reason_codes,
    basis: l1BasisOf(out, options),
    l1: out.l1,
    l2: out.l2,
    settledNotDelivered: l1SettledNotDeliveredCount(input, NOW),
  };
}

// 文を読む時刻（2026-12-08.1・2026-12-08.2・2026-12-09.1 のどの発効よりも後）。main では 2026-12-08.1、今は 2026-12-09.1 の文になる。
const TEXT_AT = new Date("2026-12-09T23:59:59.000Z");
export function buildAsyncFollowOffSnapshot() {
  return {
    fetchedAt: FIX.fetchedAt,
    decisions: FIX.fixtures.map((f) => ({ url: f.endpoint.url, plain: decide(f, false), allowWithoutL1: decide(f, true) })),
    texts: {
      rulesVersion: rulesVersionAt(TEXT_AT),
      rules: decisionRulesTextAt(TEXT_AT),
      openapiReasonCodes: openapiReasonCodesTextAt(TEXT_AT),
      reasonText: REASON_TEXT,
    },
  };
}

// 直接打ったとき（`npx tsx tests/helpers/async-follow-off-snapshot.ts`）は JSON を書き出す。試験からの import では書かない。
if (process.argv[1]?.endsWith("async-follow-off-snapshot.ts")) process.stdout.write(JSON.stringify(buildAsyncFollowOffSnapshot(), null, 1) + "\n");
