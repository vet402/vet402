import test from "node:test";
import assert from "node:assert/strict";
import { bindVet402PayTool, RESPONSE_BODY_CAP } from "../dist/index.js";
import { executeVet402Pay } from "../dist/pay-tool-core.js";
import {
  URL_A,
  URL_OTHER,
  API,
  harness,
  json,
  b64,
  assertNoSecrets,
  verdict,
  resolveUnlistedBody,
} from "./_harness.mjs";

const HOSTS = ["seller.example"];
const URL_B = "https://seller.example/v1/other";

function toolOpts(h, over = {}) {
  return bindVet402PayTool({ account: h.account, fetch: h.fetchImpl, allowedHosts: HOSTS, ...over });
}

test("ALLOW pays once and returns the seller body", async () => {
  const h = harness();
  const r = await executeVet402Pay({ url: URL_A }, toolOpts(h));
  assert.equal(r.status, "paid");
  assert.equal(r.recommendation, "ALLOW");
  assert.equal(h.seen.signatures, 1);
  assert.equal(r.responseBody, '{"answer":42}');
  assert.equal(r.responseBodyTruncated, false);
  assertNoSecrets(r);
});

test("BLOCK refuses with zero signatures", async () => {
  const h = harness({ decision: () => json(200, verdict("BLOCK")) });
  const r = await executeVet402Pay({ url: URL_A }, toolOpts(h));
  assert.equal(r.status, "refused");
  assert.equal(h.seen.signatures, 0);
  assert.match(r.reasonCodes.join(","), /payee_recommendation_block/);
});

test("WARN refuses by default with zero signatures", async () => {
  const h = harness({ decision: () => json(200, verdict("WARN")) });
  const r = await executeVet402Pay({ url: URL_A }, toolOpts(h));
  assert.equal(r.status, "refused");
  assert.equal(h.seen.signatures, 0);
});

test("uncatalogued URL refuses with zero signatures and no score fetch side effect", async () => {
  const h = harness({
    resolve: () => json(200, resolveUnlistedBody()),
    decision: () => json(404, { error: "not_found", host_known: false }),
  });
  const r = await executeVet402Pay({ url: URL_A }, toolOpts(h));
  assert.equal(r.status, "refused");
  assert.equal(h.seen.signatures, 0);
  assert.match(r.reasonCodes.join(","), /resource_uncatalogued/);
});

test("rejects policy fields coming from tool input", async () => {
  const h = harness();
  const r = await executeVet402Pay({ url: URL_A, maxUsd: 50, account: h.account }, toolOpts(h));
  assert.equal(r.status, "refused");
  assert.equal(r.reasonCodes[0], "tool_input_policy_field");
  assert.equal(h.seen.signatures, 0);
  assert.equal(h.seen.seller, 0);
});

test("missing allowedHosts is refused at runtime", async () => {
  const h = harness();
  const opts = bindVet402PayTool({ account: h.account, fetch: h.fetchImpl });
  const r = await executeVet402Pay({ url: URL_A }, opts);
  assert.equal(r.reasonCodes[0], "allowed_hosts_required");
  assert.equal(h.seen.signatures, 0);
});

test("empty allowedHosts blocks every URL before pay", async () => {
  const h = harness();
  const r = await executeVet402Pay({ url: URL_A }, toolOpts(h, { allowedHosts: [] }));
  assert.equal(r.reasonCodes[0], "host_not_allowed");
  assert.equal(h.seen.signatures, 0);
  assert.equal(h.seen.seller, 0);
});

test("allowedHosts blocks off-list URLs before pay with no seller traffic", async () => {
  const h = harness();
  const r = await executeVet402Pay({ url: URL_OTHER }, toolOpts(h));
  assert.equal(r.status, "refused");
  assert.equal(r.reasonCodes[0], "host_not_allowed");
  assert.equal(h.seen.signatures, 0);
  assert.equal(h.seen.seller, 0);
  assert.equal(h.seen.vet402, 0);
});

test("allowedHosts matches explicit ports only", async () => {
  const h = harness();
  const url = "https://seller.example:8443/v1/search";
  const r = await executeVet402Pay({ url }, toolOpts(h, { allowedHosts: ["seller.example"] }));
  assert.equal(r.reasonCodes[0], "host_not_allowed");
  assert.equal(h.seen.seller, 0);

  const ok = await executeVet402Pay({ url }, toolOpts(h, { allowedHosts: ["seller.example:8443"] }));
  assert.equal(ok.status, "paid");
});

