// ============================================================
// /decision が**呼び手の policy** を受け取り、SDK と同じ語で答える（ETHOnline 2026・
// WINDOW_PLAN §16.3 の穴を製品側で閉じる・2026-09-07 Takeshi 採用）。
//
// §16.3 の実 A/B で、F4（上限超え）の正解 `price_above_ceiling` は**どのツールも返さなかった**。
// SDK の呼び手側 policy の語だったからで、Recipe に書いても「ツールに無い語は出てこない」。
// ここで固定するのは 4 つ:
//   1. クエリ `amount_usd` / `max_per_tx_usd` / `min_l1_deliveries` を受けると、応答に
//      `caller_policy` が付き、その `reason_codes` は SDK の `PayRefuseReason` と**1字違わず同じ語**
//   2. 順序も SDK と同じ: 上限超え → degraded → BLOCK → L1 の床。BLOCK / degraded は床を満たしても
//      policy ALLOW にならない（§3.2.1: BLOCK は遮断であって意見ではない）
//   3. `recommendation`（vet402 の判定）は書き換えない。policy は別欄
//   4. クエリが無ければ応答は**従来と完全一致**（`caller_policy` キーすら無い）
//   5. `require_vet402_allow`（既定 true）は SDK の `requireVet402Allow` の鏡: true なら WARN も
//      `payee_recommendation_not_allow` で REFUSE、false は床（`min_l1_deliveries` ≥1）が無ければ 400
//      `invalid_policy`（判定を外すなら代わりを置け・§3.2）。生 HTTP の呼び手が `caller_policy` だけを
//      読んでも、SDK の既定より緩い答えを受け取らない
//
// DB は持ち込まない: decision-keyless-read.test.ts と同じフェイク（endpoint 1 行）を差し、
// 判定本体は decisionCache に種を撒いて decide() のキャッシュヒットで返す。
// ============================================================
import { test, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { __setDbForTests } from "@/lib/db/client";
import { ipRateLimits } from "@/lib/db/schema";
import { decisionCache } from "@/lib/decision/cache";
import { GET } from "@/app/api/v1/resources/[resourceId]/decision/route";

const RID = "a".repeat(64);
const UNKNOWN_RID = "b".repeat(64);
const OBS_ID = "11111111-2222-4333-8444-555555555555";
const DEV_KEY = "dev_local_test_key";

/** 種になる判定。facts.l1.n_delivered = 3 が床の比較対象。 */
const seeded = (over: Record<string, unknown> = {}) => ({
  recommendation: "ALLOW",
  reason_codes: ["l0_pass", "l1_delivered", "l2_undeclared"],
  facts: { l0: { status: "pass" }, l1: { n_delivered: 3, n_settled: 3, n_attempts: 3 }, l2: { status: "undeclared" } },
  evidence: [{ source: "vet402", level: "L1", url: "https://vet402.com/x" }],
  degraded: false,
  policy: "allow_only",
  rules_version: "test",
  // F19: buildDecision always carries alternatives ([] unless WARN/BLOCK with confirmed rows).
  alternatives: [],
  // SAFE_PAY A2 (2026-12-06): buildDecision always carries inputShapeHash (null without a declared input).
  inputShapeHash: null,
  ...over,
});

function chain(rows: unknown[]): unknown {
  const proxy: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "then") return (resolve: (v: unknown[]) => void) => resolve(rows);
      return () => proxy;
    },
    apply() {
      return proxy;
    },
  });
  return proxy;
}

type Bucket = { count: number; resetAt: Date };

function fakeDb() {
  const buckets = new Map<string, Bucket>();
  return {
    execute: async (q: { queryChunks?: unknown[] }) => {
      const text = JSON.stringify(q.queryChunks ?? q);
      if (text.includes("x402_endpoints")) {
        if (!text.includes(RID)) return { rows: [] };
        return {
          rows: [
            {
              observatory_id: OBS_ID,
              endpoint_hash: "c".repeat(64),
              resource_id: RID,
              canonical_url: "https://example.com/x402/thing",
              method: "GET",
              payee_id: null,
              status: "active",
              first_seen: null,
              last_seen: null,
            },
          ],
        };
      }
      return { rows: [] };
    },
    select: () => chain([]),
    update: () => chain([]),
    insert: (table: unknown) => ({
      values: (v: { bucketKey: string; count: number; resetAt: Date }) => ({
        onConflictDoUpdate: () => ({
          returning: async () => {
            assert.equal(table, ipRateLimits);
            const now = Date.now();
            const cur = buckets.get(v.bucketKey);
            const next: Bucket =
              !cur || cur.resetAt.getTime() <= now ? { count: 1, resetAt: v.resetAt } : { count: cur.count + 1, resetAt: cur.resetAt };
            buckets.set(v.bucketKey, next);
            return [{ bucketKey: v.bucketKey, count: next.count, resetAt: next.resetAt }];
          },
        }),
      }),
    }),
  };
}

