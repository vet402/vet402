// safePay end to end over real HTTP on 127.0.0.1: a fake vet402 API and two fake x402 sellers in one local
// server. Seller A is BLOCKed by vet402, seller B serves the same input shape and delivers. The payer key is
// generated for this test, the seller checks the EIP-3009 signature it receives, and no chain is touched.
import http from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { verifyTypedData } from "viem";
import { safePay, verifySafePayReceipt } from "../dist/index.js";
import { SDK_VERSION } from "../dist/user-agent.js";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SHAPE = "1".repeat(64);
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64");
const SELLERS = {
  "https://seller-a.test/v1/quote": { path: "/seller-a/v1/quote", payTo: "0x000000000000000000000000000000000000a11a", amount: "20000", verdict: "BLOCK" },
  "https://seller-b.test/v1/quote": { path: "/seller-b/v1/quote", payTo: "0x000000000000000000000000000000000000b22b", amount: "10000", verdict: "ALLOW" },
};
const A = "https://seller-a.test/v1/quote";
const B = "https://seller-b.test/v1/quote";
const now = () => new Date().toISOString();

test("E2E BLOCK, then the same-use alternative delivers, with a verifiable buyer receipt", async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const log = { uas: [], paidSellers: [], badSignatures: 0 };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname.startsWith("/api/v1/")) {
      log.uas.push(req.headers["user-agent"]);
      res.setHeader("content-type", "application/json");
      if (u.pathname === "/api/v1/resolve") {
        const q = u.searchParams.get("q");
        const id = createHash("sha256").update(`${u.searchParams.get("method") ?? "GET"} ${q}`).digest("hex");
        return res.end(JSON.stringify({ resource: { resource_id: id, payee_id: `eip155:8453:${SELLERS[q].payTo}` } }));
      }
      if (u.pathname.endsWith("/decision")) {
        const target = u.searchParams.get("url");
        const s = SELLERS[target];
        return res.end(JSON.stringify({
          subject: { type: "resource", id: "a".repeat(64) }, role: "payer", recommendation: s.verdict,
          reason_codes: s.verdict === "BLOCK" ? ["l1_not_delivered"] : ["l0_pass"],
          facts: { l0: { status: "pass" }, l1: { n_delivered: 3, n_attempts: 3 }, l2: { status: "undeclared" } },
          evidence: [], degraded: false, policy: "allow_only", rules_version: "e2e",
          scoredAt: now(), cacheExpiresAt: new Date(Date.now() + 300_000).toISOString(),
          verified_terms: { pay_to: s.payTo, asset: USDC, amount: s.amount, network: "eip155:8453", scheme: "exact", decimals: 6, protocol: "x402", purchase_id: null, verified_at: now() },
          inputShapeHash: SHAPE,
          alternatives: target === A
            ? [{ host: "seller-b.test", resourceUrl: B, network: "eip155:8453", deliveredCount: 9, lastDeliveredAt: now(), inputShapeHash: SHAPE }]
            : [],
        }));
      }
      return res.end("{}");
    }
    const entry = Object.entries(SELLERS).find(([, s]) => s.path === u.pathname);
    if (!entry) {
      res.statusCode = 404;
      return res.end();
    }
    const [url, s] = entry;
    const sig = req.headers["payment-signature"];
    if (!sig) {
      res.statusCode = 402;
      res.setHeader("payment-required", b64({
        x402Version: 2,
        resource: { url, mimeType: "application/json" },
        accepts: [{
          scheme: "exact", network: "eip155:8453", asset: USDC, amount: s.amount, payTo: s.payTo, maxTimeoutSeconds: 60,
          extra: { name: "USD Coin", version: "2" },
          outputSchema: { output: { type: "object", required: ["price"], properties: { price: { type: "number" } } } },
        }],
      }));
      return res.end("{}");
    }
    // The seller checks the payment it was handed was signed by the payer, for its own payTo and price.
    const payment = JSON.parse(Buffer.from(sig, "base64").toString("utf8"));
    const auth = payment.payload.authorization;
    const ok = await verifyTypedData({
      address: auth.from,
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC },
      types: { TransferWithAuthorization: [
        { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
      ] },
      primaryType: "TransferWithAuthorization",
      message: { ...auth, value: BigInt(auth.value), validAfter: BigInt(auth.validAfter), validBefore: BigInt(auth.validBefore) },
      signature: payment.payload.signature,
    });
    if (!ok || auth.from.toLowerCase() !== account.address.toLowerCase() || auth.to.toLowerCase() !== s.payTo || auth.value !== s.amount) {
      log.badSignatures += 1;
      res.statusCode = 400;
      return res.end("bad payment");
    }
    log.paidSellers.push(url);
    res.setHeader("content-type", "application/json");
    res.setHeader("payment-response", b64({ success: true, transaction: `0x${"e2".repeat(32)}`, network: "eip155:8453", payer: account.address }));
    res.end(JSON.stringify({ price: 101.5, seller: url }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const viaLocal = (input, init) => {
    const u = String(input instanceof Request ? input.url : input);
    for (const [url, s] of Object.entries(SELLERS)) if (u === url) return fetch(`${base}${s.path}`, init);
    return fetch(input, init);
  };
  try {
    const r = await safePay(A, undefined, { account, fetch: viaLocal, apiUrl: `${base}/api/v1`, maxUsd: 0.05 });
    assert.equal(r.status, "paid");
    assert.deepEqual(r.attempts.map((a) => [a.url, a.recommendation, a.outcome]), [[A, "BLOCK", "refused"], [B, "ALLOW", "paid"]]);
    assert.equal(r.finalUrl, B);
    assert.deepEqual(log.paidSellers, [B]);
    assert.equal(log.badSignatures, 0);
    assert.equal(r.spentUsd, 0.01);
    assert.deepEqual(r.delivery, { delivered: true, shapeMatches: true, reason: "ok" });
    assert.deepEqual(await r.response.json(), { price: 101.5, seller: B });
    const v = await verifySafePayReceipt(r.receipt);
    assert.deepEqual(v, { valid: true, method: "ecdsa", reason: "ok" });
    assert.ok(log.uas.length >= 4);
    for (const ua of log.uas) assert.equal(ua, `vet402-sdk/${SDK_VERSION} safePay`);
    console.log(
      `E2E safePay: ${A} ${r.attempts[0].recommendation} -> ${r.finalUrl} ${r.status} $${r.spentUsd} delivered=${r.delivery.delivered} shapeMatches=${r.delivery.shapeMatches} receipt=${v.method}:${v.reason} ua="${log.uas[0]}"`,
    );
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});
