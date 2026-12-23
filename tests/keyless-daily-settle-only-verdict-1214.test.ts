// 2026-12-14（特命A・返金の文の前提）: 日の上限を超えた 1 回払い（x402）は、判定を返せた呼び出しだけ settle する。
// 判定なし（not_in_catalog・network_unmatched）・200 以外（5xx）・答えの例外・時間切れでは settle しない。/check と decision の
// 両方で、本物の handleKeylessDailyOveragePayment に本物の署名を渡し、verify と settle だけを差し替えて数える。
// 根拠のコード: src/lib/keyless-daily/overage-payment.ts（verify → answer → 判定なし・200 以外は charged:false で返す →
// 時間切れは 503 → それから settle）。/check の 402 は MPP を出さず、MPP の支払いも受けない（payment_rail_mismatch）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

/** 答えの本文で試験が見る欄（返金の案内つきの答えなど）。 */
type AnswerBody = {
  error?: string;
  charged?: boolean;
  prepaid?: { status?: string; transaction?: string; amount?: string; refund?: string; contact_url?: string };
} & Record<string, unknown>;

const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
process.env.CDP_API_KEY_ID = "test-key-id";
process.env.CDP_API_KEY_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";
// Solana のレールも開けておく（試験用の値。外へは出ない）。decision は main のまま MPP を受け、/check は受けない。
process.env.PAID_CHECK_SOLANA_RECIPIENT = "11111111111111111111111111111111";
process.env.MPP_SECRET_KEY = "test-mpp-secret-not-real";
process.env.SOLANA_RPC_URL = "http://127.0.0.1:9";
delete process.env.DATABASE_URL;

async function signedHeader(): Promise<string> {
  const { b64json, paymentRequirements, USDC } = await import("@/lib/x402/base-usdc");
  const { privateKeyToAccount } = await import("viem/accounts");
  const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
  const now = BigInt(Math.floor(Date.now() / 1000));
  const req = paymentRequirements({ amount: "2000", payTo: BASE_PAYTO });
  const authz = {
    from: payer.address,
    to: BASE_PAYTO as `0x${string}`,
    value: "2000",
    validAfter: (now - 60n).toString(),
    validBefore: (now + 120n).toString(),
    nonce: `0x${"6b".repeat(32)}` as `0x${string}`,
  };
  const signature = await payer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: { ...authz, value: 2000n, validAfter: BigInt(authz.validAfter), validBefore: BigInt(authz.validBefore) },
  });
  return b64json({ x402Version: 2, accepted: req, payload: { signature, authorization: authz } });
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Case = { name: string; answer: () => Promise<Response>; slow?: boolean; settles: number; status: number | "throws" };
const CASES: Case[] = [
  { name: "verdict 200", answer: async () => json({ recommendation: "ALLOW" }), settles: 1, status: 200 },
  { name: "not_in_catalog 200", answer: async () => json({ not_in_catalog: true, recommendation: null }), settles: 0, status: 200 },
  { name: "network_unmatched 200", answer: async () => json({ network_unmatched: true }), settles: 0, status: 200 },
  { name: "5xx", answer: async () => json({ error: "temporarily_unavailable" }, 503), settles: 0, status: 503 },
  { name: "500", answer: async () => json({ error: "internal" }, 500), settles: 0, status: 500 },
  { name: "answer throws", answer: async () => { throw new Error("boom"); }, settles: 0, status: "throws" },
  { name: "timeout", answer: async () => json({ recommendation: "ALLOW" }), slow: true, settles: 0, status: 503 },
];

