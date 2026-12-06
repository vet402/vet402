// 2026-12-06: 売り手からの申し立ての「判定の後」の数を、試験用 DB の行から読む。
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("seller disputes (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const dispute = {
    hostSuffix: "fmf-x402.workers.dev",
    failReason: "price_mismatch",
    effectiveFrom: "2026-12-06T06:46:00Z",
  };

  test("counts the latest probe of active listings on the host and its subdomains", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { readDisputeNow } = await import("@/lib/observatory/seller-disputes-public");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes`);

    const mk = async (url: string, over: Partial<typeof schema.x402Endpoints.$inferInsert> = {}) => {
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({ source: "cdp_bazaar", resourceKey: url, resourceUrl: url, method: "GET", network: "base", payTo: "0xb2070a", ...over })
        .returning();
      return ep!;
    };
    const probe = (endpointId: string, at: string, verdict: string, failReason: string | null) =>
      db.insert(schema.x402L0Probes).values({ endpointId, method: "GET", verdict, failReason, httpStatus: 402, probedAt: new Date(at) });

    const before = "2026-12-06T05:00:00Z";
    const after = "2026-12-06T08:00:00Z";

    // still failing, not checked since the decision
    const a = await mk("https://mpp-tools.fmf-x402.workers.dev/a");
    await probe(a.id, before, "fail", "price_mismatch");
    // checked again after the decision and passes now (the older fail is superseded)
    const b = await mk("https://mpp-tools.fmf-x402.workers.dev/b");
    await probe(b.id, before, "fail", "price_mismatch");
    await probe(b.id, after, "pass", null);
    // checked again and still fails on the reason
    const c = await mk("https://FMF-X402.workers.dev:443/c?x=1");
    await probe(c.id, after, "fail", "price_mismatch");
    // checked again, fails on another reason
    const d = await mk("https://x.fmf-x402.workers.dev/d");
    await probe(d.id, after, "fail", "no_402");
    // passing before the decision
    const e = await mk("https://x.fmf-x402.workers.dev/e");
    await probe(e.id, before, "pass", null);
    // never probed
    await mk("https://x.fmf-x402.workers.dev/new");

    // out of the population
    const delisted = await mk("https://x.fmf-x402.workers.dev/gone", { status: "delisted" });
    await probe(delisted.id, after, "fail", "price_mismatch");
    const lookalike = await mk("https://evilfmf-x402.workers.dev/a");
    await probe(lookalike.id, after, "fail", "price_mismatch");
    const other = await mk("https://fmf-x402.workers.dev.example.com/a");
    await probe(other.id, after, "fail", "price_mismatch");

    const n = await readDisputeNow(db, dispute);
    assert.deepEqual(
      { ...n, latestProbeAt: n.latestProbeAt },
      {
        listings: 6,
        failing: 2,
        passing: 2,
        reprobed: 3,
        reprobedPassing: 1,
        reprobedFailing: 1,
        latestProbeAt: "2026-12-06T08:00:00Z",
      },
    );
  });

  test("the JSON route lists the canon with the read counts", async () => {
    const { GET } = await import("@/app/x402/seller-disputes.json/route");
    const res = await GET();
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown> & { disputes: Record<string, unknown>[] };
    assert.equal(body.html, "https://vet402.com/x402/seller-disputes");
    assert.match(String(body.retrievedAt), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const fmf = body.disputes.find((x) => x.id === "fmf-2026-12-06-price");
    assert.ok(fmf, "fmf dispute missing from the JSON");
    assert.deepEqual(fmf.atReceipt, { listings: 208, failing: 127 });
    assert.equal(fmf.hostSuffix, "fmf-x402.workers.dev");
    assert.equal(fmf.decisionUrl, "https://vet402.com/observatory/methodology#price-at-or-below");
    assert.deepEqual(Object.keys(fmf.now as object).sort(), [
      "failing",
      "latestProbeAt",
      "listings",
      "passing",
      "reprobed",
      "reprobedFailing",
      "reprobedPassing",
    ]);
    assert.equal((fmf.now as { listings: number }).listings, 6);
  });

  test("a dispute that names listings counts only those URLs on the host", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { readDisputeNow } = await import("@/lib/observatory/seller-disputes-public");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes`);
    const mk = async (url: string) => {
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({ source: "cdp_bazaar", resourceKey: url, resourceUrl: url, method: "POST", network: "base", payTo: "0x6b5af9" })
        .returning();
      return ep!;
    };
    const probe = (endpointId: string, at: string, verdict: string, failReason: string | null) =>
      db.insert(schema.x402L0Probes).values({ endpointId, method: "POST", verdict, failReason, httpStatus: 402, probedAt: new Date(at) });
    const named = await mk("https://tienda.textokit.store/api/x402-ping");
    await probe(named.id, "2026-10-18T10:30:00Z", "fail", "no_402");
    await probe(named.id, "2026-10-21T04:40:00Z", "pass", null);
    const sibling = await mk("https://tienda.textokit.store/api/other");
    await probe(sibling.id, "2026-10-21T05:00:00Z", "fail", "no_402");
    const n = await readDisputeNow(db, {
      hostSuffix: "tienda.textokit.store",
      failReason: "no_402",
      effectiveFrom: "2026-10-21T04:19:46Z",
      resourceUrls: ["https://tienda.textokit.store/api/x402-ping"],
    });
    assert.deepEqual(n, {
      listings: 1,
      failing: 0,
      passing: 1,
      reprobed: 1,
      reprobedPassing: 1,
      reprobedFailing: 0,
      latestProbeAt: "2026-10-21T04:40:00Z",
    });
    const host = await readDisputeNow(db, { hostSuffix: "tienda.textokit.store", failReason: "no_402", effectiveFrom: "2026-10-21T04:19:46Z" });
    assert.equal(host.listings, 2, "without resourceUrls the whole host counts");
  });
}
