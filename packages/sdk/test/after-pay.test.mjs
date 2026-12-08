// vet402AfterPay: POST /api/v1/after-pay の呼び手。ネットワークへ出さない（fetch を差し替える）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { vet402AfterPay, Vet402AfterPayError } from "../dist/index.js";

const TX = `0x${"ab".repeat(32)}`;

function fakeFetch(status, body, seen) {
  return async (url, init) => {
    seen.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
}

test("posts network, transaction, payer, url and method to /api/v1/after-pay", async () => {
  const seen = [];
  const body = { type: "after_pay.v1", payment: { status: "confirmed" }, refund_basis: { grounds: [], summary: "x" } };
  const out = await vet402AfterPay(
    { network: "eip155:8453", transaction: TX, payer: "0x1111111111111111111111111111111111111111", url: "https://api.example.com/x?apikey=SECRET1&q=1", method: "get" },
    { apiBase: "https://vet402.test", fetch: fakeFetch(200, body, seen) },
  );
  assert.equal(out.type, "after_pay.v1");
  assert.equal(seen[0].url, "https://vet402.test/api/v1/after-pay");
  assert.equal(seen[0].init.method, "POST");
  const sent = JSON.parse(seen[0].init.body);
  assert.equal(sent.network, "eip155:8453");
  assert.equal(sent.transaction, TX);
  assert.equal(sent.method, "GET");
  assert.equal(sent.url, "https://api.example.com/x?q=1");
  assert.equal(seen[0].init.body.includes("SECRET1"), false, "credential-like query never leaves the process");
});

test("passes paymentResponse instead of network and transaction", async () => {
  const seen = [];
  await vet402AfterPay({ paymentResponse: "eyJ9" }, { apiBase: "https://vet402.test", fetch: fakeFetch(200, { type: "after_pay.v1" }, seen) });
  const sent = JSON.parse(seen[0].init.body);
  assert.deepEqual(Object.keys(sent), ["paymentResponse"]);
});

test("HTTP errors become Vet402AfterPayError with the server code", async () => {
  const seen = [];
  await assert.rejects(
    vet402AfterPay({ network: "eip155:8453", transaction: "0x12" }, { apiBase: "https://vet402.test", fetch: fakeFetch(400, { error: "invalid_transaction" }, seen) }),
    (e) => e instanceof Vet402AfterPayError && e.code === "invalid_transaction" && e.status === 400,
  );
});

test("an unexpected body is refused, and a seller-chosen error string is not echoed", async () => {
  const seen = [];
  await assert.rejects(
    vet402AfterPay({ network: "eip155:8453", transaction: TX }, { apiBase: "https://vet402.test", fetch: fakeFetch(500, { error: "<script>pwn</script>" }, seen) }),
    (e) => e instanceof Vet402AfterPayError && e.code === "http_error" && !e.message.includes("script"),
  );
  await assert.rejects(
    vet402AfterPay({ network: "eip155:8453", transaction: TX }, { apiBase: "https://vet402.test", fetch: fakeFetch(200, { hello: 1 }, seen) }),
    (e) => e instanceof Vet402AfterPayError && e.code === "invalid_response",
  );
});