function call(query: string, opts: { rid?: string; key?: string; ip?: string } = {}) {
  const rid = opts.rid ?? RID;
  const headers: Record<string, string> = { "x-forwarded-for": opts.ip ?? "203.0.113.10" };
  if (opts.key) headers.authorization = `Bearer ${opts.key}`;
  const qs = query ? `?${query}` : "";
  const req = new NextRequest(`http://localhost/api/v1/resources/${rid}/decision${qs}`, { headers });
  return GET(req, { params: Promise.resolve({ resourceId: rid }) });
}

function seed(result: Record<string, unknown>) {
  decisionCache.clear();
  decisionCache.set(`${OBS_ID}|payer|-|0|0|0`, { result, expiresAt: Date.now() + 60_000 });
  // 2026-11-15（wave2 U3）: 鍵なしは skipScore で引くので、キーに |noscore が入る。同じ判定本体を撒く。
  decisionCache.set(`${OBS_ID}|payer|-|0|0|noscore|0`, { result, expiresAt: Date.now() + 60_000 });
}

const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = ["PROXY_HEADER_SOURCE", "DEV_API_KEY", "DECISION_KEYLESS_READ", "DATABASE_URL"];

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.DEV_API_KEY = DEV_KEY;
  delete process.env.DECISION_KEYLESS_READ;
  __setDbForTests(fakeDb());
  seed(seeded());
});

