import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import Stripe from "stripe";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
const U = process.env.TEST_DATABASE_URL;
if (!U) {
  test("stripe subscription webhook pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(U);
  Object.assign(process.env, { DATABASE_URL: U, STRIPE_PRICE_PRO: "price_pro", STRIPE_PRICE_SCALE: "price_scale", STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_t" });
  const subs: Record<string, unknown> = {};
  async function env() {
    const { getDb } = await import("@/lib/db/client"); const { sql } = await import("drizzle-orm"); const { getStripe } = await import("@/lib/billing/stripe");
    (getStripe().subscriptions as unknown as { retrieve: unknown }).retrieve = async (id: string) => { if (!subs[id]) throw new Error("no such sub"); return subs[id]; };
    (getStripe().subscriptions as unknown as { list: unknown }).list = async (p: { customer: string }) => ({ data: Object.values(subs).filter((x) => (x as { customer: string }).customer === p.customer), has_more: false });
    return { db: getDb()!, sql };
  }
  async function seed(plan = "free", sub: string | null = null) {
    const { db, sql } = await env(); const id = randomUUID(), c = `cus_${id.slice(0, 8)}`;
    await db.execute(sql`INSERT INTO accounts (id,email,plan,stripe_customer_id,stripe_subscription_id) VALUES (${id}::uuid,${id + "@example.com"},${plan},${c},${sub})`);
    await db.execute(sql`INSERT INTO api_keys (user_id,name,key_hash,plan) VALUES (${id}::uuid,'k',${id},${plan})`);
    const read = async () => { const r = (await db.execute(sql`SELECT a.plan ap,a.stripe_subscription_id s,k.plan kp FROM accounts a JOIN api_keys k ON k.user_id=a.id WHERE a.id=${id}::uuid`)) as unknown; const x = (Array.isArray(r) ? r : (r as { rows: unknown[] }).rows)[0] as { ap: string; s: string | null; kp: string }; return `${x.ap}/${x.kp}/${x.s}`; };
    return { id, c, read };
  }
  const S = (id: string, c: string, status: string, price: string) => (subs[id] = { id, object: "subscription", customer: c, status, items: { data: [{ price: { id: price } }] } });
  async function post(type: string, object: unknown) {
    const { POST } = await import("@/app/api/billing/webhook/route"); const p = JSON.stringify({ id: "evt_" + randomUUID(), object: "event", type, data: { object } });
    const r = await POST(new Request("http://l/x", { method: "POST", body: p, headers: { "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload: p, secret: "whsec_t" }) } }) as never); return r.status;
  }
  for (const [plan, price] of [["pro", "price_pro"], ["scale", "price_scale"]] as const)
    test(`${plan}: 払い終わりで権利が付く・2回届いても同じ`, async () => {
      const a = await seed(); const id = "sub_" + a.id; S(id, a.c, "active", price); const o = { id: "cs", object: "checkout.session", mode: "subscription", customer: a.c, subscription: id, metadata: { accountId: a.id } };
      assert.equal(await post("checkout.session.completed", o), 200); assert.equal(await post("checkout.session.completed", o), 200); assert.equal(await a.read(), `${plan}/${plan}/${id}`);
    });
  test("解約で free に戻る・支払い失敗(past_due)では残る", async () => {
    const a = await seed("pro", "sub_x"); const id = "sub_" + a.id; S(id, a.c, "past_due", "price_pro"); await post("customer.subscription.updated", subs[id]); assert.equal((await a.read()).split("/")[0], "pro");
    S(id, a.c, "canceled", "price_pro"); await post("customer.subscription.deleted", subs[id]); assert.equal(await a.read(), "free/free/null");
  });
  test("前の契約の解約の知らせが遅れて届いても、今の契約の権利は残る", async () => {
    const a = await seed(); const o = "sub_old" + a.id, n = "sub_new" + a.id; S(n, a.c, "active", "price_pro"); S(o, a.c, "canceled", "price_pro");
    await post("checkout.session.completed", { id: "cs", object: "checkout.session", mode: "subscription", customer: a.c, subscription: n, metadata: { accountId: a.id } });
    assert.equal(await a.read(), `pro/pro/${n}`); await post("customer.subscription.deleted", subs[o]); assert.equal(await a.read(), `pro/pro/${n}`);
  });
  test("知らない価格で払われている契約を、黙って free にしない（500 で知らせるか権利を残す）", async () => {
    const a = await seed("pro", null); const id = "sub_" + a.id; S(id, a.c, "active", "price_pro_previous"); const s = await post("customer.subscription.updated", subs[id]); const r = await a.read();
    assert.equal(s, 500); assert.ok(r.startsWith("pro/pro"), r);
  });
  test("口座が見つからない支払いを、黙って 200 で終えない", async () => {
    await env(); const id = "sub_" + randomUUID(); S(id, "cus_none", "active", "price_pro"); const s = await post("checkout.session.completed", { id: "cs", object: "checkout.session", mode: "subscription", customer: "cus_none", subscription: id, metadata: { accountId: randomUUID() } });
    assert.notEqual(s, 200);
  });
}
