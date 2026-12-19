// @vet402/mcp-server — transport contract (node:test, no framework —
// run with `npm test` after `npm run build`).
//
// 2026-08-22 (audit): this package had NO tests at all and no `test` script,
// while shipping a published npm binary (`bin: vet402-mcp`) that an MCP client
// launches with `npx`. Everything below is the minimum a binary that gates
// payments owes: arguments are validated before anything leaves the process,
// failures carry the API's own code, and no request can hang forever.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  attestX402Payment,
  fetchAgentScore,
  fetchDecision,
  fetchPayeeScore,
  fetchWalletScore,
  VouchApiError,
} from "../dist/api-client.js";

const WALLET = "0x1111111111111111111111111111111111111111";
const TX_HASH = `0x${"a".repeat(64)}`;

/** Swap in a fake global fetch for one test, always restoring the real one. */
const CLIENT_ENV_KEYS = ["VOUCH_API_KEY", "VOUCH_API_URL", "VOUCH_TIMEOUT_MS", "VET402_API_KEY"];

async function withFetch(fetchFn, env, body) {
  const realFetch = globalThis.fetch;
  const saved = { ...process.env };
  globalThis.fetch = fetchFn;
  for (const key of CLIENT_ENV_KEYS) delete process.env[key];
  Object.assign(process.env, env);
  try {
    return await body();
  } finally {
    globalThis.fetch = realFetch;
    for (const key of CLIENT_ENV_KEYS) {
      if (key in saved) process.env[key] = saved[key];
      else delete process.env[key];
    }
  }
}

const jsonFetch = (body, status = 200) => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, fetchFn };
};

/** Accepts the connection and never answers — only the abort ends it. */
const hangingFetch = () => {
  const calls = [];
  const fetchFn = (url, init) => {
    calls.push({ url, init });
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason));
    });
  };
  return { calls, fetchFn };
};

const KEY = { VOUCH_API_KEY: "vouch_live_test", VOUCH_API_URL: "https://vet402.test/api/v1" };

// ---------------- input validation ----------------

test("an invalid wallet is rejected before any request leaves the process", async () => {
  const { calls, fetchFn } = jsonFetch({});
  await withFetch(fetchFn, KEY, async () => {
    await assert.rejects(() => fetchPayeeScore("0xnope"), /invalid_wallet_address/);
    await assert.rejects(() => fetchWalletScore("not-a-wallet"), /invalid_wallet_address/);
  });
  assert.equal(calls.length, 0);
});

test("an invalid agent id is rejected before any request", async () => {
  const { calls, fetchFn } = jsonFetch({});
  await withFetch(fetchFn, KEY, async () => {
    await assert.rejects(() => fetchAgentScore("not-a-number"), /invalid_agent_id/);
    await assert.rejects(() => fetchAgentScore("12", "0xnope"), /invalid_wallet_address/);
  });
  assert.equal(calls.length, 0);
});

test("an invalid tx hash is rejected before any attestation is sent", async () => {
  const { calls, fetchFn } = jsonFetch({});
  await withFetch(fetchFn, KEY, async () => {
    await assert.rejects(
      () => attestX402Payment({ wallet: WALLET, txHash: "0xdeadbeef" }),
      /invalid_tx_hash/,
    );
  });
  assert.equal(calls.length, 0);
});

// ---------------- configuration ----------------

// 2026-09-07 (ETHOnline): the API answers `/decision` key-less (10/min per IP,
// commit 3738890), so a judge with only a Graph key must be able to walk
// SKILL.md. VOUCH_API_KEY is optional. Both directions are pinned here:
// unset → no Authorization header at all (not `Bearer undefined`);
// set   → the bearer token, unchanged (the next test).
test("VET402_API_KEY is sent as Bearer and wins over VOUCH_API_KEY", async () => {
  const { calls, fetchFn } = jsonFetch({ recommendation: "ALLOW", reason_codes: [], facts: {}, evidence: [], rules_version: "t", degraded: false });
  await withFetch(fetchFn, { ...KEY, VET402_API_KEY: "preferred-test-key" }, async () => {
    await fetchDecision("a".repeat(64));
  });
  assert.equal(calls[0].init.headers.Authorization, "Bearer preferred-test-key");
});