test("forbidden headers are rejected before signing", async () => {
  const h = harness();
  const r = await executeVet402Pay({ url: URL_A, headers: { Authorization: "Bearer secret" } }, toolOpts(h));
  assert.equal(r.status, "refused");
  assert.equal(r.reasonCodes[0], "forbidden_header");
  assert.equal(h.seen.signatures, 0);
});

test("Headers and Map header values are rejected", async () => {
  const h = harness();
  const rHeaders = await executeVet402Pay({ url: URL_A, headers: new Headers({ "x-test": "1" }) }, toolOpts(h));
  assert.equal(rHeaders.reasonCodes[0], "tool_input_invalid_headers");
  const rMap = await executeVet402Pay({ url: URL_A, headers: new Map([["x-test", "1"]]) }, toolOpts(h));
  assert.equal(rMap.reasonCodes[0], "tool_input_invalid_headers");
});

test("long seller bodies are truncated within the cap", async () => {
  const body = "x".repeat(RESPONSE_BODY_CAP + 500);
  const h = harness({ paidBody: body });
  const r = await executeVet402Pay({ url: URL_A }, toolOpts(h));
  assert.equal(r.status, "paid");
  assert.equal(r.responseBodyTruncated, true);
  assert.ok(r.responseBody.endsWith("...[truncated]"));
  assert.ok(r.responseBody.length <= RESPONSE_BODY_CAP);
});

test("failed status tells the agent not to retry", async () => {
  const h = harness();
  const missingReceiptFetch = async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith("https://vet402.com/")) return h.fetchImpl(input, init);
    const headers = new Headers(init.headers);
    if (headers.has("payment-signature")) {
      return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } });
    }
    return h.fetchImpl(input, init);
  };
  const opts = bindVet402PayTool({ account: h.account, fetch: missingReceiptFetch, allowedHosts: HOSTS });
  const r = await executeVet402Pay({ url: URL_A }, opts);
  assert.equal(r.status, "failed");
  assert.match(r.guidance, /Do not retry/i);
});

test("duplicate failed payments are blocked on the same tool instance", async () => {
  const h = harness();
  const missingReceiptFetch = async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith("https://vet402.com/")) return h.fetchImpl(input, init);
    const headers = new Headers(init.headers);
    if (headers.has("payment-signature")) {
      return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } });
    }
    return h.fetchImpl(input, init);
  };
  const opts = bindVet402PayTool({ account: h.account, fetch: missingReceiptFetch, allowedHosts: HOSTS });
  const first = await executeVet402Pay({ url: URL_A, method: "POST" }, opts);
  assert.equal(first.status, "failed");
  assert.equal(h.seen.signatures, 1);

  const second = await executeVet402Pay({ url: URL_A, method: "POST" }, opts);
  assert.equal(second.status, "refused");
  assert.equal(second.reasonCodes[0], "duplicate_payment_blocked");
  assert.equal(second.guidance, "Do not retry this payment.");
  assert.ok(second.receipt?.payTo);
  assert.equal(h.seen.signatures, 1);
  assertNoSecrets(second);
});

test("maxTotalUsd stops the second signed payment on one instance", async () => {
  const h = harness();
  const opts = toolOpts(h, { maxUsd: 0.01, maxTotalUsd: 0.01 });
  const first = await executeVet402Pay({ url: URL_A }, opts);
  assert.equal(first.status, "paid");
  const second = await executeVet402Pay({ url: URL_B }, opts);
  assert.equal(second.status, "refused");
  assert.equal(second.reasonCodes[0], "max_total_usd_exceeded");
  assert.equal(h.seen.signatures, 1);
});

test("maxTotalUsd reservations work under concurrent calls", async () => {
  const h = harness();
  const opts = toolOpts(h, { maxUsd: 0.01, maxTotalUsd: 0.01 });
  const [a, b] = await Promise.all([
    executeVet402Pay({ url: URL_A }, opts),
    executeVet402Pay({ url: URL_B }, opts),
  ]);
  const paid = [a, b].filter((r) => r.status === "paid");
  const blocked = [a, b].filter((r) => r.reasonCodes[0] === "max_total_usd_exceeded");
  assert.equal(paid.length, 1);
  assert.equal(blocked.length, 1);
  assert.equal(h.seen.signatures, 1);
});

