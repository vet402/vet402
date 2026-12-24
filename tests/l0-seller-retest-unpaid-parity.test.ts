// 依頼一覧の全件: L0 の coverage が実際に送る無払いの要求は、L1 が購入の前に送る無払いの要求と同じ
// （method・URL・本文・content-type・支払いの見出し無し）。違うと 402 の前に 400 になり、正しい売り手を悪く見せる。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { probeEndpoint } from "@/lib/observatory/l0-probe";
import { SELLER_RETEST_REQUEST_SOURCE, SELLER_RETEST_REQUESTS, l0SellerRetestUnpaidHttp } from "@/lib/observatory/seller-retest-requests";
import { sellerRequestUnpaidOf } from "@/lib/observatory/seller-retest";

const PAYER = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";

type Sent = { method: string; url: string; body: string | null; contentType: string | null };

/** l1-runner.ts の無払いの fetch の形。下の試験が、runner の式がこのままであることを固定する。 */
function l1Unpaid(req: (typeof SELLER_RETEST_REQUESTS)[number]): Sent {
  const unpaid = sellerRequestUnpaidOf(req, PAYER);
  const post = req.method === "POST";
  return { method: req.method, url: unpaid.url, body: post ? (unpaid.body ?? "{}") : null, contentType: post ? "application/json" : null };
}

async function l0Sent(req: (typeof SELLER_RETEST_REQUESTS)[number]): Promise<Sent> {
  const http = l0SellerRetestUnpaidHttp(req, PAYER);
  const sent: Sent[] = [];
  await probeEndpoint(
    {
      resourceUrl: http.url,
      method: http.method,
      payTo: req.payTo,
      network: req.network,
      priceAmount: null,
      priceAsset: null,
      source: SELLER_RETEST_REQUEST_SOURCE,
      sellerRetestPostBody: http.postBody,
    } as Parameters<typeof probeEndpoint>[0],
    {
      fetchImpl: async (url, init) => {
        const headers = new Headers(init?.headers);
        assert.equal(headers.has("payment-signature") || headers.has("x-payment"), false, req.id);
        sent.push({
          method: String(init?.method),
          url: String(url),
          body: typeof init?.body === "string" ? init.body : null,
          contentType: headers.get("content-type"),
        });
        return new Response("{}", { status: 400 });
      },
    },
  );
  assert.equal(sent.length, 1, `${req.id}: 要求は1回`);
  return sent[0]!;
}

test("依頼一覧の全件と本文の無い POST: L0 が送る要求は L1 の無払いの要求と同じ", async () => {
  const withBody = SELLER_RETEST_REQUESTS.find((r) => r.method === "POST" && r.body)!;
  const noBody = { ...withBody, id: "parity-post-no-body", body: undefined };
  for (const req of [...SELLER_RETEST_REQUESTS, noBody]) {
    assert.deepEqual(await l0Sent(req), l1Unpaid(req), req.id);
  }
});

test("L1 の無払いの fetch は、この試験が写した式のまま", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/l1-runner.ts"), "utf8");
  assert.ok(src.includes("const unpaidUrl = candidate.sellerRequestUnpaid?.url ?? candidate.resourceUrl;"));
  assert.ok(src.includes('(method === "POST" ? (operatorExample ?? paySkillsExample ?? "{}") : undefined);'));
  const at = src.indexOf("first = await fetchImpl(unpaidUrl, {");
  assert.ok(at > 0);
  const call = src.slice(at, at + 900);
  assert.ok(call.includes('...(method === "POST" ? { "content-type": "application/json" } : {}),'));
  assert.ok(call.includes('...(method === "POST" ? { body: unpaidBody } : {}),'));
});
