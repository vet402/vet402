// Several keys for one account, created at the same moment, still add up to the limit.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import postgres from "postgres";

const DB = process.env.TEST_DATABASE_URL;

test("keys created at the same moment stay within the limit", { skip: DB ? false : "TEST_DATABASE_URL is not set" }, async (t) => {
  const before = process.env.DATABASE_URL;
  process.env.DATABASE_URL = DB;
  const direct = postgres(DB!, { max: 1, onnotice: () => {} });
  const users: string[] = [];
  t.after(async () => {
    for (const user of users) await direct`DELETE FROM api_keys WHERE user_id = ${user}`;
    await direct.end();
    if (before === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = before;
  });
  const { createApiKey, countActiveKeysForOwner, revokeApiKey, MAX_KEYS_PER_OWNER } = await import("@/lib/db/api-keys");

  // The first round opens the pool, so the later rounds really overlap.
  for (let round = 0; round < 5; round += 1) {
    const userId = randomUUID();
    users.push(userId);
    let first = "";
    for (let i = 0; i < MAX_KEYS_PER_OWNER - 1; i += 1) {
      const made = await createApiKey({ userId, name: `limit-${i}`, ...(i === 0 ? { ownerRelation: "self" as const } : {}) });
      first ||= made.id;
    }
    const tried = await Promise.allSettled(Array.from({ length: 6 }, () => createApiKey({ userId, plan: "pro", name: "limit-last" })));
    const made = tried.filter((r) => r.status === "fulfilled");
    assert.equal(made.length, 1, `round ${round}`);
    for (const r of tried) if (r.status === "rejected") assert.match(String(r.reason), /key_limit_reached/);
    assert.equal(await countActiveKeysForOwner(userId), MAX_KEYS_PER_OWNER);

    const [row] = await direct`SELECT plan, name, owner_relation, created_at, revoked_at FROM api_keys WHERE user_id = ${userId} AND name = 'limit-last'`;
    assert.equal(row.plan, "pro");
    assert.equal(row.owner_relation, "self");
    assert.ok(row.created_at);
    assert.equal(row.revoked_at, null);

    // A revoked key frees one place.
    assert.equal(await revokeApiKey(first), true);
    await createApiKey({ userId });
    await assert.rejects(createApiKey({ userId }), /key_limit_reached/);
  }
});
