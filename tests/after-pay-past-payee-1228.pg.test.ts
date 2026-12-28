// 掲載の行へ vet402 自身が払い、着金を確かめた受取先の読み手（after-pay/deps.ts pastPayees）。TEST_DATABASE_URL 必須。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("past payees (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  const EP = "00000000-0000-4000-8000-0000000012a8";
  const EP2 = "00000000-0000-4000-8000-0000000012a9";
  const addr = (d: string) => `0x${d.repeat(40)}`;

  after(async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    await getDb()!.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints RESTART IDENTITY CASCADE`);
  });

  test("同じ出品・同じ網・着金を確かめた公開の行の受取先だけを返す", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { pastPayees } = await import("@/lib/after-pay/deps");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints RESTART IDENTITY CASCADE`);
    for (const id of [EP, EP2]) {
      await db.execute(sql`INSERT INTO x402_endpoints (id, resource_key, resource_url, canonical_url, method, status)
        VALUES (${id}::uuid, ${id}, ${`https://past.example/${id}`}, ${`https://past.example/${id}`}, 'GET', 'active')`);
    }
    let n = 0;
    const add = async (o: { ep?: string; payTo: string; network?: string; status?: string; verified?: boolean | null; at?: string; blind?: string | null }) => {
      n += 1;
      await db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, status, network, pay_to, tx_hash, settlement_verified, attempted_at, blind_until)
        VALUES (${o.ep ?? EP}::uuid, ${o.status ?? "settled"}, ${o.network ?? "eip155:8453"}, ${o.payTo}, ${`0x${n.toString(16).padStart(64, "0")}`},
                ${o.verified === undefined ? true : o.verified}, ${o.at ?? "2026-12-01T00:00:00Z"}::timestamptz, ${o.blind ?? null}::timestamptz)`);
    };
    await add({ payTo: `0x${"A".repeat(40)}` });
    await add({ payTo: addr("a"), at: "2026-12-02T00:00:00Z", blind: "2026-12-03T00:00:00Z" });
    await add({ payTo: addr("b"), verified: null });
    await add({ payTo: addr("c"), verified: false });
    await add({ payTo: addr("d"), status: "settle_failed" });
    await add({ payTo: addr("e"), network: "eip155:42220" });
    await add({ payTo: addr("f"), blind: "2999-01-01T00:00:00Z" });
    await add({ payTo: addr("7"), ep: EP2 });
    const got = [...(await pastPayees({ endpointIds: [EP], network: "eip155:8453" }))].map((r) => ({ ...r }));
    assert.deepEqual(got, [{ endpoint_id: EP, pay_to: addr("a"), settled_payments: 2, last_settled_at: "2026-12-02T00:00:00Z" }]);
    assert.deepEqual(await pastPayees({ endpointIds: [], network: "eip155:8453" }), []);
  });

  test("最後に届いた購入: 同じ網・公開してよい行・届いた行のうち新しい 1 件の額と受取先を返す", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { lastDelivered } = await import("@/lib/after-pay/deps");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints RESTART IDENTITY CASCADE`);
    for (const id of [EP, EP2]) {
      await db.execute(sql`INSERT INTO x402_endpoints (id, resource_key, resource_url, canonical_url, method, status)
        VALUES (${id}::uuid, ${id}, ${`https://past.example/${id}`}, ${`https://past.example/${id}`}, 'GET', 'active')`);
    }
    let n = 100;
    const add = async (day: number, units: string, o: { ep?: string; network?: string; status?: string; http?: number; body?: boolean; blind?: string | null } = {}) => {
      n += 1;
      await db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, status, network, pay_to, asset, amount_units, http_status_paid, payload_non_empty, tx_hash, settlement_verified, attempted_at, blind_until)
        VALUES (${o.ep ?? EP}::uuid, ${o.status ?? "settled"}, ${o.network ?? "eip155:8453"}, ${`0x${"A".repeat(40)}`}, 'usdc', ${units}, ${o.http ?? 200}, ${o.body ?? true},
                ${`0x${n.toString(16).padStart(64, "0")}`}, true, ${`2026-12-${String(day).padStart(2, "0")}T00:00:00Z`}::timestamptz, ${o.blind ?? null}::timestamptz)`);
    };
    const q = { endpointIds: [EP], network: "eip155:8453" };
    assert.equal(await lastDelivered(q), null);
    await add(1, "1000");
    await add(2, "2000");
    await add(3, "3000", { network: "eip155:42220" });
    await add(4, "4000", { status: "settle_failed" });
    await add(5, "5000", { http: 500 });
    await add(6, "6000", { body: false });
    await add(7, "7000", { blind: "2999-01-01T00:00:00Z" });
    await add(8, "8000", { ep: EP2 });
    assert.deepEqual({ ...(await lastDelivered(q)) }, { pay_to: addr("a"), asset: "usdc", amount_units: "2000", delivered_at: "2026-12-02T00:00:00Z" });
    assert.equal(await lastDelivered({ endpointIds: [], network: "eip155:8453" }), null);
  });

  test("受取先を掲げる今の掲載のホスト: 同じ網・同じ住所の、掲載中の行だけ", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { payToHosts } = await import("@/lib/after-pay/deps");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints RESTART IDENTITY CASCADE`);
    const id = `eip155:8453:${addr("a")}`;
    assert.equal(await payToHosts(id), null);
    const rows = [["one.example/1", id, "active"], ["one.example/2", id, "active"], ["two.example/1", id, "active"], ["gone.example/1", id, "delisted"], ["celo.example/1", `eip155:42220:${addr("a")}`, "active"], ["other.example/1", `eip155:8453:${addr("b")}`, "active"]];
    for (const [path, payee, status] of rows) {
      await db.execute(sql`INSERT INTO x402_endpoints (resource_key, resource_url, canonical_url, method, status, payee_id)
        VALUES (${path}, ${`https://${path}`}, ${`https://${path}`}, 'GET', ${status}, ${payee})`);
    }
    assert.deepEqual(await payToHosts(id), { hosts: ["one.example", "two.example"], more_hosts: false });
  });
}
