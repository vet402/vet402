// 2026-12-16: /resolve?method=POST が、GET でしか載っていない URL に method_fallback（GET の行）を返しても、
// SDK は GET の行の判定で POST を払わない。トップレベルの resource が無いので今までどおり
// resource_unresolved_host_known で止まる（GET の id の判定は引かない・署名しない）。
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { pay } from "../dist/index.js";

const PAYTO = "0x2222222222222222222222222222222222222222";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const URL_ = "https://agents.seller.example/api/pay/x402";
const idOf = (m) => createHash("sha256").update(`${m} ${URL_}`).digest("hex");
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const challenge = b64({ x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:8453", amount: "1000000", asset: USDC, payTo: PAYTO }] });

test("method_fallback（GET の行）があっても POST は払わない（resource_unresolved_host_known）", async () => {
  const asked = [];
  const signed = [];
  const getRow = { endpoint_id: "e", resource_id: idOf("GET"), canonical_url: URL_, method: "GET" };
  const stubFetch = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    const h = new Headers(init.headers);
    const paid = h.has("payment-signature") || h.has("x-payment");
    if (url.includes("/resolve")) {
      const m = (new URL(url).searchParams.get("method") ?? "GET").toUpperCase();
      return Response.json(
        m === "GET"
          ? { query: { kind: "url", value: URL_ }, resource: getRow, endpoints: [getRow] }
          : { query: { kind: "url", value: URL_ }, endpoints: [getRow], method_fallback: { matched_method: "GET", requested_method: m, resource: getRow } },
      );
    }
    if (url.includes("/decision")) {
      const isGet = url.includes(idOf("GET"));
      asked.push(isGet ? "GET" : "POST");
      if (isGet) {
        return Response.json({
          recommendation: "ALLOW",
          reason_codes: ["l0_pass", "l1_delivered"],
          degraded: false,
          facts: {},
          evidence: [],
          rules_version: "stub",
          scoredAt: new Date().toISOString(),
        });
      }
      return Response.json({ error: "not_found", host_known: true, host_sellers: 1 }, { status: 404 });
    }
    if (url.includes("/payees/")) return Response.json({ recommendation: "ALLOW", score: 80, degraded: false, signalsUnavailable: [] });
    if (url.includes("/payments/x402")) return new Response("{}");
    if (!paid) return new Response(null, { status: 402, headers: { "payment-required": challenge } });
    return new Response("{}", { status: 200, headers: { "payment-response": b64({ success: true, transaction: "0x" + "cd".repeat(32) }) } });
  };
  const account = {
    address: "0x3333333333333333333333333333333333333333",
    signTypedData: async () => (signed.push(1), "0x" + "00".repeat(65)),
  };
  const r = await pay(URL_, { method: "POST", body: "{}" }, { account, fetch: stubFetch, allowUnknown: true, apiKey: "stub" });
  assert.equal(r.status, "refused", JSON.stringify(r));
  assert.ok(r.reasonCodes.includes("resource_unresolved_host_known"), String(r.reasonCodes));
  assert.equal(signed.length, 0);
  assert.deepEqual(asked, ["POST"], "GET の行の判定を引いていない");
});
