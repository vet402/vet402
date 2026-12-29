// ============================================================
// 買う要求と同じ要求で 402 を読むより前の行の仕分け（2026-12-29・payment-shape-classification.ts resourceFromOtherRequestSql）。
//
// 守ること: 条件を全部満たす行だけ payment_envelope_shape（vet402 の側）。1 つでも欠けた行の分類は変えない。
//   /sellers の読み手と判定の読み手の両方で同じ。
//
// Run: TEST_DATABASE_URL=postgres://localhost/<db> npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-same-request-past-rows.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l1 same request, earlier rows (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("earlier rows: only the rows that meet every condition move to vet402's side", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { readAllBaseRows } = await import("@/lib/sellers/reader");
    const { classifySellerRow } = await import("@/lib/sellers/fix-modes");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { deliveryFeedWindowPurchaseInputs } = await import("@/lib/delivery/sellers-feed");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);

    type Row = { status?: string; http?: number; tx?: string | null; body?: string; meta?: Record<string, unknown> };
    const HEAD = '{"x402Version":2,"error":"resource_url_mismatch","resource":{}}';
    const SHAPE = { paymentShape: { paymentResourceUrlAligned: false } };
    const Q = { requestQuery: "declared", requestBody: "none" };
    const B = { requestQuery: "empty", requestBody: "declared" };
    const cases: [name: string, row: Row, marked: boolean][] = [
      ["query", { meta: { ...SHAPE, ...Q } }, true],
      ["body", { meta: { ...SHAPE, ...B } }, true],
      ["code-1", { body: '{"error": "payment_resource_mismatch"}', meta: { ...SHAPE, ...Q } }, true],
      ["code-2", { body: '{"code":"resource_mismatch"}', meta: { ...SHAPE, ...Q } }, true],
      ["sentence", { body: '{"error":"Payment verification failed: x402 payment payload resource does not match route resource"}', meta: { ...SHAPE, ...Q } }, true],
      ["request-unchanged", { meta: { ...SHAPE, requestQuery: "empty", requestBody: "none" } }, false],
      ["aligned", { meta: { paymentShape: { paymentResourceUrlAligned: true }, ...Q } }, false],
      ["aligned-text", { meta: { paymentShape: { paymentResourceUrlAligned: "false" }, ...Q } }, false],
      ["shape-unrecorded", { meta: { ...Q } }, false],
      ["read-on-paid-request", { meta: { ...SHAPE, ...Q, termsReadOnPaidRequest: true } }, false],
      ["other-reason", { body: '{"reason":"amount-below-price"}', meta: { ...SHAPE, ...Q } }, false],
      ["expected-got", { body: '{"error":"Resource mismatch: expected a, got https://b"}', meta: { ...SHAPE, ...Q } }, false],
      ["wider-code", { body: '{"error":"resource_or_extensions_mismatch"}', meta: { ...SHAPE, ...Q } }, false],
      ["word-elsewhere", { body: '{"error":"payment_required","description":"see resource_url_mismatch"}', meta: { ...SHAPE, ...Q } }, false],
      ["code-in-other-field", { body: '{"error":"payment_required","hint":"resource_url_mismatch"}', meta: { ...SHAPE, ...Q } }, false],
      ["no-receipt", { status: "delivered_no_receipt", meta: { ...SHAPE, ...Q } }, false],
      ["http-400", { http: 400, meta: { ...SHAPE, ...Q } }, false],
      ["has-tx", { tx: `0x${"7".repeat(64)}`, meta: { ...SHAPE, ...Q } }, false],
      ["settled", { status: "settled", tx: `0x${"8".repeat(64)}`, meta: { ...SHAPE, ...Q } }, false],
    ];
    const ids = new Map<string, string>();
    for (const [name, r] of cases) {
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({ resourceKey: `${name}.example/a`, resourceUrl: `https://${name}.example/a`, network: "eip155:8453", method: "GET", status: "active", priceAmount: "1000" })
        .returning();
      ids.set(ep.id, name);
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep.id,
        status: r.status ?? "settle_failed",
        httpStatusPaid: r.http ?? 402,
        txHash: r.tx ?? null,
        attemptedAt: new Date(Date.now() - 3 * 86_400_000),
        network: "eip155:8453",
        asset: BASE_USDC,
        payTo: `0x${"1".repeat(40)}`,
        payer: `0x${"9".repeat(40)}`,
        authNonce: `0x${ids.size.toString(16).padStart(64, "a")}`,
        amountUnits: "1000",
        spentUnits: "0",
        rawResponseMeta: { phase: "paid", bodyHead: r.body ?? HEAD, ...r.meta },
      });
    }

    const board = new Map((await readAllBaseRows(db)).map((r) => [ids.get(r.endpointId)!, classifySellerRow(r)]));
    for (const [id, name] of ids) {
      const marked = cases.find((c) => c[0] === name)![2];
      const c = board.get(name)!;
      assert.equal(c.mode?.key === "payment_envelope_shape", marked, `/sellers ${name}: ${c.mode?.key}`);
      const facts = (await loadSellerFacts(id))!;
      const notCounted = (facts as unknown as { l1NotCounted: { by: Record<string, number> } }).l1NotCounted;
      assert.equal(notCounted.by.vet402_side, marked ? 1 : 0, `decision ${name}: ${JSON.stringify(notCounted)}`);
    }
    // 判定の行の読み手だけ（/sellers の分類表なし）でも、同じ側になる。
    const { fetchL1WindowPurchaseRows, purchaseInputFromL1WindowRow } = await import("@/lib/decision/l1-window-purchases");
    const { rowViewOf } = await import("@/lib/decision/seller-facts");
    for (const [id, name] of ids) {
      const [row] = await fetchL1WindowPurchaseRows(db, id);
      const view = rowViewOf(purchaseInputFromL1WindowRow(row, null), { method: "GET", declaredSchema: null });
      assert.equal(view.modeKey === "payment_envelope_shape", cases.find((c) => c[0] === name)![2], `row reader ${name}: ${view.modeKey}`);
    }
    // 届いた率の一覧（別の SQL）も、判定と同じ印を読む。
    const feed = await deliveryFeedWindowPurchaseInputs(db);
    const feedMarked = [...feed].filter(([, ps]) => JSON.stringify(ps).includes('"resourceFromOtherRequest":true')).map(([id]) => ids.get(id));
    assert.deepEqual(feedMarked.sort(), cases.filter((c) => c[2]).map((c) => c[0]).sort());
    // 同じ答えでも、要求を変えていない行は従来どおり売り手の側の候補のまま。
    assert.match(board.get("request-unchanged")!.mode!.key, /^payment_refused/);
  });

  test("rows whose payment differed from their own 402: every condition is needed, and nothing becomes ALLOW", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { ENVELOPE_COPIES_CHALLENGE_SINCE, envelopeDiffersFromChallengeSql } = await import("@/lib/observatory/envelope-mismatch-sql");
    const { loadSellerFacts, rowViewOf } = await import("@/lib/decision/seller-facts");
    const { decide } = await import("@/lib/decision/decide");
    const { fetchL1WindowPurchaseRows, purchaseInputFromL1WindowRow } = await import("@/lib/decision/l1-window-purchases");
    const { deliveryFeedWindowPurchaseInputs } = await import("@/lib/delivery/sellers-feed");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);

    const SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
    const CUT = Date.parse(ENVELOPE_COPIES_CHALLENGE_SINCE);
    const ASKED = { url: "https://asked.example/a", description: "d" };
    const SENT = { url: "https://sent.example/a" };
    type Row = {
      status?: string; http?: number; tx?: string; at?: number; network?: string; body?: string; scheme?: string;
      asked?: unknown; sent?: unknown; challenge?: null; payload?: null; delivered?: boolean;
    };
    const cases: [name: string, row: Row, marked: boolean][] = [
      ["all", {}, true],
      ["last-moment", { at: CUT - 1000 }, true],
      ["cutoff", { at: CUT }, false],
      ["later", { at: CUT + 3_600_000 }, false],
      ["other-chain", { network: "eip155:8453" }, false],
      ["other-scheme", { scheme: "upto" }, false],
      ["same-url", { sent: { url: ASKED.url } }, false],
      ["fuller-envelope", { sent: { ...SENT, description: "d" } }, false],
      ["asked-nothing", { asked: null }, false],
      ["asked-not-text", { asked: { url: 1 } }, false],
      ["sent-not-text", { sent: { url: 1 } }, false],
      ["no-challenge", { challenge: null }, false],
      ["no-payload", { payload: null }, false],
      ["other-answer", { body: '{"error":{"message":"insufficient funds"}}' }, false],
      ["word-in-other-field", { body: '{"error":"no","hint":"Resource mismatch: a"}' }, false],
      ["http-400", { http: 400 }, false],
      ["no-receipt", { status: "delivered_no_receipt" }, false],
      ["has-tx", { tx: "5".repeat(64) }, false],
      ["settled", { status: "settled", http: 200, tx: "6".repeat(64) }, false],
      ["delivered-before", { delivered: true }, true],
    ];
    const ids = new Map<string, string>();
    for (const [name, r] of cases) {
      const network = r.network ?? SOLANA;
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({ resourceKey: `${name}.example/a`, resourceUrl: `https://${name}.example/a`, network, method: "GET", status: "active", priceAmount: "1000" })
        .returning();
      ids.set(ep.id, name);
      for (const h of [1, 2]) await db.insert(schema.x402L0Probes).values({ endpointId: ep.id, method: "GET", verdict: "pass", probedAt: new Date(Date.now() - h * 3_600_000) });
      const at = r.at ?? CUT - 20 * 3_600_000;
      const base = { endpointId: ep.id, network, asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", payTo: "P".repeat(44), payer: "Q".repeat(44), amountUnits: "1000" };
      // 売り手の失敗と数えるのは 2 つの日で同じ失敗を見た時なので、"later" と "all" は次の日か前の日にも同じ行を置く。
      const days = name === "later" ? [0, 26] : name === "all" ? [0, -26] : [0];
      for (const shift of days) await db.insert(schema.x402L1Purchases).values({
        ...base,
        status: r.status ?? "settle_failed",
        httpStatusPaid: r.http ?? 402,
        txHash: r.tx ?? null,
        attemptedAt: new Date(at + shift * 3_600_000),
        authNonce: `n${ids.size}/${shift}`,
        spentUnits: "0",
        rawResponseMeta: { phase: "paid", requestBody: "none", requestQuery: "empty", paidTimeoutMs: 20000, bodyHead: r.body ?? '{"error":{"code":"x","message": "Resource mismatch: a != b"}}' },
        challenge402: r.challenge === null ? null : { v: 1, source: "header", document: { resource: r.asked === undefined ? ASKED : r.asked } },
        paymentPayload: r.payload === null ? null : { v: 1, decoded: { accepted: { scheme: r.scheme ?? "exact" }, resource: r.sent ?? SENT } },
      });
      if (r.delivered) {
        await db.insert(schema.x402L1Purchases).values({
          ...base, status: "settled", httpStatusPaid: 200, payloadNonEmpty: true, txHash: "7".repeat(64), attemptedAt: new Date(at - 60 * 86_400_000), authNonce: "older", spentUnits: "1000", rawResponseMeta: { phase: "paid" },
        });
      }
    }
    const want = cases.filter((c) => c[2]).map((c) => c[0]).sort();
    const raw = await db.execute(sql.raw(`SELECT p.endpoint_id::text AS id FROM x402_l1_purchases p WHERE ${envelopeDiffersFromChallengeSql("p")}`));
    const got = ((Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as { id: string }[]).map((r) => ids.get(r.id)!);
    assert.deepEqual([...new Set(got)].sort(), want);
    assert.equal(got.length, want.length + 1);

    // 判定と届いた率は直近 30 日だけを読む。印の付く行が全部その外へ出た後は、読む行が無い。
    if (Date.now() > CUT + 28 * 86_400_000) {
      t.diagnostic("the marked rows are outside the 30-day window now");
      return;
    }
    for (const [id, name] of ids) {
      const marked = want.includes(name);
      const loaded = (await loadSellerFacts(id))!;
      const notCounted = (loaded as unknown as { l1NotCounted: { by: Record<string, number> } }).l1NotCounted;
      assert.equal(notCounted.by.vet402_side, name === "all" ? 2 : marked ? 1 : 0, `${name}: ${JSON.stringify(notCounted)}`);
      const d = (await decide({ role: "payer", observatoryId: id } as never))!;
      if (name !== "settled") assert.notEqual(d.recommendation, "ALLOW", `${name}: ${d.reason_codes}`);
      if (marked) {
        assert.equal(d.recommendation, "WARN", name);
        assert.ok(d.reason_codes.includes("l1_inconclusive"), `${name}: ${d.reason_codes}`);
        assert.ok(!d.reason_codes.includes("l1_never_delivered"), `${name}: ${d.reason_codes}`);
        assert.equal(loaded.facts.l1.n_delivered, 0);
        // 「L1 の記録が無くてもよい」と呼び手が明示した時は、記録の無い出品と同じ扱い（免除の印つき）。
        const waived = (await decide({ role: "payer", observatoryId: id, allowWithoutL1: true } as never))!;
        assert.ok(waived.reason_codes.includes("l1_waived_by_operator"), `${name}: ${waived.reason_codes}`);
      }
      const rows = await fetchL1WindowPurchaseRows(db, id);
      const views = rows.map((row) => rowViewOf(purchaseInputFromL1WindowRow(row, null), { method: "GET", declaredSchema: null }).modeKey);
      assert.equal(views.includes("payment_envelope_shape"), marked, `row reader ${name}: ${views}`);
    }
    const later = (await decide({ role: "payer", observatoryId: [...ids].find(([, n]) => n === "later")![0] } as never))!;
    assert.ok(later.reason_codes.includes("l1_never_delivered"), `the same answer after the cutoff still counts: ${later.reason_codes}`);
    const feed = await deliveryFeedWindowPurchaseInputs(db);
    const feedMarked = [...feed].filter(([, ps]) => JSON.stringify(ps).includes('"resourceFromOtherRequest":true')).map(([id]) => ids.get(id)!);
    assert.deepEqual(feedMarked.sort(), want);
  });
}
