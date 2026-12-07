// 使われていない鍵の案内メール（src/lib/onboarding/dormant-key-mail.ts・2026-12-08）。送信は差し替え、DB は TEST_DATABASE_URL。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import type { MailInput, SendResult } from "@/lib/mail/send";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("key onboarding mail (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "key-onboarding-mail-test-pepper";

  const NOW = new Date("2026-12-08T02:30:00Z");
  const ON = { KEY_ONBOARDING_MAIL: "1" };
  const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

  async function db() {
    const { getDb } = await import("@/lib/db/client");
    return getDb()!;
  }

  async function reset() {
    const d = await db();
    await d.execute(sql.raw(readFileSync("scripts/sql/2026-12-08-key-onboarding-mail.sql", "utf8")));
    await d.execute(
      sql`TRUNCATE key_onboarding_mail, api_usage, decision_usage_daily, api_key_entry, api_keys, accounts CASCADE`,
    );
  }

  async function account(email: string): Promise<string> {
    const d = await db();
    const raw = await d.execute(sql`INSERT INTO accounts (email) VALUES (${email}) RETURNING id`);
    const rows = (Array.isArray(raw) ? raw : (raw as { rows: unknown[] }).rows) as { id: string }[];
    return rows[0].id;
  }

  async function key(userId: string | null, ageHours: number, extra: { revoked?: boolean; firstUsed?: boolean; relation?: string } = {}) {
    const { createApiKey } = await import("@/lib/db/api-keys");
    const created = await createApiKey({ name: "Signup key", ...(userId ? { userId } : {}) });
    const d = await db();
    await d.execute(sql`
      UPDATE api_keys SET created_at = ${hoursAgo(ageHours)}::timestamptz,
        revoked_at = ${extra.revoked ? hoursAgo(1) : null}::timestamptz,
        first_used_at = ${extra.firstUsed ? hoursAgo(1) : null}::timestamptz,
        last_used_at = ${extra.firstUsed ? hoursAgo(1) : null}::timestamptz,
        owner_relation = ${extra.relation ?? null}
      WHERE id = ${created.id}::uuid`);
    return created;
  }

  function recorder(result: (input: MailInput) => SendResult = () => ({ sent: true, id: "msg_1" })) {
    const sent: MailInput[] = [];
    return {
      sent,
      send: async (input: MailInput) => {
        sent.push(input);
        return result(input);
      },
    };
  }

  async function mailRows() {
    const d = await db();
    const raw = await d.execute(sql`SELECT owner_id, api_key_id, sent_at, message_id FROM key_onboarding_mail`);
    return (Array.isArray(raw) ? raw : (raw as { rows: unknown[] }).rows) as {
      owner_id: string;
      api_key_id: string;
      sent_at: Date | null;
      message_id: string | null;
    }[];
  }

  test("1: only the eligible owner gets a mail; under 72h, used, revoked, over 30 days, no email, self are skipped", async () => {
    const { runDormantKeyMail } = await import("@/lib/onboarding/dormant-key-mail");
    await reset();
    const d = await db();
    const ok = await account("ok@example.com");
    const okKey = await key(ok, 96);
    await key(await account("young@example.com"), 48);
    await key(await account("used@example.com"), 96, { firstUsed: true });
    const usage = await key(await account("usage@example.com"), 96);
    await d.execute(sql`INSERT INTO api_usage (api_key_id, period, count) VALUES (${usage.id}::uuid, '2026-12', 1)`);
    const decision = await key(await account("decision@example.com"), 96);
    await d.execute(
      sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count) VALUES ('2026-12-07', ${decision.id}::uuid, 'base', 1)`,
    );
    const entry = await key(await account("entry@example.com"), 96);
    await d.execute(
      sql`INSERT INTO api_key_entry (api_key_id, client, route, first_day) VALUES (${entry.id}::uuid, 'other', 'rest:check', '2026-12-07')`,
    );
    await key(await account("revoked@example.com"), 96, { revoked: true });
    await key(await account("old@example.com"), 31 * 24);
    await key(await account(""), 96);
    await key(null, 96);
    await key(await account("self@example.com"), 96, { relation: "self" });
    // 同じ持ち主のもう 1 本が使われていれば、その持ち主には送らない。
    const mixed = await account("mixed@example.com");
    await key(mixed, 96);
    await key(mixed, 10, { firstUsed: true });

    const rec = recorder();
    const result = await runDormantKeyMail({ now: NOW, send: rec.send, env: ON });
    assert.deepEqual(
      rec.sent.map((m) => m.to),
      ["ok@example.com"],
    );
    assert.equal(result.sent, 1);
    const rows = await mailRows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].owner_id, ok);
    assert.equal(rows[0].api_key_id, okKey.id);
    assert.ok(rows[0].sent_at);
    assert.equal(rows[0].message_id, "msg_1");
  });

  test("6: the body carries neither the key, its hash nor its last 4 characters", async () => {
    const { runDormantKeyMail, KEY_ONBOARDING_SUBJECT } = await import("@/lib/onboarding/dormant-key-mail");
    const { hashApiKey } = await import("@/lib/db/api-keys");
    await reset();
    const k = await key(await account("body@example.com"), 80);
    const rec = recorder();
    await runDormantKeyMail({ now: NOW, send: rec.send, env: ON });
    assert.equal(rec.sent.length, 1);
    const m = rec.sent[0];
    assert.equal(m.subject, KEY_ONBOARDING_SUBJECT);
    const all = `${m.subject}\n${m.text}\n${JSON.stringify(m.headers ?? {})}`;
    assert.ok(!all.includes(k.key), "full key");
    assert.ok(!all.includes(k.key.slice(11)), "key secret part");
    assert.ok(!all.includes(hashApiKey(k.key)), "key hash");
    assert.doesNotMatch(all, /vouch_live_[0-9a-f]/);
    assert.match(m.text, /Authorization: Bearer YOUR_KEY/);
  });

  test("2: a second run and two parallel runs send one mail per owner", async () => {
    const { runDormantKeyMail } = await import("@/lib/onboarding/dormant-key-mail");
    await reset();
    await key(await account("a@example.com"), 96);
    await key(await account("b@example.com"), 100);
    const rec = recorder();
    await runDormantKeyMail({ now: NOW, send: rec.send, env: ON });
    await runDormantKeyMail({ now: NOW, send: rec.send, env: ON });
    assert.deepEqual(rec.sent.map((m) => m.to).sort(), ["a@example.com", "b@example.com"]);

    await reset();
    await key(await account("p1@example.com"), 96);
    await key(await account("p2@example.com"), 97);
    await key(await account("p3@example.com"), 98);
    // 送信を遅らせ、2 本の実行が同じ候補を読んでから枠を取り合う形にする。
    const slow = recorder();
    const slowSend = async (input: MailInput) => {
      await new Promise((r) => setTimeout(r, 30));
      return slow.send(input);
    };
    const [r1, r2] = await Promise.all([
      runDormantKeyMail({ now: NOW, send: slowSend, env: ON }),
      runDormantKeyMail({ now: NOW, send: slowSend, env: ON }),
    ]);
    assert.deepEqual(slow.sent.map((m) => m.to).sort(), ["p1@example.com", "p2@example.com", "p3@example.com"]);
    assert.equal(r1.sent + r2.sent, 3);
    // 両方が同じ持ち主を候補に読み、枠の取り合いで負けた側が数えられている（競合が実際に起きた）。
    assert.ok(r1.lost + r2.lost >= 1, `lost=${r1.lost + r2.lost}`);
    assert.equal(r1.candidates + r2.candidates, 3 + r1.lost + r2.lost);
    assert.equal((await mailRows()).length, 3);
  });

  test("3: a failed send deletes the row and the next run sends", async () => {
    const { runDormantKeyMail } = await import("@/lib/onboarding/dormant-key-mail");
    await reset();
    await key(await account("retry@example.com"), 96);
    const fail = recorder(() => ({ sent: false, error: "resend_http_500" }));
    const r1 = await runDormantKeyMail({ now: NOW, send: fail.send, env: ON });
    assert.equal(r1.failed, 1);
    assert.equal(fail.sent.length, 1);
    assert.equal((await mailRows()).length, 0);

    const unset = await runDormantKeyMail({ now: NOW, send: async () => ({ skipped: "mail_unset" }), env: ON });
    assert.equal(unset.mailUnset, true);
    assert.equal((await mailRows()).length, 0);

    const ok = recorder();
    const r2 = await runDormantKeyMail({ now: NOW, send: ok.send, env: ON });
    assert.equal(r2.sent, 1);
    assert.deepEqual(ok.sent.map((m) => m.to), ["retry@example.com"]);
    const rows = await mailRows();
    assert.equal(rows.length, 1);
    assert.ok(rows[0].sent_at);
  });

  // 2026-12-08 点検: 届いたか分からない送信（mail_timeout・例外）は行を残し、二度と送らない（1人1通を優先）。
  for (const [label, send] of [
    ["mail_timeout", async () => ({ sent: false as const, error: "mail_timeout" })],
    ["throw", async () => {
      throw new Error("network down");
    }],
  ] as const) {
    test(`3b: an unknown send (${label}) keeps the row and the next run sends nothing`, async () => {
      const { runDormantKeyMail } = await import("@/lib/onboarding/dormant-key-mail");
      await reset();
      await key(await account(`unknown-${label}@example.com`), 96);
      const r1 = await runDormantKeyMail({ now: NOW, send, env: ON });
      assert.equal(r1.failed, 1);
      assert.equal((await mailRows()).length, 1, "row kept");
      const ok = recorder();
      const r2 = await runDormantKeyMail({ now: NOW, send: ok.send, env: ON });
      assert.equal(r2.sent, 0);
      assert.equal(ok.sent.length, 0, "no second mail");
    });
  }

  test("4: without KEY_ONBOARDING_MAIL=1 nothing is sent and no row is written", async () => {
    const { runDormantKeyMail } = await import("@/lib/onboarding/dormant-key-mail");
    await reset();
    await key(await account("off@example.com"), 96);
    const rec = recorder();
    for (const env of [{}, { KEY_ONBOARDING_MAIL: "0" }, { KEY_ONBOARDING_MAIL: "true" }]) {
      const r = await runDormantKeyMail({ now: NOW, send: rec.send, env });
      assert.equal(r.enabled, false);
    }
    assert.equal(rec.sent.length, 0);
    assert.equal((await mailRows()).length, 0);
  });

  test("at most 20 mails in one run", async () => {
    const { runDormantKeyMail, KEY_ONBOARDING_MAIL_MAX_PER_RUN } = await import("@/lib/onboarding/dormant-key-mail");
    await reset();
    for (let i = 0; i < 23; i++) await key(await account(`bulk${i}@example.com`), 80 + i);
    const rec = recorder();
    const r = await runDormantKeyMail({ now: NOW, send: rec.send, env: ON, limit: 500 });
    assert.equal(KEY_ONBOARDING_MAIL_MAX_PER_RUN, 20);
    assert.equal(r.sent, 20);
    assert.equal(rec.sent.length, 20);
  });
}