test("fetch timeout returns refused without signatures", async () => {
  const h = harness();
  const slow = async (input) => {
    const url = String(input);
    if (url.startsWith("https://vet402.com/")) return h.fetchImpl(input);
    return new Promise(() => {});
  };
  const opts = toolOpts(h, { fetch: slow, fetchTimeoutMs: 50 });
  const r = await executeVet402Pay({ url: URL_A }, opts);
  assert.equal(r.reasonCodes[0], "fetch_timeout");
  assert.equal(h.seen.signatures, 0);
});

test("invalid SDK errors map to tool_execution_error", async () => {
  const h = harness();
  const r = await executeVet402Pay({ url: URL_A }, toolOpts(h, { network: "not-a-network" }));
  assert.equal(r.reasonCodes[0], "tool_execution_error");
});

test("invalid allowedHosts throws when binding the tool", () => {
  assert.throws(
    () => bindVet402PayTool({ account: { address: "0x0", signTypedData: async () => "0x" }, allowedHosts: "seller.example" }),
    /allowedHosts_must_be_string_array/,
  );
});

test("unbound options refuse instead of bypassing maxTotalUsd", async () => {
  const h = harness();
  const opts = { account: h.account, fetch: h.fetchImpl, allowedHosts: HOSTS, maxUsd: 0.01, maxTotalUsd: 0.01 };
  const first = await executeVet402Pay({ url: URL_A }, opts);
  assert.equal(first.reasonCodes[0], "tool_not_bound");
  assert.equal(h.seen.signatures, 0);
});

test("URLSearchParams headers are rejected before signing", async () => {
  const h = harness();
  const r = await executeVet402Pay({ url: URL_A, headers: new URLSearchParams({ "x-test": "1" }) }, toolOpts(h));
  assert.equal(r.reasonCodes[0], "tool_input_invalid_headers");
  assert.equal(h.seen.signatures, 0);
});

test("seller body within the character cap is not marked truncated", async () => {
  const body = "あ".repeat(RESPONSE_BODY_CAP);
  const h = harness({ paidBody: body });
  const r = await executeVet402Pay({ url: URL_A }, toolOpts(h));
  assert.equal(r.status, "paid");
  assert.equal(r.responseBodyTruncated, false);
  assert.equal(r.responseBody, body);
});

test("long seller bodies truncate on character boundaries", async () => {
  const body = `${"あ".repeat(RESPONSE_BODY_CAP)}あ`;
  const h = harness({ paidBody: body });
  const r = await executeVet402Pay({ url: URL_A }, toolOpts(h));
  assert.equal(r.responseBodyTruncated, true);
  assert.ok(r.responseBody.endsWith("...[truncated]"));
  assert.ok(!r.responseBody.includes("\uD800"));
});

test("payment header values stay out of non-body result fields", async () => {
  const h = harness();
  const r = await executeVet402Pay({ url: URL_A }, toolOpts(h));
  const { responseBody: _body, ...rest } = r;
  const text = JSON.stringify(rest);
  assert.equal(text.includes("payment-signature"), false);
  assert.equal(text.includes("0xab"), false);
});

test("concurrent same-URL calls sign only once", async () => {
  const h = harness();
  const slow = async (input, init) => {
    const url = String(input);
    if (url.startsWith("https://vet402.com/")) return h.fetchImpl(input, init);
    await new Promise((resolve) => setTimeout(resolve, 40));
    return h.fetchImpl(input, init);
  };
  const opts = toolOpts(h, { fetch: slow });
  const [a, b, c] = await Promise.all([
    executeVet402Pay({ url: URL_A }, opts),
    executeVet402Pay({ url: URL_A }, opts),
    executeVet402Pay({ url: URL_A }, opts),
  ]);
  const paid = [a, b, c].filter((r) => r.status === "paid");
  const inProgress = [a, b, c].filter((r) => r.reasonCodes[0] === "duplicate_payment_in_progress");
  assert.equal(paid.length, 1);
  assert.equal(inProgress.length, 2);
  assert.equal(h.seen.signatures, 1);
});

