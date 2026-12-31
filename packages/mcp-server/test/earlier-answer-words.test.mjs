import { testMkdtemp, trackMkdtemp } from "./helpers/mkdtemp-track.mjs";
// One earlier payment, one text: the summary names the state of that payment, whichever path stopped the call.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { paymentStateFromEarlierReport } from "../dist/earlier-payment.js";
import { callMcpTool } from "./helpers/call-mcp-tool.mjs";
import { okAccept, PAYEE, PAYER_ADDR, RESOURCE_ID } from "../../sdk/test/_spend-ledger-pay-harness.mjs";

const KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64");
const URL_ = "https://words.example/x";
const TOOLS = { safe_pay: { url: URL_, maxUsd: 0.06 }, pay_if_trusted: { resourceId: RESOURCE_ID, resource: URL_, payee: PAYEE, amountUsd: 0.06 } };
const SAVED = "/tmp/vet402-saved-answer.bin";
const STATES = {
  "the seller gave no answer": { fields: { delivered: false, answerPending: false }, code: false, next: /Do not pay for this request again\. Ask the seller for the answer or a refund/, not: /did not reach you|allow_repeat_payment/ },
  "the answer did not reach the caller": { fields: { delivered: true, answerPending: true }, code: true, next: /To buy it again, pass allow_repeat_payment: true\. The money moved and that earlier call already paid for this request, so do that only when the user wants to buy it again\./, not: /Do not pay for this request again|saved at/ },
  "the answer did not reach the caller and was saved": { fields: { delivered: true, answerPending: true, answerSavedPath: SAVED }, code: true, next: new RegExp(`The answer is saved at ${SAVED}\\. To buy it again`), not: /Do not pay for this request again/ },
};

const LIMITS = { none: {}, payment: { VOUCH_MAX_PER_TX_USD: "0.05" }, session: { VOUCH_SESSION_MAX_USD: "0.05" } };

async function startSeller(dir) {
  execSync(`openssl req -x509 -newkey rsa:2048 -keyout "${dir}/key.pem" -out "${dir}/cert.pem" -days 1 -nodes -subj /CN=localhost`, { stdio: "ignore" });
  let base = "";
  let paid = 0;
  const server = createServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) }, (req, res) => {
    if (!req.headers["payment-signature"]) {
      res.writeHead(402, { "payment-required": b64({ x402Version: 2, resource: { url: base }, accepts: [{ ...okAccept, amount: "60000" }] }) });
      return res.end("");
    }
    paid += 1;
    res.writeHead(200, { "payment-response": b64({ success: true, transaction: `0x${"11".repeat(32)}`, network: "eip155:8453", payer: PAYER_ADDR }) });
    return res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `https://127.0.0.1:${server.address().port}/seller`;
  return { base, paid: () => paid, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) };
}

for (const [tool, args] of Object.entries(TOOLS)) {
  test(`${tool}: the text for an earlier payment is the same with and without a limit that stops the call`, async () => {
    const dir = testMkdtemp("vet402-words-");
    const rules = join(dir, "rules.json");
    writeFileSync(rules, JSON.stringify({ version: 1, rules: { maxPerDayUsd: 50, maxPerTxUsd: 50, requireAllow: false } }), { mode: 0o600 });
    const seller = await startSeller(dir);
    const env = { VET402_SPEND_DIR: dir, VET402_SPEND_RULES: rules, VET402_APPROVAL_LINK: "off", VOUCH_PAYER_PRIVATE_KEY: KEY, VOUCH_MAX_PER_TX_USD: "5", VOUCH_TEST_CANONICAL_SELLER_URL: seller.base };
    try {
      const first = await callMcpTool(tool, args, env, { payFlow: true });
      assert.equal(seller.paid(), 1, JSON.stringify(first.payload));
      const ledger = join(dir, "ledger-v1.json");
      const kept = JSON.parse(readFileSync(ledger, "utf8"));
      for (const [name, state] of Object.entries(STATES)) {
        const told = [];
        for (const [limit, over] of Object.entries(LIMITS)) {
          const row = { ...kept.rows[0], ...state.fields };
          writeFileSync(ledger, JSON.stringify({ ...kept, rows: [row] }), { mode: 0o600 });
          const out = await callMcpTool(tool, args, { ...env, ...over }, { payFlow: true });
          const at = `${name}, limit ${limit}: ${out.payload.summary}`;
          assert.deepEqual([seller.paid(), out.payload.payment_state], [1, "paid"], at);
          assert.match(out.payload.summary, /The money moved/, at);
          assert.match(out.payload.summary, /This call signed nothing\./, at);
          assert.match(out.payload.summary, /already paid/, at);
          assert.match(out.payload.summary, state.next, at);
          assert.doesNotMatch(out.payload.summary, state.not, at);
          if (limit === "none") assert.equal(JSON.stringify(out.payload.reason_codes ?? out.payload.refuse_reasons).includes("answer_not_delivered"), state.code, at);
          told.push(/An earlier call .*?(refund, with the transaction and the nonce\.|wants to buy it again\.)/.exec(out.payload.summary)?.[0]);
        }
        assert.ok(told[0], name);
        assert.deepEqual(told, [told[0], told[0], told[0]], name);
      }
    } finally {
      await seller.close();
    }
  });
}

test("the record alone names the state, and so do the reason codes alone", () => {
  const report = (over) => paymentStateFromEarlierReport({ paymentState: "paid", previousPayment: null, unreadable: false, ...over }, URL_).summary;
  const { next } = STATES["the answer did not reach the caller"];
  assert.match(report({ previousPayment: { answerPending: true } }), next);
  assert.match(report({ reasonCodes: ["previous_payment_settled", "journal_authorization_used:answer_not_delivered"] }), next);
  assert.match(report({ previousPayment: { answerPending: false }, reasonCodes: ["previous_payment_settled"] }), STATES["the seller gave no answer"].next);
});