for (const [ledgerRoute, path] of [
  ["overage:check", "/api/v1/check?url=https://example.com/x"],
  ["overage:decision", "/api/v1/decision?url=https://example.com/x"],
] as const) {
  test(`${ledgerRoute}: x402 は判定を返せた呼び出しだけ settle する（判定なし・5xx・例外・時間切れは 0 回）`, async () => {
    const { handleKeylessDailyOveragePayment } = await import("@/lib/keyless-daily/overage-payment");
    const header = await signedHeader();
    const out: string[] = [];
    for (const c of CASES) {
      let verifies = 0;
      let settles = 0;
      let records = 0;
      let clock = 0;
      const req = new NextRequest(`https://vet402.com${path}`, { headers: { "PAYMENT-SIGNATURE": header, "x-real-ip": "198.51.100.77" } });
      const run = handleKeylessDailyOveragePayment(req, {}, ledgerRoute, async () => {
        // 時間切れ: 答えが出た時点で、route の開始から settle を始めてよい 12 s を過ぎている。
        if (c.slow) clock = 13_000;
        return c.answer();
      }, {
        nowMs: () => clock,
        startedAtMs: 0,
        verifyPayment: (async () => {
          verifies++;
          return { isValid: true, payer: "0x" + "ab".repeat(20) };
        }) as never,
        settlePayment: (async () => {
          settles++;
          return { kind: "settled", result: { success: true, transaction: "0x" + "ef".repeat(32), network: "eip155:8453" } };
        }) as never,
        recordOverage: (async () => {
          records++;
        }) as never,
      });
      if (c.status === "throws") {
        await assert.rejects(run, /boom/, `${c.name}: the error reaches the route`);
      } else {
        const res = await run;
        assert.equal(res.status, c.status, `${c.name}: status`);
        if (c.settles === 0 && res.status !== 503) assert.equal((await res.json()).charged, false, `${c.name}: charged false`);
        if (c.slow) assert.equal((await res.json()).error, "too_slow_retry");
      }
      assert.equal(verifies, 1, `${c.name}: verified once (verify moves no money)`);
      assert.equal(settles, c.settles, `${c.name}: settles`);
      out.push(`${c.name}=${settles}`);
    }
    console.log(`#14 ${ledgerRoute} settles: ${out.join(" ")}`);
  });
}

test("/check の 402 は MPP を出さず、MPP の支払いも受けない。decision は main のまま MPP を出す", async () => {
  const { buildKeylessDailyLimitResponse } = await import("@/lib/keyless-daily/limit-response");
  const { handleKeylessDailyOveragePayment } = await import("@/lib/keyless-daily/overage-payment");
  const { LEDGER_ROUTE_SURFACE } = await import("@/lib/keyless-daily/limit-route");
  const check402 = await buildKeylessDailyLimitResponse(
    new NextRequest("https://vet402.com/api/v1/check?url=https://example.com/x"),
    {},
    "c",
    { mpp: LEDGER_ROUTE_SURFACE["overage:check"].mpp },
  );
  const decision402 = await buildKeylessDailyLimitResponse(
    new NextRequest("https://vet402.com/api/v1/decision?url=https://example.com/x"),
    {},
    "r",
    { mpp: LEDGER_ROUTE_SURFACE["overage:decision"].mpp },
  );
  assert.equal(check402.status, 402);
  assert.equal(check402.headers.get("WWW-Authenticate"), null, "no MPP challenge on /check");
  assert.ok(decision402.headers.get("WWW-Authenticate"), "decision keeps the MPP challenge (main)");
  const cb = await check402.json();
  assert.equal(cb.accepts.length, 1);
  assert.equal(cb.accepts[0].network, "eip155:8453");
  assert.match(cb.message, /^Free key-less seller checks \(\/api\/v1\/check and the \/check page\)/);
  assert.match(cb.resource.description, /^One key-less seller check/);
  const db = await decision402.json();
  assert.match(db.message, /^Free keyless decisions for this IP/);
  assert.match(db.resource.description, /^One keyless decision/);

  let mppVerifies = 0;
  const mppReq = new NextRequest("https://vet402.com/api/v1/check?url=https://example.com/x", {
    headers: { authorization: "Payment test-credential" },
  });
  const res = await handleKeylessDailyOveragePayment(mppReq, {}, "overage:check", async () => json({ recommendation: "ALLOW" }), {
    // MPP を読む経路に入れば、まずこの deps を作る。/check では呼ばれない。
    mppVerifyDeps: () => {
      mppVerifies++;
      return { secretKey: "x", expectedAmount: "2000", expectedRecipient: "x" } as never;
    },
  });
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.error, "payment_rail_mismatch");
  assert.equal(res.headers.get("WWW-Authenticate"), null);
  assert.equal(mppVerifies, 0);
  console.log(`#15 check402 mpp=${check402.headers.get("WWW-Authenticate") ? "yes" : "no"} decision402 mpp=${decision402.headers.get("WWW-Authenticate") ? "yes" : "no"} check-mpp-pay=${res.status} ${body.error}`);
});