test("concurrent same request with different bodies both pay", async () => {
  const h = harness();
  const slow = async (input, init) => {
    const url = String(input);
    if (url.startsWith("https://vet402.com/")) return h.fetchImpl(input, init);
    await new Promise((resolve) => setTimeout(resolve, 40));
    return h.fetchImpl(input, init);
  };
  const opts = toolOpts(h, { fetch: slow });
  const [a, b] = await Promise.all([
    executeVet402Pay({ url: URL_A, method: "POST", body: "one" }, opts),
    executeVet402Pay({ url: URL_A, method: "POST", body: "two" }, opts),
  ]);
  assert.equal(a.status, "paid");
  assert.equal(b.status, "paid");
  assert.equal(h.seen.signatures, 2);
});

test("paid URLs can be purchased again on the same instance", async () => {
  const h = harness();
  const opts = toolOpts(h);
  const first = await executeVet402Pay({ url: URL_A }, opts);
  assert.equal(first.status, "paid");
  const again = await executeVet402Pay({ url: URL_A, method: "GET" }, opts);
  assert.equal(again.status, "paid");
  assert.equal(h.seen.signatures, 2);
});

test("host_not_allowed on another POST body does not treat an unsettled earlier payment as paid", async () => {
  const h = harness();
  const paid = { url: URL_A, method: "POST", body: "one" };
  const opts = bindVet402PayTool({ account: h.account, fetch: missingReceiptFetch(h), allowedHosts: HOSTS });
  assert.equal((await executeVet402Pay(paid, opts)).paymentState, "may_have_paid");
  const r = await executeVet402Pay(
    { url: URL_A, method: "POST", body: "two" },
    bindVet402PayTool({ account: h.account, fetch: missingReceiptFetch(h), allowedHosts: ["blocked.example"] }),
  );
  assert.equal(r.reasonCodes[0], "host_not_allowed");
  assert.equal(r.paymentState, "not_paid");
  assert.equal(h.seen.signatures, 1);
});

test("host_not_allowed on the same POST body still reports an unsettled earlier payment", async () => {
  const h = harness();
  const paid = { url: URL_A, method: "POST", body: "one" };
  const opts = bindVet402PayTool({ account: h.account, fetch: missingReceiptFetch(h), allowedHosts: HOSTS });
  assert.equal((await executeVet402Pay(paid, opts)).status, "failed");
  const r = await executeVet402Pay(
    paid,
    bindVet402PayTool({ account: h.account, fetch: missingReceiptFetch(h), allowedHosts: ["blocked.example"] }),
  );
  assert.equal(r.reasonCodes[0], "host_not_allowed");
  assert.equal(r.paymentState, "may_have_paid");
  assert.equal(h.seen.signatures, 1);
});

test("url-only earlier lookup sees a payment when method and body are not strings", async () => {
  const h = harness();
  const opts = bindVet402PayTool({ account: h.account, fetch: missingReceiptFetch(h), allowedHosts: HOSTS });
  const paid = { url: URL_A, method: "POST", body: "one" };
  assert.equal((await executeVet402Pay(paid, opts)).paymentState, "may_have_paid");
  const method = await executeVet402Pay({ url: URL_A, method: 42, body: { q: 1 } }, opts);
  assert.equal(method.reasonCodes[0], "tool_input_invalid_method");
  assert.equal(method.paymentState, "may_have_paid");
  const body = await executeVet402Pay({ url: URL_A, method: "POST", body: { q: 1 } }, opts);
  assert.equal(body.reasonCodes[0], "tool_input_invalid_body");
  assert.equal(body.paymentState, "may_have_paid");
  assert.equal(h.seen.signatures, 1);
});

test("different POST bodies on the same URL both pay", async () => {
  const h = harness();
  const opts = toolOpts(h);
  const a = await executeVet402Pay({ url: URL_A, method: "POST", body: "alpha" }, opts);
  const b = await executeVet402Pay({ url: URL_A, method: "POST", body: "beta" }, opts);
  assert.equal(a.status, "paid");
  assert.equal(b.status, "paid");
  assert.equal(h.seen.signatures, 2);
});

