import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

// 2026-12-09 オーナー決定「直るまで止める」: 支払いの署名があっても settle せずに 503 を返す。
test("priority-retest paused: 503, charged false, even with a payment header", async () => {
  const { POST } = await import("@/app/api/v1/sellers/priority-retest/route");
  const { PRIORITY_RETEST_PAUSED } = await import("@/lib/observatory/priority-retest-price");
  assert.equal(PRIORITY_RETEST_PAUSED, true);
  const req = new NextRequest("https://vet402.com/api/v1/sellers/priority-retest", {
    method: "POST",
    headers: { "content-type": "application/json", "payment-signature": "eyJmYWtlIjp0cnVlfQ==" },
    body: JSON.stringify({ url: "https://api.exa.ai/search" }),
  });
  const res = await POST(req);
  assert.equal(res.status, 503);
  const body = (await res.json()) as { error: string; charged: boolean };
  assert.equal(body.error, "priority_retest_paused");
  assert.equal(body.charged, false);
  assert.equal(res.headers.get("x-payment-status"), null);
});

test("監査 4 回目: openapi の POST の summary と description は、止めている間だけ先頭で止めていると書く（再開のときに直し忘れない）", async () => {
  const { PRIORITY_RETEST_PAUSED } = await import("@/lib/observatory/priority-retest-price");
  const { readFileSync } = await import("node:fs");
  for (const f of ["docs/openapi.yaml", "data/listings/openapi.json"]) {
    const t = readFileSync(f, "utf8");
    assert.equal(t.includes("Paid priority re-measure of one listing (5 USDC on Base via x402). Paused at the moment."), PRIORITY_RETEST_PAUSED, f);
    assert.equal(t.includes("Paused at the moment: every POST answers 503 priority_retest_paused"), PRIORITY_RETEST_PAUSED, f);
  }
});