test("VOUCH_API_KEY is used when VET402_API_KEY is unset", async () => {
  const { calls, fetchFn } = jsonFetch({ recommendation: "ALLOW", reason_codes: [], facts: {}, evidence: [], rules_version: "t", degraded: false });
  await withFetch(fetchFn, KEY, async () => {
    await fetchDecision("a".repeat(64));
  });
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY.VOUCH_API_KEY}`);
});

test("VOUCH_API_KEY is used when VET402_API_KEY is empty string", async () => {
  const { calls, fetchFn } = jsonFetch({ recommendation: "ALLOW", reason_codes: [], facts: {}, evidence: [], rules_version: "t", degraded: false });
  await withFetch(fetchFn, { ...KEY, VET402_API_KEY: "" }, async () => {
    await fetchDecision("a".repeat(64));
  });
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY.VOUCH_API_KEY}`);
});

test("no VOUCH_API_KEY: the request goes out with no Authorization header at all", async () => {
  const { calls, fetchFn } = jsonFetch({ recommendation: "ALLOW", reason_codes: [], facts: {}, evidence: [], rules_version: "t", degraded: false });
  await withFetch(fetchFn, { VOUCH_API_URL: KEY.VOUCH_API_URL }, async () => {
    delete process.env.VOUCH_API_KEY;
    const r = await fetchDecision("a".repeat(64));
    assert.equal(r.recommendation, "ALLOW");
  });
  const headers = calls[0].init.headers;
  assert.equal("Authorization" in headers, false, `Authorization leaked: ${JSON.stringify(headers)}`);
  assert.equal(JSON.stringify(headers).includes("undefined"), false, JSON.stringify(headers));
});

test("no VOUCH_API_KEY on a key-requiring route: the server's own 401 word comes back, nothing invented", async () => {
  const { fetchFn } = jsonFetch({ error: "missing_api_key" }, 401);
  await withFetch(fetchFn, { VOUCH_API_URL: KEY.VOUCH_API_URL }, async () => {
    delete process.env.VOUCH_API_KEY;
    await assert.rejects(() => fetchPayeeScore(WALLET), (err) => {
      assert.ok(err instanceof VouchApiError);
      assert.equal(err.message, "missing_api_key");
      return true;
    });
  });
});

test("a key-less /decision over the per-IP window throws the server's `rate_limited`", async () => {
  const { fetchFn } = jsonFetch({ error: "rate_limited" }, 429);
  await withFetch(fetchFn, { VOUCH_API_URL: KEY.VOUCH_API_URL }, async () => {
    delete process.env.VOUCH_API_KEY;
    await assert.rejects(() => fetchDecision("a".repeat(64)), (err) => {
      assert.ok(err instanceof VouchApiError);
      assert.equal(err.message, "rate_limited");
      return true;
    });
  });
});

test("the bearer token and payee path are what actually go on the wire", async () => {
  const { calls, fetchFn } = jsonFetch({ payee: WALLET, recommendation: "ALLOW" });
  await withFetch(fetchFn, KEY, () => fetchPayeeScore(WALLET));
  assert.equal(calls[0].url, `https://vet402.test/api/v1/payees/${WALLET}/score`);
  assert.equal(calls[0].init.headers.Authorization, "Bearer vouch_live_test");
});

// ---------------- error mapping ----------------

test("a non-2xx answer throws VouchApiError carrying the API's own code", async () => {
  const { fetchFn } = jsonFetch({ error: "rate_limit_exceeded" }, 429);
  await withFetch(fetchFn, KEY, async () => {
    await assert.rejects(() => fetchPayeeScore(WALLET), (err) => {
      assert.ok(err instanceof VouchApiError);
      assert.equal(err.message, "rate_limit_exceeded");
      return true;
    });
  });
});