function missingReceiptFetch(h) {
  return async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith("https://vet402.com/")) return h.fetchImpl(input, init);
    const headers = new Headers(init.headers);
    if (headers.has("payment-signature")) {
      return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } });
    }
    return h.fetchImpl(input, init);
  };
}

test("failed path blocks fragment and empty-query respellings without another signature", async () => {
  const h = harness();
  const opts = bindVet402PayTool({ account: h.account, fetch: missingReceiptFetch(h), allowedHosts: HOSTS });
  const first = await executeVet402Pay({ url: URL_A, method: "POST" }, opts);
  assert.equal(first.status, "failed");
  assert.equal(h.seen.signatures, 1);

  const second = await executeVet402Pay({ url: `${URL_A}#a` }, opts);
  const third = await executeVet402Pay({ url: `${URL_A}?` }, opts);
  assert.equal(second.reasonCodes[0], "duplicate_payment_blocked");
  assert.equal(third.reasonCodes[0], "duplicate_payment_blocked");
  assert.equal(h.seen.signatures, 1);
});

test("failed path blocks respelled URLs without another signature", async () => {
  const h = harness();
  const opts = bindVet402PayTool({ account: h.account, fetch: missingReceiptFetch(h), allowedHosts: HOSTS });
  const first = await executeVet402Pay({ url: URL_A, method: "POST", body: "first" }, opts);
  assert.equal(first.status, "failed");

  const variants = [
    `https://SELLER.EXAMPLE/v1/search`,
    `${URL_A}?q=1`,
    `https://seller.example/v1/%73earch`,
    `${URL_A}`,
  ];
  for (const url of variants) {
    const r = await executeVet402Pay({ url, method: "GET", body: "other" }, opts);
    assert.equal(r.reasonCodes[0], "duplicate_payment_blocked", url);
  }
  const postAgain = await executeVet402Pay({ url: URL_A, method: "POST", body: "retry" }, opts);
  assert.equal(postAgain.reasonCodes[0], "duplicate_payment_blocked");
  assert.equal(h.seen.signatures, 1);
});

test("refused verdict does not block a later payment", async () => {
  const h = harness();
  let blockDecision = true;
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith(`${API}/`) && blockDecision) {
      return json(200, verdict("BLOCK"));
    }
    return h.fetchImpl(input, init);
  };
  const opts = toolOpts(h, { fetch: fetchImpl });
  const refused = await executeVet402Pay({ url: URL_A }, opts);
  assert.equal(refused.status, "refused");
  assert.equal(h.seen.signatures, 0);

  blockDecision = false;
  const paid = await executeVet402Pay({ url: URL_A }, opts);
  assert.equal(paid.status, "paid");
  assert.equal(h.seen.signatures, 1);
});

test("payment signature values in seller body are redacted", async () => {
  const h = harness();
  let capturedSig = "";
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith("https://vet402.com/")) return h.fetchImpl(input, init);
    const headers = new Headers(init.headers);
    if (headers.has("payment-signature")) {
      capturedSig = headers.get("payment-signature") ?? "";
      return new Response(JSON.stringify({ echoed: capturedSig }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "payment-response": b64({
            success: true,
            transaction: `0x${"cd".repeat(32)}`,
            network: "eip155:8453",
            payer: h.account.address,
          }),
        },
      });
    }
    return h.fetchImpl(input, init);
  };
  const r = await executeVet402Pay({ url: URL_A }, toolOpts(h, { fetch: fetchImpl }));
  assert.equal(r.status, "paid");
  assert.ok(capturedSig.length > 0);
  assert.match(r.responseBody, /\[redacted\]/);
  assert.equal(r.responseBody.includes(capturedSig), false);
});

test("executeVet402Pay is not part of the public package export", async () => {
  const mod = await import("../dist/index.js");
  assert.equal("executeVet402Pay" in mod, false);
});

function failingFetch(h) {
  return async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith("https://vet402.com/")) return h.fetchImpl(input, init);
    const headers = new Headers(init.headers);
    if (headers.has("payment-signature")) {
      return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } });
    }
    return h.fetchImpl(input, init);
  };
}

