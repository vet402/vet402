// 使われていない鍵の案内メール（2026-12-08）: 本文・既定オフ・cron の認可・vercel.json。DB は使わない。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { __setDbForTests } from "@/lib/db/client";
import { buildDormantKeyMail, firstCallCurl, runDormantKeyMail } from "@/lib/onboarding/dormant-key-mail";

const explodingDb = new Proxy(
  {},
  {
    get() {
      throw new Error("db must not be touched");
    },
  },
);

test("body: subject, one curl line matching the docs quickstart, one docs link, the stop line, no first person plural", () => {
  const m = buildDormantKeyMail({
    keyName: "Signup key",
    keyCreatedAt: new Date("2026-12-04T10:00:00Z"),
    siteUrl: "https://vet402.com",
  });
  assert.equal(m.subject, "Your vet402 key hasn't been used yet");
  const curls = m.text.split("\n").filter((l) => l.startsWith("curl "));
  assert.deepEqual(curls, [
    'curl -H "Authorization: Bearer YOUR_KEY" "https://vet402.com/api/v1/decision?url=https%3A%2F%2Fapi.exa.ai%2Fsearch&method=POST"',
  ]);
  // 2026-12-08 監査 N-6: 鍵が効く decision を例にする（/check は鍵を照合しない）。N-5: 作っていない人へ1行。
  assert.ok(!m.text.includes("/api/v1/check?"), "the key example must not use the keyless /check");
  assert.match(m.text, /A mistyped key gets 401 invalid_api_key\./);
  assert.match(m.text, /If you did not create this key, you can ignore this email\./);
  // docs の Quickstart 1 と同じ売り手の URL（src/app/docs/api/page.tsx）。
  const docs = readFileSync("src/app/docs/api/page.tsx", "utf8");
  assert.ok(docs.includes('/api/v1/check?url=${encodeURIComponent("https://api.exa.ai/search")}&method=POST'));
  assert.equal(curls[0], firstCallCurl("https://vet402.com"));
  assert.equal((m.text.match(/https:\/\/vet402\.com\/docs\//g) ?? []).length, 1);
  assert.match(m.text, /This is the only reminder vet402 sends about this key\. Reply "stop"/);
  assert.match(m.text, /2026-12-04/);
  assert.doesNotMatch(m.text, /\b(?:[Ww]e|[Oo]ur|us)\b/);
  assert.doesNotMatch(m.text, /vouch_live_/);
});

test("body: a key name with line breaks is flattened and cut", () => {
  const m = buildDormantKeyMail({ keyName: `a\nb\r\n${"x".repeat(200)}`, keyCreatedAt: new Date("2026-12-04T00:00:00Z") });
  const line = m.text.split("\n").find((l) => l.includes("named"))!;
  assert.ok(line.includes('"a b xxx'));
  assert.ok(line.length < 200);
});

test("4: KEY_ONBOARDING_MAIL unset → nothing sent and the DB is not read", async () => {
  __setDbForTests(explodingDb);
  try {
    let calls = 0;
    const send = async () => {
      calls += 1;
      return { sent: true as const, id: "x" };
    };
    for (const env of [{}, { KEY_ONBOARDING_MAIL: "" }, { KEY_ONBOARDING_MAIL: "0" }]) {
      const r = await runDormantKeyMail({ send, env });
      assert.equal(r.enabled, false);
      assert.equal(r.sent, 0);
    }
    assert.equal(calls, 0);
  } finally {
    __setDbForTests(null);
  }
});

test("4: the cron route sends nothing when KEY_ONBOARDING_MAIL is unset", async () => {
  process.env.CRON_SECRET = "test-cron-secret";
  const prev = process.env.KEY_ONBOARDING_MAIL;
  delete process.env.KEY_ONBOARDING_MAIL;
  __setDbForTests(explodingDb);
  try {
    const { GET } = await import("@/app/api/cron/key-onboarding-mail/route");
    const res = await GET(
      new NextRequest("http://localhost/api/cron/key-onboarding-mail", {
        headers: { authorization: "Bearer test-cron-secret" },
      }),
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; enabled: boolean; sent: number };
    assert.equal(body.ok, true);
    assert.equal(body.enabled, false);
    assert.equal(body.sent, 0);
  } finally {
    __setDbForTests(null);
    if (prev !== undefined) process.env.KEY_ONBOARDING_MAIL = prev;
  }
});

test("5: the cron route refuses a missing or wrong CRON_SECRET with 403 before any work", async () => {
  process.env.CRON_SECRET = "test-cron-secret";
  const prev = process.env.KEY_ONBOARDING_MAIL;
  process.env.KEY_ONBOARDING_MAIL = "1";
  __setDbForTests(explodingDb);
  try {
    const { GET } = await import("@/app/api/cron/key-onboarding-mail/route");
    for (const headers of [{}, { authorization: "Bearer wrong" }, { authorization: "test-cron-secret" }] as Record<string, string>[]) {
      const res = await GET(new NextRequest("http://localhost/api/cron/key-onboarding-mail", { headers }));
      assert.equal(res.status, 403);
    }
  } finally {
    __setDbForTests(null);
    if (prev === undefined) delete process.env.KEY_ONBOARDING_MAIL;
    else process.env.KEY_ONBOARDING_MAIL = prev;
  }
});

test("vercel.json runs the cron once a day", () => {
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[] };
  const mine = vercel.crons.filter((c) => c.path === "/api/cron/key-onboarding-mail");
  assert.deepEqual(mine, [{ path: "/api/cron/key-onboarding-mail", schedule: "30 2 * * *" }]);
});
