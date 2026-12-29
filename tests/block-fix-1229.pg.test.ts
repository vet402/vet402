// BLOCK の理由と直し方が、売り手の 1 回の取得（/sellers/<host> の文字・記録の .md・diagnose）に出る事を、本物の判定と DB で確かめる。
// 根拠の購入だけから鍵を読み、伏せている購入は読まない。DB が無ければ飛ばす（TEST_DATABASE_URL）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const PAY = "0x" + "c".repeat(40);
const HOST = "blockfix.parity.test";
const output = (required: string[]) => ({ properties: { output: { type: "object", properties: { example: { type: "object", required, properties: Object.fromEntries(required.map((k) => [k, { type: "string" }])) } } } } });

if (!TEST_DB) {
  test("block fix (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";

  test("BLOCK の売り手は、1 回の取得で理由・鍵・直し方・外れる条件が分かる", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { x402Endpoints, x402L1Purchases } = await import("@/lib/db/schema");
    const { eq, sql } = await import("drizzle-orm");
    const { seedWorld } = await import("./parity-worlds");
    const { catalogDeclarationHash } = await import("@/lib/observatory/l2-check");
    const { blockFixDeadline, readL2Keys, readListingVerdicts } = await import("@/lib/observatory/block-fix-read");
    const { resolveSellerPage } = await import("@/lib/sellers/board");
    const { readPurchasedHosts, readSellerBoard, readSellerDetail, readSellerOtherChains } = await import("@/lib/sellers/reader");
    const { sellerHostText } = await import("@/lib/sellers/host-text");
    const { readRecordPageCheck } = await import("@/lib/verdict/record-page-check");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    const { decisionCache } = await import("@/lib/decision/cache");
    const { handleDiagnose } = await import("@/lib/api/diagnose-handler");
    const { GET: recordMd } = await import("@/app/md/observatory/e/[id]/route");
    const db = getDb()!;
    __setCheckSellerCacheForTests(((fn: unknown) => fn) as never);
    try {
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, x402_delisting_events, correction_log, x402_resource_aliases`);
      const listing = (key: string) => ({ key, url: `https://${HOST}/v1/${key}`, method: "GET" as const, source: "cdp_bazaar", network: "eip155:8453", payTo: PAY, status: "active", firstSeenDaysAgo: 60, lastSeenDaysAgo: 1, probes: [{ daysAgo: 0.2, verdict: "pass", http: 402 }], purchases: [{ daysAgo: 3, kind: "delivered" }] });
      const ids = await seedWorld({ id: "W91", title: "BLOCK の直し方", listings: [{ ...listing("object"), purchases: [{ daysAgo: 9, kind: "delivered" }, { daysAgo: 3, kind: "delivered" }] }, listing("list"), listing("fine"), { ...listing("probe"), probes: [0.2, 1.2].map((daysAgo) => ({ daysAgo, verdict: "fail", http: 404, failReason: "no_402" })) }], queries: [] } as never, new Date());
      const mismatch = async (id: string, required: string[], missing: string[], bodyHead: string) => {
        // 購入の時に比べる宣言は DB から読んだ物（jsonb は鍵の順を変える）なので、ハッシュも読み直した物で作る。
        const [{ declaredSchema }] = await db.update(x402Endpoints).set({ declaredSchema: output(required) }).where(eq(x402Endpoints.id, id)).returning();
        await db.update(x402L1Purchases).set({ l2Schema: "mismatch", rawResponseMeta: { contentType: "application/json", bodyHead, l2: { reason: "missing_keys", missing, responseHash: "0".repeat(64), declarationHash: catalogDeclarationHash(declaredSchema) } } }).where(eq(x402L1Purchases.endpointId, id));
      };
      await mismatch(ids.object!, ["token", "note"], ["note"], '{"token":"a"}');
      // 同じ掲載の古い購入には別の鍵が欠けている。根拠の購入（新しい方）の鍵だけを言う。
      const [older, newer] = (await db.select().from(x402L1Purchases).where(eq(x402L1Purchases.endpointId, ids.object!))).sort((a, b) => +a.attemptedAt! - +b.attemptedAt!);
      const olderMeta = older!.rawResponseMeta as { l2: object };
      await db.update(x402L1Purchases).set({ rawResponseMeta: { ...olderMeta, l2: { ...olderMeta.l2, missing: ["token"] } } }).where(eq(x402L1Purchases.id, older!.id));
      await db.update(x402L1Purchases).set({ rawResponseMeta: newer!.rawResponseMeta }).where(eq(x402L1Purchases.id, newer!.id));
      await mismatch(ids.list!, ["id", "price"], ["id", "price"], ' [{"id":"a","price":1}]');

      const md = async (id: string) => (await recordMd(new Request(`https://vet402.com/observatory/e/${id}.md`), { params: Promise.resolve({ id }) })).text();
      const objectMd = await md(ids.object!);
      assert.match(objectMd, /^BLOCK\./m);
      assert.match(objectMd, /- Declared: \["token", "note"\]\n- Arrived at the top level: \["token"\]\n- Missing: \["note"\]\n- Fix: Return each missing key/);
      assert.match(await md(ids.list!), /It was a JSON list.*\n- Declared: \["id", "price"\]\n- Arrived at the top level: none/);
      assert.doesNotMatch(await md(ids.fine!), /why BLOCK/);

      // 無料の確認で落ちた掲載は、何が返ったかも理由に書く。
      assert.match(await md(ids.probe!), /^- Why: .* HTTP 404 instead of 402 to an unpaid GET\.$/m);

      const data = await resolveSellerPage(HOST, { board: () => readSellerBoard(db), detail: (h) => readSellerDetail(db, h), purchasedHosts: () => readPurchasedHosts(db), otherChains: (h) => readSellerOtherChains(db, h) });
      assert.ok(data.kind !== "none");
      const host = sellerHostText(HOST, data, await readListingVerdicts(data));
      assert.match(host, /BLOCK on 3 of the listings below/);
      assert.match(host, new RegExp(`${HOST}/v1/object: BLOCK\\n  - Why: .*\\n  - Declared: \\["token", "note"\\]`));
      assert.match(host, new RegExp(`${HOST}/v1/fine: (?:ALLOW|WARN)\\. Latest paid try: delivered`));

      const res = await handleDiagnose(new Request(`https://vet402.com/api/v1/diagnose?url=${encodeURIComponent(`https://${HOST}/v1/object`)}`), {
        fetchImpl: (async () => new Response("{}", { status: 200 })) as never,
        resolve: async () => [{ address: "93.184.216.34", family: 4 }],
        hostLimit: async () => ({ allowed: true }) as never,
      });
      assert.match((await res.json()).payment_record, /^BLOCK on the purchase record\./);

      // 判定を読んだ後に購入が伏せられたら、鍵は読まない。
      const url = `https://${HOST}/v1/object`;
      const check = await readRecordPageCheck(url, { observatoryId: ids.object!, method: "GET" });
      assert.deepEqual((await readL2Keys(check, blockFixDeadline()))?.missing, ["note"]);
      await db.update(x402L1Purchases).set({ blindUntil: new Date(Date.now() + 86_400_000) }).where(eq(x402L1Purchases.endpointId, ids.object!));
      assert.equal(await readL2Keys(check, blockFixDeadline()), null);
      // 期限の過ぎた購入は読む。
      await db.update(x402L1Purchases).set({ blindUntil: new Date(Date.now() - 1000) }).where(eq(x402L1Purchases.endpointId, ids.object!));
      assert.deepEqual((await readL2Keys(check, blockFixDeadline()))?.missing, ["note"]);
      assert.equal(await readL2Keys({ ...check!, recommendation: "WARN" }, blockFixDeadline()), null);
      // 根拠は l2_mismatch の物だけを読む。ほかの理由の根拠が先にあっても使わない。
      const l2Reason = check!.reasons!.find((x) => x.code === "l2_mismatch")!;
      const otherReason = { ...l2Reason, code: "l1_paid_not_delivered", evidence: [] };
      assert.deepEqual((await readL2Keys({ ...check!, reasons: [otherReason, l2Reason] }, blockFixDeadline()))?.missing, ["note"]);
      assert.equal(await readL2Keys({ ...check!, reasons: [{ ...l2Reason, code: "l1_paid_not_delivered" }] }, blockFixDeadline()), null);

      // 購入の表が詰まっていても、枠の時間で鍵なしの答えに倒れる。
      const postgres = (await import("postgres")).default;
      const locker = postgres(TEST_DB, { max: 1, onnotice: () => {} });
      let release = () => {};
      const locked = new Promise<void>((ready) => {
        void locker.begin(async (tx) => {
          await tx`LOCK TABLE x402_l1_purchases IN ACCESS EXCLUSIVE MODE`;
          ready();
          await new Promise<void>((done) => (release = done));
        });
      });
      await locked;
      try {
        const started = Date.now();
        const guard = setTimeout(() => release(), 3_000);
        const keys = await readL2Keys(check, started + 200);
        clearTimeout(guard);
        assert.equal(keys, null);
        assert.ok(Date.now() - started < 1_500);
      } finally {
        release();
        await locker.end();
      }
      assert.equal(await readL2Keys(check, Date.now() - 1), null);
    } finally {
      __setCheckSellerCacheForTests(null as never);
      decisionCache.clear?.();
    }
  });
}