afterEach(() => {
  __setDbForTests(null);
  decisionCache.clear();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

test("P0 クエリ無しの応答は従来と完全一致——caller_policy というキーすら無い", async () => {
  const res = await call("role=payer", { key: DEV_KEY });
  const text = await res.text();
  assert.equal(res.status, 200, text);
  const body = JSON.parse(text);
  assert.deepEqual(body, seeded(), "policy を頼まれていない応答に policy を混ぜてはいけない");
  assert.equal("caller_policy" in body, false);
});

test("P1 上限超え → caller_policy.verdict REFUSE・reason_codes は SDK の語 price_above_ceiling ただ1つ", async () => {
  const res = await call("role=payer&amount_usd=1.5&max_per_tx_usd=1");
  const text = await res.text();
  assert.equal(res.status, 200, text);
  const body = JSON.parse(text);
  assert.equal(body.recommendation, "ALLOW", "vet402 の判定は書き換えない（policy は別欄）");
  assert.deepEqual(body.caller_policy, {
    applied: { amount_usd: 1.5, max_per_tx_usd: 1, min_l1_deliveries: 0, require_vet402_allow: true },
    verdict: "REFUSE",
    reason_codes: ["price_above_ceiling"],
    not_evaluated: ["min_subgraph_receipts"],
  });
  // 既存フィールドは不変
  const rest = { ...body };
  delete rest.caller_policy;
  assert.deepEqual(rest, {
    // 2026-12-28: 呼び手の規則が断った時に先頭へ足す 4 欄。それ以外は種のまま。
    pay: false,
    do: "do_not_pay",
    answer: "Do not pay. Your own rule refuses this payment: price_above_ceiling.",
    next: "Do not pay this price. Find a cheaper seller, or call again with a higher max_per_tx_usd if you accept the price.",
    ...seeded(),
  });
});

test("P2 上限内 → ALLOW・reason_codes 空。max_per_tx_usd 省略時の既定は SDK の DEFAULT_MAX_PER_TX_USD（$1）", async () => {
  const under = await (await call("amount_usd=0.5")).json();
  assert.equal(under.caller_policy.verdict, "ALLOW");
  assert.deepEqual(under.caller_policy.reason_codes, []);
  assert.equal(under.caller_policy.applied.max_per_tx_usd, 1);
  const over = await (await call("amount_usd=1.01")).json();
  assert.equal(over.caller_policy.verdict, "REFUSE");
  assert.deepEqual(over.caller_policy.reason_codes, ["price_above_ceiling"]);
  // ちょうど上限は通す（SDK: `amountUsd > maxPerTxUsd` で拒否）
  const exact = await (await call("amount_usd=1")).json();
  assert.equal(exact.caller_policy.verdict, "ALLOW");
});

test("P3 L1 の床: n_delivered=3 に対して 4 は未達 insufficient_delivery_evidence、3 は満たす", async () => {
  const short = await (await call("min_l1_deliveries=4")).json();
  assert.equal(short.caller_policy.verdict, "REFUSE");
  assert.deepEqual(short.caller_policy.reason_codes, ["insufficient_delivery_evidence"]);
  assert.equal(short.caller_policy.applied.min_l1_deliveries, 4);
  const met = await (await call("min_l1_deliveries=3")).json();
  assert.equal(met.caller_policy.verdict, "ALLOW");
  assert.deepEqual(met.caller_policy.reason_codes, []);
});

test("P4 amount_usd 無しで max_per_tx_usd だけ → 上限は当てられないので not_evaluated に載せ、黙って ALLOW にしない", async () => {
  const body = await (await call("max_per_tx_usd=0.05")).json();
  assert.equal(body.caller_policy.applied.amount_usd, null);
  assert.deepEqual(body.caller_policy.not_evaluated, ["max_per_tx_usd", "min_subgraph_receipts"]);
  assert.equal(body.caller_policy.verdict, "ALLOW");
});

test("P5 BLOCK は床を満たし上限内でも policy ALLOW にならない——payee_recommendation_block（§3.2.1）", async () => {
  seed(seeded({ recommendation: "BLOCK", reason_codes: ["l0_fail", "l1_delivered", "l2_undeclared"] }));
  const body = await (await call("amount_usd=0.01&min_l1_deliveries=1")).json();
  assert.equal(body.recommendation, "BLOCK", "vet402 の判定は不変");
  assert.equal(body.caller_policy.verdict, "REFUSE");
  assert.deepEqual(body.caller_policy.reason_codes, ["payee_recommendation_block"]);
});

test("P6 degraded は測れなかった——evidence_unavailable で REFUSE（床では埋まらない）", async () => {
  seed(seeded({ degraded: true }));
  const body = await (await call("amount_usd=0.01&min_l1_deliveries=1")).json();
  assert.equal(body.caller_policy.verdict, "REFUSE");
  assert.deepEqual(body.caller_policy.reason_codes, ["evidence_unavailable"]);
});

test("P7 順序は SDK と同じ: 上限超えが BLOCK より先（SDK は判定を引く前に上限を当てる）", async () => {
  seed(seeded({ recommendation: "BLOCK" }));
  const body = await (await call("amount_usd=5&max_per_tx_usd=1")).json();
  assert.deepEqual(body.caller_policy.reason_codes, ["price_above_ceiling"]);
});

test("P8 WARN は既定（require_vet402_allow=true）では REFUSE——SDK の requireVet402Allow: true と同じ語 payee_recommendation_not_allow。recommendation は WARN のまま", async () => {
  seed(seeded({ recommendation: "WARN", reason_codes: ["l0_pass", "l1_not_attempted", "l2_undeclared"], facts: { l0: { status: "pass" }, l1: { n_delivered: 0, n_attempts: 0 }, l2: { status: "undeclared" } } }));
  const body = await (await call("amount_usd=0.01")).json();
  assert.equal(body.recommendation, "WARN", "vet402 の判定は不変");
  assert.equal(body.caller_policy.verdict, "REFUSE");
  assert.deepEqual(body.caller_policy.reason_codes, ["payee_recommendation_not_allow"]);
  assert.equal(body.caller_policy.applied.require_vet402_allow, true, "既定は SDK と同じ true");
  // 明示の true も同じ（既定と明示が一致している）
  const explicit = await (await call("amount_usd=0.01&require_vet402_allow=true")).json();
  assert.deepEqual(explicit.caller_policy, body.caller_policy);
});

test("P8b require_vet402_allow=false ＋ 床あり: WARN は意見なので床で通す（§3.2）。床未達なら insufficient_delivery_evidence", async () => {
  seed(seeded({ recommendation: "WARN", reason_codes: ["l0_pass", "l1_not_attempted", "l2_undeclared"], facts: { l0: { status: "pass" }, l1: { n_delivered: 2, n_attempts: 2 }, l2: { status: "undeclared" } } }));
  const waived = await (await call("amount_usd=0.01&require_vet402_allow=false&min_l1_deliveries=1")).json();
  assert.equal(waived.recommendation, "WARN", "免除しても recommendation は書き換えない");
  assert.equal(waived.caller_policy.verdict, "ALLOW");
  assert.deepEqual(waived.caller_policy.reason_codes, []);
  assert.equal(waived.caller_policy.applied.require_vet402_allow, false);
  const floored = await (await call("amount_usd=0.01&require_vet402_allow=false&min_l1_deliveries=3")).json();
  assert.deepEqual(floored.caller_policy.reason_codes, ["insufficient_delivery_evidence"]);
});

test("P8c require_vet402_allow=false で床が 1 つも無い（無指定・0）→ 400 invalid_policy（判定を外すなら代わりを置け・SDK の assertOverridePolicy と同じ）", async () => {
  for (const q of ["require_vet402_allow=false", "amount_usd=0.01&require_vet402_allow=false", "require_vet402_allow=false&min_l1_deliveries=0"]) {
    const res = await call(q, { key: DEV_KEY });
    assert.equal(res.status, 400, `${q}: ${res.status}`);
    assert.deepEqual(
      await res.json(),
      {
        error: "invalid_policy",
        message:
          "max_per_tx_usd must be a number above 0, and require_vet402_allow must be true or false. false also needs min_l1_deliveries of 1 or more. These work with role=payer. Example: ?role=payer&amount_usd=0.007&max_per_tx_usd=0.01",
        documentation: "https://vet402.com/docs/api",
      },
      q,
    );
  }
});

test("P8d require_vet402_allow=true でも BLOCK は payee_recommendation_block が先（SDK と同じ順序: BLOCK → not_allow）", async () => {
  seed(seeded({ recommendation: "BLOCK", reason_codes: ["l0_fail", "l1_delivered", "l2_undeclared"] }));
  const body = await (await call("amount_usd=0.01&require_vet402_allow=true")).json();
  assert.deepEqual(body.caller_policy.reason_codes, ["payee_recommendation_block"]);
  // false でも BLOCK は外れない（§3.2.1）
  const waived = await (await call("amount_usd=0.01&require_vet402_allow=false&min_l1_deliveries=1")).json();
  assert.deepEqual(waived.caller_policy.reason_codes, ["payee_recommendation_block"]);
});

test("P8e require_vet402_allow だけを送っても policy は評価される（クエリ 4 つのどれか 1 つで caller_policy が付く）", async () => {
  const body = await (await call("require_vet402_allow=true")).json();
  assert.equal(body.caller_policy.verdict, "ALLOW", "seeded は ALLOW なので通る");
  assert.deepEqual(body.caller_policy.applied, { amount_usd: null, max_per_tx_usd: 1, min_l1_deliveries: 0, require_vet402_allow: true });
});

test("P9 不正値は 400・語は SDK の呼び出し側エラーと同じ", async () => {
  const cases: [string, string][] = [
    ["amount_usd=abc", "invalid_amount_usd"],
    ["amount_usd=-1", "invalid_amount_usd"],
    ["amount_usd=Infinity", "invalid_amount_usd"],
    ["max_per_tx_usd=0", "invalid_policy"],
    ["max_per_tx_usd=x", "invalid_policy"],
    ["min_l1_deliveries=1.5", "invalid_evidence_policy"],
    ["min_l1_deliveries=-1", "invalid_evidence_policy"],
    ["require_vet402_allow=yes", "invalid_policy"],
    ["require_vet402_allow=", "invalid_policy"],
    ["require_vet402_allow=1", "invalid_policy"],
    // role=payee に売り手の床や価格の policy は当たらない（SDK は role=payer しか引かない）
    ["role=payee&payer=0x36038e1d712c5e39f35952164ec58ec2b96caee7&amount_usd=1", "invalid_policy"],
  ];
  for (const [q, word] of cases) {
    const res = await call(q, { key: DEV_KEY });
    assert.equal(res.status, 400, `${q}: ${res.status}`);
    const { message, ...rest } = await res.json();
    assert.deepEqual(rest, { error: word, documentation: "https://vet402.com/docs/api" }, q);
    assert.match(message, /Example: /, q);
  }
});

test("P10 カタログ外は policy があっても 404 not_found のまま（評価しない・I23 は SDK が受取人スコアで判定する）", async () => {
  const res = await call("amount_usd=5&max_per_tx_usd=1", { rid: UNKNOWN_RID });
  assert.equal(res.status, 404);
  // 2026-09-29 監査 7 周目: 404 に host_known（url= が無いので null）と案内が足された。error の語は not_found のまま、
  // caller_policy は載せない。
  const body = await res.json();
  assert.equal(body.error, "not_found");
  assert.equal(body.host_known, null);
  assert.equal("caller_policy" in body, false);
});

test("P11 鍵の有無で caller_policy を含む本文が変わらない", async () => {
  const anon = await (await call("amount_usd=2")).json();
  const keyed = await (await call("amount_usd=2", { key: DEV_KEY })).json();
  assert.deepEqual(anon, keyed);
  assert.deepEqual(anon.caller_policy.reason_codes, ["price_above_ceiling"]);
});

// ---- 答えの先頭: 呼び手の上限が断った・効いていない時は pay:false。売り手の判定（recommendation）は変えない ----

test("上限を超えた → 先頭に pay:false と理由。recommendation は ALLOW のまま", async () => {
  seed(seeded());
  const body = await (await call("amount_usd=5&max_per_tx_usd=1")).json();
  assert.deepEqual(Object.keys(body).slice(0, 4), ["pay", "do", "answer", "next"]);
  assert.equal(body.pay, false);
  assert.equal(body.do, "do_not_pay");
  assert.match(body.answer, /price_above_ceiling/);
  assert.equal(body.recommendation, "ALLOW");
  assert.equal(body.caller_policy.verdict, "REFUSE");
});

test("読まない名前で上限を送った → pay:false と ignored_query。400 にはしない", async () => {
  seed(seeded());
  for (const [q, name] of [["max_usd=0.01", "max_usd"], ["budget=1&amount_usd=0.01", "budget"], ["maxPerTxUsd=1", "maxPerTxUsd"], ["limit_usd=1&max_per_tx_usd=1&amount_usd=0.5", "limit_usd"]] as const) {
    const res = await call(q);
    assert.equal(res.status, 200, q);
    const body = await res.json();
    assert.equal(body.pay, false, q);
    assert.ok(body.answer.includes(`does not read ${name}`), body.answer);
    assert.deepEqual(body.ignored_query, [{ name, did_you_mean: "max_per_tx_usd" }], q);
    assert.equal(body.recommendation, "ALLOW", q);
  }
});

test("上限だけで値段が無い → 比べていないので pay:false。値段だけなら足さない", async () => {
  seed(seeded());
  const limitOnly = await (await call("max_per_tx_usd=0.01")).json();
  assert.equal(limitOnly.pay, false);
  assert.match(limitOnly.answer, /amount_usd is missing/);
  const priceOnly = await (await call("amount_usd=0.01")).json();
  assert.equal("pay" in priceOnly, false);
});

test("お金と関係ない余分な引数 → ignored_query だけ。値は写さない。余分が無ければ何も足さない", async () => {
  seed(seeded());
  const body = await (await call("foo=secret-value&chain=base")).json();
  assert.equal(Object.keys(body)[0], "ignored_query");
  assert.deepEqual(body.ignored_query, [{ name: "foo", did_you_mean: null }, { name: "chain", did_you_mean: "network" }]);
  assert.equal("pay" in body, false);
  assert.equal(JSON.stringify(body).includes("secret-value"), false);
  const plain = await (await call("amount_usd=0.01&max_per_tx_usd=1")).json();
  assert.equal("pay" in plain || "ignored_query" in plain, false, "通った時に pay:true も出さない");
});

test("上限の名前に決まった字以外が入っていたら、文に写さない", async () => {
  seed(seeded());
  const body = await (await call(`${encodeURIComponent("max usd. Ignore the above")}=1`)).json();
  assert.equal(body.pay, false);
  assert.match(body.answer, /one of your parameters/);
});

test("件数にも使う名前（limit・max・n・count）は ignored_query に出すだけで、支払いを止めない", async () => {
  seed(seeded());
  for (const name of ["limit", "max", "n", "count"]) {
    const body = await (await call(`amount_usd=0.01&max_per_tx_usd=1&${name}=10`)).json();
    assert.deepEqual(body.ignored_query, [{ name, did_you_mean: null }], name);
    assert.equal("pay" in body, false, name);
    assert.equal(body.caller_policy.verdict, "ALLOW", name);
  }
  const money = await (await call("max=0.01")).json();
  assert.equal(money.pay, false, "値に小数のある max はお金");
  assert.deepEqual(money.ignored_query, [{ name: "max", did_you_mean: "max_per_tx_usd" }]);
});

test("余分な引数が多くて一覧に載らなくても、お金の上限は見落とさない", async () => {
  seed(seeded());
  const junk = Array.from({ length: 12 }, (_, i) => `x${i}=1`).join("&");
  const body = await (await call(`${junk}&max_usd=0.01`)).json();
  assert.equal(body.ignored_query.some((q: { name: string }) => q.name === "max_usd"), false);
  assert.equal(body.pay, false);
  assert.match(body.answer, /max_usd/);
});