test("an error body's reason is carried through for the model to see", async () => {
  const { fetchFn } = jsonFetch(
    { error: "attestation_unverifiable", reason: "tx not found on chain" },
    400,
  );
  await withFetch(fetchFn, KEY, async () => {
    await assert.rejects(
      () => attestX402Payment({ wallet: WALLET, txHash: TX_HASH }),
      (err) => {
        assert.equal(err.message, "attestation_unverifiable");
        assert.equal(err.reason, "tx not found on chain");
        return true;
      },
    );
  });
});

test("a non-2xx with an unparseable body still gets a synthetic code", async () => {
  const fetchFn = async () => new Response("Bad Gateway", { status: 502 });
  await withFetch(fetchFn, KEY, async () => {
    await assert.rejects(() => fetchPayeeScore(WALLET), /vouch_api_error_502/);
  });
});

// ---------------- timeout ----------------

test("every request carries an abort signal", async () => {
  const { calls, fetchFn } = jsonFetch({ ok: true });
  await withFetch(fetchFn, KEY, () => fetchPayeeScore(WALLET));
  assert.ok(calls[0].init.signal, "no signal was passed to fetch");
  assert.equal(calls[0].init.signal.aborted, false);
});

test("an upstream that never answers times out instead of hanging", async () => {
  const { calls, fetchFn } = hangingFetch();
  await withFetch(fetchFn, { ...KEY, VOUCH_TIMEOUT_MS: "25" }, async () => {
    await assert.rejects(() => fetchPayeeScore(WALLET), (err) => {
      assert.equal(err.name, "TimeoutError");
      return true;
    });
  });
  assert.ok(calls[0].init.signal.aborted);
});

test("a malformed VOUCH_TIMEOUT_MS falls back instead of taking the server down", async () => {
  // A typo in an MCP client's env block must not break every tool call.
  for (const bad of ["not-a-number", "0", "-5", "Infinity", ""]) {
    const { calls, fetchFn } = jsonFetch({ ok: true });
    await withFetch(fetchFn, { ...KEY, VOUCH_TIMEOUT_MS: bad }, () =>
      fetchPayeeScore(WALLET),
    );
    assert.ok(calls[0].init.signal, `VOUCH_TIMEOUT_MS=${JSON.stringify(bad)} lost the signal`);
    assert.equal(calls[0].init.signal.aborted, false);
  }
});

test("attestation POSTs are bounded too, not just score reads", async () => {
  const { calls, fetchFn } = hangingFetch();
  await withFetch(fetchFn, { ...KEY, VOUCH_TIMEOUT_MS: "25" }, async () => {
    await assert.rejects(() => attestX402Payment({ wallet: WALLET, txHash: TX_HASH }));
  });
  assert.ok(calls[0].init.signal.aborted);
  assert.equal(calls[0].init.method, "POST");
});

// ---------------- caller policy on /decision (ETHOnline 2026, WINDOW_PLAN §16.3) ----------------
test("fetchDecision carries amount_usd / max_per_tx_usd / min_l1_deliveries so the server answers in the SDK's policy words", async () => {
  const { calls, fetchFn } = jsonFetch({ recommendation: "ALLOW", reason_codes: [], facts: {}, evidence: [], rules_version: "t", degraded: false, caller_policy: { applied: { amount_usd: 2, max_per_tx_usd: 1, min_l1_deliveries: 0 }, verdict: "REFUSE", reason_codes: ["price_above_ceiling"], not_evaluated: ["min_subgraph_receipts"] } });
  const r = await withFetch(fetchFn, KEY, () => fetchDecision("a".repeat(64), { amountUsd: 2, maxPerTxUsd: 1, minL1Deliveries: 0 }));
  const q = new URL(calls[0].url).searchParams;
  assert.equal(q.get("amount_usd"), "2");
  assert.equal(q.get("max_per_tx_usd"), "1");
  assert.equal(q.get("min_l1_deliveries"), "0");
  assert.deepEqual(r.caller_policy.reason_codes, ["price_above_ceiling"], "the server's policy block is passed through untouched");
  // without a policy nothing is added to the query (the no-policy body must stay byte-identical)
  await withFetch(fetchFn, KEY, () => fetchDecision("a".repeat(64)));
  assert.equal(new URL(calls[1].url).searchParams.has("amount_usd"), false);
});