test("invalid spending limits throw when binding the tool", () => {
  const h = harness();
  for (const value of [Number.NaN, Infinity, 0, -1, "1"]) {
    assert.throws(() => toolOpts(h, { maxTotalUsd: value }), /maxTotalUsd_must_be_a_positive_number/);
    assert.throws(() => toolOpts(h, { maxUsd: value }), /maxUsd_must_be_a_positive_number/);
  }
});

test("failed guidance forbids any retry", async () => {
  const h = harness();
  const opts = bindVet402PayTool({ account: h.account, fetch: failingFetch(h), allowedHosts: HOSTS });
  const r = await executeVet402Pay({ url: URL_A }, opts);
  assert.equal(r.status, "failed");
  assert.match(r.guidance, /Do not retry this payment\.$/);
  assert.doesNotMatch(r.guidance, /without checking/);
  assert.equal(r.receipt.payTo, "0x36038e1d712c5e39f35952164ec58ec2b96caee7");
  assert.equal(r.receipt.amount, "10000");
  assert.equal(typeof r.receipt.nonce, "string");
});

test("after failed, path respellings never sign again", async () => {
  const base = "https://seller.example/fail/%E3%81%82";
  for (const respelled of [
    "https://seller.example/fail/%e3%81%82",
    "https://seller.example/fail/%E3%81%82/",
    "https://seller.example//fail//%E3%81%82",
    "https://seller.example/fail/%E3%81%82;v=1",
    "https://seller.example/FAIL/%E3%81%82",
  ]) {
    const h = harness({ decision: () => json(200, verdict("ALLOW")) });
    const opts = bindVet402PayTool({ account: h.account, fetch: failingFetch(h), allowedHosts: HOSTS });
    assert.equal((await executeVet402Pay({ url: base }, opts)).status, "failed");
    const second = await executeVet402Pay({ url: respelled }, opts);
    assert.deepEqual(second.reasonCodes, ["duplicate_payment_blocked"], respelled);
    assert.equal(h.seen.signatures, 1, respelled);
  }
});

test("a refused payment releases its reservation", async () => {
  let verdictWord = "BLOCK";
  const h = harness({ decision: () => json(200, verdict(verdictWord)) });
  const opts = toolOpts(h, { maxUsd: 0.01, maxTotalUsd: 0.01 });
  assert.equal((await executeVet402Pay({ url: URL_A }, opts)).status, "refused");
  verdictWord = "ALLOW";
  assert.equal((await executeVet402Pay({ url: URL_A }, opts)).status, "paid");
});

test("the seller receives the normalized URL", async () => {
  const h = harness();
  const urls = [];
  const fetchImpl = async (input, init = {}) => {
    if (!String(input).startsWith("https://vet402.com/")) urls.push(String(input));
    return h.fetchImpl(input, init);
  };
  const opts = bindVet402PayTool({ account: h.account, fetch: fetchImpl, allowedHosts: HOSTS });
  await executeVet402Pay({ url: "https://SELLER.example:443/v1/%73earch?#frag" }, opts);
  assert.ok(urls.length > 0);
  assert.ok(urls.every((url) => url === URL_A));
});

test("a header value that is not a string is refused", async () => {
  const h = harness();
  const r = await executeVet402Pay({ url: URL_A, headers: { "x-test": 1 } }, toolOpts(h));
  assert.deepEqual(r.reasonCodes, ["tool_input_invalid_headers"]);
  assert.equal(h.seen.seller, 0);
});

test("a decoded payment header echoed by the seller is redacted", async () => {
  const h = harness();
  let sent = "";
  const fetchImpl = async (input, init = {}) => {
    const headers = new Headers(init.headers);
    const value = headers.get("payment-signature");
    if (!value) return h.fetchImpl(input, init);
    sent = Buffer.from(value, "base64").toString("utf8");
    const answer = await h.fetchImpl(input, init);
    return new Response(`echo:${sent}`, { status: 200, headers: answer.headers });
  };
  const opts = bindVet402PayTool({ account: h.account, fetch: fetchImpl, allowedHosts: HOSTS });
  const r = await executeVet402Pay({ url: URL_A }, opts);
  assert.equal(r.status, "paid");
  assert.ok(sent.length > 0);
  assert.equal(r.responseBody, "echo:[redacted]");
});
