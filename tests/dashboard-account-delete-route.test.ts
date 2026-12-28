// ============================================================
// DELETE /api/dashboard/account（2026-12-08）— DB に届く前に閉じる枝を、本物の handler で固定する。
//   - 別サイトからの Origin は 403（CSRF。セッションを見る前に落ちる）
//   - GET / POST などは 405（メールのリンクの GET では何も消さない）
//   - 本文の作りと確認文は route と画面で同じ値を使う
// 本人確認（セッションと入れ直した鍵）を通った後の削除そのものは tests/account-deletion.pg.test.ts。
// ============================================================
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { DELETE, GET, POST } from "@/app/api/dashboard/account/route";
import { ACCOUNT_DELETE_CONFIRM_PHRASE } from "@/lib/dashboard/account-deletion-phrase";

delete process.env.DATABASE_URL;
const envSnapshot = process.env.APP_ENV;

afterEach(() => {
  if (envSnapshot === undefined) delete process.env.APP_ENV;
  else process.env.APP_ENV = envSnapshot;
});

test("別サイトからの DELETE は 403 invalid_origin", async () => {
  process.env.APP_ENV = "production";
  const res = await DELETE(
    new NextRequest("https://vet402.com/api/dashboard/account", {
      method: "DELETE",
      headers: { origin: "https://evil.example", host: "vet402.com", "content-type": "application/json" },
      body: JSON.stringify({ apiKey: "vk_x", confirm: ACCOUNT_DELETE_CONFIRM_PHRASE }),
    }),
  );
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "invalid_origin" });
});

test("Origin が無い DELETE も 403（本番）", async () => {
  process.env.APP_ENV = "production";
  const res = await DELETE(
    new NextRequest("https://vet402.com/api/dashboard/account", {
      method: "DELETE",
      headers: { host: "vet402.com" },
      body: JSON.stringify({ apiKey: "vk_x", confirm: ACCOUNT_DELETE_CONFIRM_PHRASE }),
    }),
  );
  assert.equal(res.status, 403);
});

test("GET と POST は 405（リンクを開くだけでは消えない）", async () => {
  assert.equal((await GET!()).status, 405);
  assert.equal((await POST!()).status, 405);
});

test("画面と route が同じ確認文を使い、route は入れ直した鍵を持ち主と照らす", () => {
  const ui = readFileSync("src/app/dashboard/keys/delete-account.tsx", "utf8");
  const route = readFileSync("src/app/api/dashboard/account/route.ts", "utf8");
  assert.match(ui, /ACCOUNT_DELETE_CONFIRM_PHRASE/);
  assert.match(route, /ACCOUNT_DELETE_CONFIRM_PHRASE/);
  assert.match(route, /authorizeDashboardRequest\(request\)/);
  assert.match(route, /proofKey\.userId !== ownerId/);
  assert.match(route, /proofKey\.revokedAt/);
});

test("route は確定していない USDC の支払いを 409 で断り、画面に文がある", async () => {
  const route = readFileSync("src/app/api/dashboard/account/route.ts", "utf8");
  assert.match(route, /result\.status === "usdc_payment_in_progress"[\s\S]{0,120}status: 409/);
  const { dashboardErrorMessage } = await import("@/lib/dashboard/errors");
  assert.match(dashboardErrorMessage("usdc_payment_in_progress"), /USDC payment for this account is being confirmed/);
});
