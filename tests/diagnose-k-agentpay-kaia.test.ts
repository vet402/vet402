// api.k-agentpay.com 形の Kaia JPYC 402（フィクスチャ）。既存 Base 判定は変えない。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { checkLabel } from "@/lib/diagnose/copy";
import { PURCHASE_NOTE_JPYC, UNSUPPORTED_ASSET_REASON, judgeChallenge, type JudgeInput } from "@/lib/diagnose/judge";

const NOW = new Date("2026-12-18T00:00:00.000Z");
const FIXTURE = join(import.meta.dirname, "fixtures/k-agentpay-seoul-now-402.json");
const RESOURCE = "https://api.k-agentpay.com/v1/seoul/now?place=Myeongdong&lang=en";

function judgeFixture(over: Partial<JudgeInput> = {}) {
  const bodyText = readFileSync(FIXTURE, "utf8");
  return judgeChallenge({
    requestedUrl: RESOURCE,
    method: "GET",
    httpStatus: 402,
    headers: new Headers(),
    bodyText,
    now: NOW,
    catalog: { listed: false, check_url: null },
    ...over,
  });
}

function one(body: ReturnType<typeof judgeFixture>, id: string): string | undefined {
  return body.checks.find((c) => c.id === id)?.status;
}

test("k-agentpay Kaia JPYC fixture: pinned asset pass and quoted in JPYC atomic units", () => {
  const body = judgeFixture();
  assert.equal(one(body, "asset_usdc"), "pass");
  assert.equal(one(body, "network_caip2"), "pass");
  assert.equal(body.quoted_accept?.asset_kind, "jpyc");
  assert.equal(body.quoted_accept?.quote_atomic, "1500000000000000000");
  assert.equal(body.purchase_note, PURCHASE_NOTE_JPYC);
  assert.equal(body.verdict, "WARN");
  assert.deepEqual(body.reason_codes, [UNSUPPORTED_ASSET_REASON]);
  const assetCheck = body.checks.find((c) => c.id === "asset_usdc");
  assert.equal(assetCheck?.label, checkLabel("asset_usdc"));
});

test("Base USDC clean 402 unchanged after k-agentpay fixture added", () => {
  const SELLER = "https://seller.example/paid";
  const PAY = "0x1111111111111111111111111111111111111111";
  const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const challenge = JSON.stringify({
    x402Version: 2,
    resource: { url: SELLER },
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "1000", asset: BASE_USDC, payTo: PAY, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } }],
  });
  const body = judgeChallenge({
    requestedUrl: SELLER,
    method: "GET",
    httpStatus: 402,
    headers: new Headers(),
    bodyText: challenge,
    now: NOW,
    catalog: { listed: false, check_url: null },
  });
  assert.equal(one(body, "asset_usdc"), "pass");
  assert.equal(body.verdict, "ALLOW");
});