// 2026-12-14（特命A 案1）: decision の MPP（Solana）は先払い。判定を返せなかった支払い（5xx・時間切れ・判定なし・例外）は
// 署名を使い済みにして mpp_unused_prepaid に 1 行残し（売上の台帳には書かない）、申し出により手で返金する。
// 行を書けない（表が無い等）ときは署名を戻し、main と同じく challenge の期限まで同じ署名で送り直せる。
test("decision の MPP: 判定を返せなかった先払いは未使用の行として残り、同じ署名は使い済み。行を書けなければ署名を戻して送り直せる", async () => {
  const { createHmac } = await import("node:crypto");
  const { handleKeylessDailyOveragePayment } = await import("@/lib/keyless-daily/overage-payment");
  const { SOLANA_USDC_MINT } = await import("@/lib/observatory/sol402-payer");
  const { PAID_CHECK_CHALLENGE_TTL_MS } = await import("@/lib/paid-check/config");
  const SOL_RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
  const SECRET = "test-mpp-secret-key-32bytes!!!!!";
  const saved = { r: process.env.PAID_CHECK_SOLANA_RECIPIENT, k: process.env.MPP_SECRET_KEY };
  process.env.PAID_CHECK_SOLANA_RECIPIENT = SOL_RECIPIENT;
  process.env.MPP_SECRET_KEY = SECRET;
  try {
    const t0 = Date.now();
    const requestB64 = Buffer.from(
      JSON.stringify({ amount: "2000", currency: SOLANA_USDC_MINT, recipient: SOL_RECIPIENT, methodDetails: { supportedModes: ["push"] } }),
    ).toString("base64url");
    const expires = new Date(t0 + PAID_CHECK_CHALLENGE_TTL_MS).toISOString();
    const id = createHmac("sha256", SECRET).update(["vet402.com", "solana", "charge", requestB64, expires].join("|")).digest("base64url");
    const cred = (sig: string) =>
      `Payment ${Buffer.from(
        JSON.stringify({ challenge: { id, realm: "vet402.com", method: "solana", intent: "charge", request: requestB64, expires }, payload: { type: "signature", signature: sig } }),
      ).toString("base64url")}`;
    const used = new Set<string>();
    const unused: { signature: string; reason: string; amountAtomic: string; recipient: string }[] = [];
    let recordOk = true;
    let readFails = false;
    let clock = t0 + 1_000;
    let ledgerRows = 0;
    const deps = () => ({
      nowMs: () => clock,
      startedAtMs: clock,
      recordOverage: (async () => {
        ledgerRows++;
      }) as never,
      // 2026-12-23: 署名の使い済みと行は 1 文で書く。書けなければ、どちらも残らない。
      keepUnusedPrepaid: (async (row: { signature: string; reason: string; amountAtomic: string; recipient: string }) => {
        if (!recordOk) throw new Error("db down");
        if (used.has(row.signature)) return unused.some((u) => u.signature === row.signature);
        used.add(row.signature);
        unused.push(row);
        return true;
      }) as never,
      mppVerifyDeps: () => ({
        secretKey: SECRET,
        expectedAmount: "2000",
        expectedRecipient: SOL_RECIPIENT,
        nowMs: () => clock,
        rpc: {
          getGenesisHash: async () => "x",
          getSignatureStatus: async () => ({ contextSlot: 1, value: { err: null, confirmationStatus: "finalized", slot: 1 } }),
          getTransaction: async () => ({
            slot: 1,
            blockTime: Math.floor((t0 + 500) / 1000),
            meta: { err: null, preTokenBalances: [], postTokenBalances: [{ accountIndex: 1, mint: SOLANA_USDC_MINT, owner: SOL_RECIPIENT, uiTokenAmount: { amount: "2000" } }] },
            tokenTransfers: [{ destinationIndex: 1, mint: SOLANA_USDC_MINT, amount: "2000" }],
          }),
        } as never,
        isSignatureUsed: async (s: string) => {
          if (readFails) throw new Error("db down");
          return used.has(s);
        },
        // 返金の手続きに入った行（答えには使えない）。返金前の行は tests/mpp-replay-1223 の 2 本が見る。
        takeUnusedPrepaid: async () => false,
        isUnusedPrepaid: async (s: string) => unused.some((row) => row.signature === s),
        claimSignature: async (s: string) => (used.has(s) ? false : (used.add(s), true)),
      }),
    });
    const call = async (sig: string, answer: () => Promise<Response>) => {
      const res = await handleKeylessDailyOveragePayment(
        new NextRequest("https://vet402.com/api/v1/decision?url=https://example.com/x", { headers: { authorization: cred(sig) } }),
        {},
        "overage:decision",
        answer,
        deps(),
      );
      return {
        status: res.status,
        body: (await res.json().catch(() => ({}))) as AnswerBody,
        payment: res.headers.get("X-Payment-Status"),
        retryAfter: res.headers.get("Retry-After"),
      };
    };
    const steps: string[] = [];
    const cases: [string, () => Promise<Response>, string][] = [
      ["5xx", async () => json({ error: "temporarily_unavailable" }, 503), "http_503"],
      ["500", async () => json({ error: "internal" }, 500), "http_500"],
      ["no_verdict", async () => json({ not_in_catalog: true, recommendation: null }), "no_verdict"],
    ];
    for (const [name, answer, reason] of cases) {
      const r = await call(`sig-unused-${name}`, answer);
      assert.equal(r.body.prepaid?.status, "unused", `${name}: ${r.status} ${r.body.error}`);
      assert.equal(r.payment, "unused_prepaid");
      assert.equal(unused.at(-1)?.reason, reason);
      assert.ok(used.has(`sig-unused-${name}`), `${name}: signature used up`);
      steps.push(`${name}=${r.status}/${reason}`);
    }
    // 例外（監査5 L2）: 行を残し、呼び手には tx と返金の案内を含む 5xx の JSON を返す（例外を route へ投げない）。
    const thrown = await call("sig-unused-throw", async () => { throw new Error("boom"); });
    assert.ok(thrown.status >= 500 && thrown.status < 600, `throw: ${thrown.status}`);
    assert.equal(unused.at(-1)?.reason, "error");
    assert.equal(thrown.body.charged, false);
    assert.equal(thrown.body.prepaid?.status, "unused");
    assert.equal(thrown.body.prepaid?.transaction, "sig-unused-throw");
    assert.equal(thrown.body.prepaid?.refund, "on_request");
    assert.match(String(thrown.body.prepaid?.contact_url), /\/legal\/notice#contact$/);
    assert.equal(thrown.payment, "unused_prepaid");
    assert.equal(thrown.retryAfter, null, "throw: no Retry-After on a refund answer (N2)");
    steps.push(`throw=${thrown.status}/error`);
    // 時間切れ: 答えの後で 12 s を過ぎた。
    const slow = await handleKeylessDailyOveragePayment(
      new NextRequest("https://vet402.com/api/v1/decision?url=https://example.com/x", { headers: { authorization: cred("sig-unused-slow") } }),
      {},
      "overage:decision",
      async () => {
        clock += 13_000;
        return json({ recommendation: "ALLOW" });
      },
      { ...deps(), startedAtMs: clock },
    );
    assert.equal(slow.status, 503);
    assert.equal(unused.at(-1)?.reason, "too_slow");
    // 差分監査 N1: 返金の案内を付ける時間切れの答えは、送り直しを誘う語と Retry-After を出さない。
    assert.equal(slow.headers.get("Retry-After"), null, "too_slow: no Retry-After");
    const slowBody = (await slow.json()) as AnswerBody;
    assert.doesNotMatch(JSON.stringify(slowBody), /retry/i, "too_slow: no retry wording");
    assert.equal(slowBody.prepaid?.refund, "on_request");
    steps.push("timeout=too_slow");
    clock = t0 + 1_000;
    // 同じ署名でもう一度: 使い済み（返金の行と答えの二重取りは無い）。
    const again = await call("sig-unused-5xx", async () => json({ recommendation: "ALLOW" }));
    // 2026-12-23: お金は動いた後なので、402 と支払い条件ではなく 409 で断る。
    assert.equal(again.status, 409);
    assert.equal(again.body.error, "signature_reused");
    assert.equal("accepts" in again.body, false);
    steps.push(`same_sig_again=${again.status}/${again.body.error}`);
    assert.equal(ledgerRows, 0, "no sales ledger row for an unused prepaid payment");
    // 行を書けないとき: 署名も使い済みにならず、同じ署名で判定の 200 を受けられる（売上 1 行）。
    recordOk = false;
    const nr = await call("sig-norecord", async () => json({ error: "temporarily_unavailable" }, 503));
    assert.equal(nr.body.prepaid?.status, "not_used_retry_same_payment");
    assert.equal(used.has("sig-norecord"), false, "not used up");
    const retry = await call("sig-norecord", async () => json({ recommendation: "ALLOW" }));
    assert.equal(retry.status, 200);
    assert.equal(ledgerRows, 1);
    steps.push(`table_down=not_used retry=${retry.status} ledger=${ledgerRows}`);
    // 行を書けたかどうかも読めない（監査5 M2・差分監査 N3）: 「送り直せ」と言わず、tx と返金の連絡先を返す。
    readFails = true;
    const stuck = await call("sig-stuck", async () => json({ error: "temporarily_unavailable" }, 503));
    const stuckText = JSON.stringify(stuck.body);
    assert.equal(used.has("sig-stuck"), false, "signature is not used up");
    assert.doesNotMatch(stuckText, /retry/i, "no retry wording");
    assert.equal(stuck.body.prepaid?.status, "unused");
    assert.equal(stuck.body.prepaid?.transaction, "sig-stuck");
    assert.equal(stuck.body.prepaid?.refund, "on_request");
    assert.match(String(stuck.body.prepaid?.contact_url), /\/legal\/notice#contact$/);
    assert.equal(stuck.retryAfter, null);
    // 時間切れ＋行を書けず読めない（差分監査 N1）。
    const stuckSlow = await handleKeylessDailyOveragePayment(
      new NextRequest("https://vet402.com/api/v1/decision?url=https://example.com/x", { headers: { authorization: cred("sig-stuck-slow") } }),
      {},
      "overage:decision",
      async () => {
        clock += 13_000;
        return json({ recommendation: "ALLOW" });
      },
      { ...deps(), startedAtMs: clock },
    );
    clock = t0 + 1_000;
    const stuckSlowText = await stuckSlow.text();
    assert.equal(stuckSlow.status, 503);
    assert.equal(stuckSlow.headers.get("Retry-After"), null);
    assert.doesNotMatch(stuckSlowText, /retry/i);
    assert.match(stuckSlowText, /"transaction":"sig-stuck-slow"/);
    assert.match(stuckSlowText, /legal\/notice#contact/);
    steps.push(`table_down+read_failed=${stuck.body.prepaid?.status}/refund_on_request too_slow+read_failed=${stuckSlow.status}/no_retry`);
    // 答えが例外＋記録も例外（差分監査 N3）: route へ抜けず、tx と返金の案内つきの 5xx。署名は使い済みにしない。
    const both = await call("sig-keep-throws", async () => { throw new Error("boom"); });
    readFails = false;
    recordOk = true;
    assert.ok(both.status >= 500 && both.status < 600, `record throws: ${both.status}`);
    assert.equal(both.retryAfter, null);
    assert.doesNotMatch(JSON.stringify(both.body), /retry/i);
    assert.equal(both.body.prepaid?.transaction, "sig-keep-throws");
    assert.equal(both.body.prepaid?.refund, "on_request");
    assert.match(String(both.body.prepaid?.contact_url), /\/legal\/notice#contact$/);
    assert.equal(used.has("sig-keep-throws"), false, "signature is not used up");
    steps.push(`throw+record_throws=${both.status}/refund_on_request sig_used=false`);
    console.log(`#17 decision MPP prepaid without a verdict: ${steps.join(" ")} unused_rows=${unused.length}`);
  } finally {
    if (saved.r === undefined) delete process.env.PAID_CHECK_SOLANA_RECIPIENT;
    else process.env.PAID_CHECK_SOLANA_RECIPIENT = saved.r;
    if (saved.k === undefined) delete process.env.MPP_SECRET_KEY;
    else process.env.MPP_SECRET_KEY = saved.k;
  }
});

// 監査4 低#1: レールが無いとき、payment_rail_mismatch の本文は「この応答の払い方で払える」と言わない（払い方が載っていない）。
test("レールが無い 402 は「pay once ... payment options in this response」と言わない", async () => {
  const { handleKeylessDailyOveragePayment } = await import("@/lib/keyless-daily/overage-payment");
  const saved = { b: process.env.PAID_CHECK_BASE_PAYTO, s: process.env.PAID_CHECK_SOLANA_RECIPIENT };
  delete process.env.PAID_CHECK_BASE_PAYTO;
  try {
    const seen: string[] = [];
    for (const [route, path, hdr, solana] of [
      ["overage:check", "check", { "PAYMENT-SIGNATURE": "eyJ4IjoxfQ==" }, true],
      ["overage:check", "check", { authorization: "Payment abc" }, true],
      ["overage:decision", "decision", { "PAYMENT-SIGNATURE": "eyJ4IjoxfQ==" }, false],
    ] as const) {
      if (solana) process.env.PAID_CHECK_SOLANA_RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
      else delete process.env.PAID_CHECK_SOLANA_RECIPIENT;
      const r = await handleKeylessDailyOveragePayment(
        new NextRequest(`https://vet402.com/api/v1/${path}?url=https://x.example/`, { headers: hdr as Record<string, string> }),
        {},
        route,
        async () => json({}),
      );
      const text = await r.text();
      const body = JSON.parse(text) as { accepts?: unknown[]; error?: string };
      assert.equal(r.status, 402);
      assert.equal(body.accepts, undefined, "no x402 options");
      assert.equal(r.headers.get("WWW-Authenticate"), null, "no MPP challenge");
      assert.doesNotMatch(text, /pay once|payment options in this response/i, `${route} ${Object.keys(hdr)[0]}`);
      seen.push(`${route}/${Object.keys(hdr)[0]}=${r.status}/${body.error}`);
    }
    // 払い方が載る 402 では従来どおり言う。
    process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
    const withRail = await handleKeylessDailyOveragePayment(
      new NextRequest("https://vet402.com/api/v1/check?url=https://x.example/", { headers: { authorization: "Payment abc" } }),
      {},
      "overage:check",
      async () => json({}),
    );
    assert.match(await withRail.text(), /pay once for this request using the payment options in this response/);
    console.log(`#19 no-rail 402 without pay-once wording: ${seen.join(" ")} with_rail=says_pay_once`);
  } finally {
    if (saved.b === undefined) delete process.env.PAID_CHECK_BASE_PAYTO;
    else process.env.PAID_CHECK_BASE_PAYTO = saved.b;
    if (saved.s === undefined) delete process.env.PAID_CHECK_SOLANA_RECIPIENT;
    else process.env.PAID_CHECK_SOLANA_RECIPIENT = saved.s;
  }
});
