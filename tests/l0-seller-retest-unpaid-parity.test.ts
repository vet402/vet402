// 依頼一覧の全件: L0 coverage が送る無払い要求は L1 の sellerRequestUnpaid と同じ形（method・URL・本文・content-type）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { SELLER_RETEST_REQUESTS, l0SellerRetestUnpaidHttp } from "@/lib/observatory/seller-retest-requests";
import { sellerRequestUnpaidOf } from "@/lib/observatory/seller-retest";

const PAYER = "0xf39fd6e51aad88f6f4ce6bb6bfcb3678f9cf0c731";

/** l1-runner.ts の無払い fetch と同じ body / content-type の決め方。 */
function l1UnpaidFetchShape(req: (typeof SELLER_RETEST_REQUESTS)[number], payer: string) {
  const method = req.method;
  const unpaid = sellerRequestUnpaidOf(req, payer);
  const url = unpaid.url;
  if (method === "GET") {
    return { method: "GET" as const, url, body: null as string | null, contentType: null as string | null };
  }
  const body = unpaid.body ?? "{}";
  return { method: "POST" as const, url, body, contentType: "application/json" };
}

/** l0-probe.ts の requestInit(postBody) と同じ。 */
function l0ProbeFetchShape(req: (typeof SELLER_RETEST_REQUESTS)[number], payer: string) {
  const unpaid = l0SellerRetestUnpaidHttp(req, payer);
  const method = unpaid.method;
  const sellerRetestBody = method === "POST" && unpaid.postBody !== undefined ? unpaid.postBody : undefined;
  const postBody =
    method === "POST" ? (sellerRetestBody !== undefined ? sellerRetestBody : "{}") : null;
  return {
    method,
    url: unpaid.url,
    body: postBody,
    contentType: postBody !== null ? "application/json" : null,
  };
}

test("SELLER_RETEST_REQUESTS 全件: L1 無払いと L0 probe の method・URL・本文・content-type が一致", () => {
  const postWithBody = SELLER_RETEST_REQUESTS.find((r) => r.method === "POST" && r.body)!;
  const postNoBody = { ...postWithBody, id: "parity-post-no-body", body: undefined as string | undefined };
  delete postNoBody.body;
  for (const req of [...SELLER_RETEST_REQUESTS, postNoBody]) {
    const l1 = l1UnpaidFetchShape(req, PAYER);
    const l0 = l0ProbeFetchShape(req, PAYER);
    assert.deepEqual(
      l0,
      l1,
      `id=${req.id} method=${req.method} sendDeclaredQuery=${String(req.sendDeclaredQuery)}`,
    );
  }
});