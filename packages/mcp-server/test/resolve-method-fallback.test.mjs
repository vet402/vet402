// 2026-12-16: /resolve?method=POST が、GET でしか載っていない URL に method_fallback（GET の行）を返しても、
// pay_if_trusted は GET の行の判定で POST を払わない。トップレベルの resource が無いので今までどおり
// resource_unresolved_host_known で止まる（GET の id の判定は引かない・署名器に触らない）。
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { payIfTrusted } from "../dist/pay-if-trusted.js";
import { allowDecisionBody } from "./helpers/decision.mjs";

const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const PAYEE = "0x79DC34E41B2b591078d3dE222C43EcaaBD52FcCB";
const URL_ = "https://agents.seller.example/api/pay/x402";
const GET_ID = sha(`GET ${URL_}`);
const POST_ID = sha(`POST ${URL_}`);
const ACCEPT = { scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYEE, extra: { assetTransferMethod: "eip3009", name: "USD Coin", version: "2" } };
const b64 = (o) => btoa(JSON.stringify(o));

function world() {
  const calls = [];
  const signs = [];
  const signer = { address: "0xDB62BD202914609830fA656F87996b91be3Aa673", signTypedData: async () => (signs.push(1), `0x${"ab".repeat(32)}1b`) };
  const json = (status, body, headers = new Map()) => ({ ok: status < 400, status, json: async () => body, headers });
  const getRow = { endpoint_id: "e", resource_id: GET_ID, canonical_url: URL_, method: "GET" };
  const fetch = async (u, init) => {
    const url = new URL(String(u));
    calls.push(String(u));
    if (url.pathname.endsWith("/resolve")) {
      const m = (url.searchParams.get("method") ?? "GET").toUpperCase();
      if (m === "GET") return json(200, { query: { kind: "url", value: URL_ }, resource: getRow, endpoints: [getRow] });
      return json(200, {
        query: { kind: "url", value: URL_ },
        endpoints: [getRow],
        method_fallback: { matched_method: "GET", requested_method: m, resource: getRow },
      });
    }
    const dm = /\/resources\/([0-9a-f]{64})\/decision/.exec(url.pathname);
    if (dm) {
      if (dm[1] === GET_ID) return json(200, allowDecisionBody(ACCEPT));
      return json(404, { error: "not_found", host_known: true, host_sellers: 1 });
    }
    if (url.pathname.includes("/payees/")) return json(200, { recommendation: "ALLOW", score: 90, degraded: false, signalsUnavailable: [] });
    if (url.pathname.includes("/payments/x402")) return json(200, {});
    const h = init?.headers ?? {};
    if (!h["PAYMENT-SIGNATURE"]) return json(402, {}, new Map([["payment-required", b64({ x402Version: 2, accepts: [ACCEPT] })]]));
    return json(200, { data: "ok" }, new Map([["PAYMENT-RESPONSE", b64({ success: true, transaction: "0xtx", network: ACCEPT.network })]]));
  };
  return { fetch, calls, signer, signs };
}

test("method_fallback（GET の行）があっても POST は払わない（resource_unresolved_host_known）・GET の判定を引かない", async () => {
  const w = world();
  const r = await payIfTrusted({ resourceId: POST_ID, resource: URL_, method: "POST", payee: PAYEE, amountUsd: 0.01, maxPerTxUsd: 1, signer: w.signer, fetch: w.fetch });
  assert.equal(r.decision, "REFUSE", JSON.stringify(r));
  assert.ok(r.refuse_reasons.includes("resource_unresolved_host_known"), String(r.refuse_reasons));
  assert.deepEqual(w.signs, [], "署名器に触っていない");
  assert.ok(!w.calls.some((c) => c.includes(`/resources/${GET_ID}/decision`)), "GET の行の判定を引いていない");
  assert.ok(w.calls.some((c) => c.includes(`/resources/${POST_ID}/decision`)), "POST の id で判定を引いた");
});
