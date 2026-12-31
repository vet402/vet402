// ============================================================
// 202 の結果を支払いなしの GET で取りに行く（2026-12-08・async-result-follow.ts）。
//   - 他のホスト・http・認証情報付き URL・他のホストへのリダイレクトには行かない
//   - 支払いヘッダー・署名・認証・cookie を付けない（手元のサーバーで受け取ったヘッダーを照らす）
//   - 届いた 202 は判定で WARN（l1_paid_result_unseen）から外れる。来ない 202 は WARN のまま。売り手を責める数には入らない
//   - スイッチ（runtime_flags.l1_async_result_follow）は既定で止まっていて、止めると 1 件も取りに行かない
//   - 購入の判断（l1-runner.ts・retest-sellers-sql.ts）は deliveredHttpOnlyPredicate（以前の deliveredPredicate と同じ文字列）を使う
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ASYNC_FOLLOW_BLIND_UA,
  ASYNC_FOLLOW_MAX_ATTEMPTS,
  ASYNC_FOLLOW_VET402_UA,
  ASYNC_RESULT_FOLLOW_FLAG,
  asyncFollowEnabled,
  classifyAsyncAnswer,
  fetchAsyncResult,
  isAllowedAsyncTarget,
  nextAsyncMeta,
  pickAsyncTargets,
  runAsyncResultFollow,
  type AsyncCandidate,
  type FetchLike,
} from "@/lib/observatory/async-result-follow";
import { BLIND_L1_USER_AGENT, VET402_L1_USER_AGENT } from "@/lib/observatory/blind-purchase";
import {
  asyncResultDeliveredPredicate,
  deliveredHttpOnlyPredicate,
  deliveredPredicate,
  isDelivered,
  settledResultUnseenPredicate,
} from "@/lib/observatory/delivery";
import {
  assembleSellerFacts,
  l0UnverifiedCauseOf,
  l1NotCountedOf,
  l1SettledNotDeliveredCount,
  l1TimelineOf,
  type ProbeInput,
  type PurchaseInput,
  type SellerFactsInput,
} from "@/lib/decision/seller-facts";
import { decidePayer, l1BasisOf, type PayerOptions } from "@/lib/decision/rules";
import { ASYNC_RESULT_CONTENT_RULES_ROW, ASYNC_RESULT_COUNTED_SINCE_MS, ASYNC_RESULT_RULES_ROW, rulesVersionAt } from "@/lib/decision/rules-version";
import { ASYNC_RESULT_CONTENT_RULE_TEXT, ASYNC_RESULT_RULE_TEXT, decisionRulesTextAt } from "@/lib/decision/rules-text";
import { asyncMetaDeliveredSql } from "@/lib/observatory/delivery";
import { buildAsyncFollowOffSnapshot } from "./helpers/async-follow-off-snapshot";
import { buildRecordSides, recordRowKey } from "@/lib/sellers/board";
import { SIGNED_ROW_STATUSES, type SellerRowFacts } from "@/lib/sellers/fix-modes";

const RES = "https://shop.example-seller.com/v1/tool";
/** 試験の名前は引けないので、公開の IP に解決したことにする（safeFetch の関門は本物のまま通る）。 */
const PUBLIC_DNS = async () => [{ address: "93.184.216.34", family: 4 }];

// ------------------------------------------------------------
// 行き先の規則
// ------------------------------------------------------------

test("行き先: https・同じホスト・認証情報なしだけ", () => {
  assert.equal(isAllowedAsyncTarget("https://shop.example-seller.com/jobs/1", RES), true);
  assert.equal(isAllowedAsyncTarget("https://SHOP.example-seller.com/jobs/1", RES), true);
  assert.equal(isAllowedAsyncTarget("http://shop.example-seller.com/jobs/1", RES), false);
  assert.equal(isAllowedAsyncTarget("https://other.example.net/jobs/1", RES), false);
  assert.equal(isAllowedAsyncTarget("https://evil.shop.example-seller.com/jobs/1", RES), false);
  assert.equal(isAllowedAsyncTarget("https://user:pw@shop.example-seller.com/jobs/1", RES), false);
  assert.equal(isAllowedAsyncTarget("https://user@shop.example-seller.com/jobs/1", RES), false);
  assert.equal(isAllowedAsyncTarget("not a url", RES), false);
});

function recordingFetch(responses: Record<string, () => Response>): { calls: string[]; fetchImpl: FetchLike } {
  const calls: string[] = [];
  return {
    calls,
    fetchImpl: async (url) => {
      calls.push(url);
      const r = responses[url];
      if (!r) throw new Error(`unexpected fetch ${url}`);
      return r();
    },
  };
}

test("行き先が規則に合わなければ GET しない（他のホスト・http・認証情報付き）", async () => {
  for (const url of ["https://other.example.net/jobs/1", "http://shop.example-seller.com/jobs/1", "https://u:p@shop.example-seller.com/jobs/1"]) {
    const f = recordingFetch({});
    const r = await fetchAsyncResult(url, { resourceUrl: RES, blind: false, fetchImpl: f.fetchImpl, resolve: PUBLIC_DNS });
    assert.equal(r.outcome, "refused", url);
    assert.equal(f.calls.length, 0, url);
  }
});

test("他のホスト・http へのリダイレクトは追わない（その先には行かない）", async () => {
  for (const loc of ["https://other.example.net/steal", "http://shop.example-seller.com/jobs/1/plain", "https://u:p@shop.example-seller.com/x"]) {
    const start = "https://shop.example-seller.com/jobs/1";
    const f = recordingFetch({ [start]: () => new Response(null, { status: 302, headers: { location: loc } }) });
    const r = await fetchAsyncResult(start, { resourceUrl: RES, blind: false, fetchImpl: f.fetchImpl, resolve: PUBLIC_DNS });
    assert.equal(r.outcome, "refused", loc);
    assert.deepEqual(f.calls, [start], loc);
  }
});

test("同じホストの https へのリダイレクトは追う（3 回まで）", async () => {
  const a = "https://shop.example-seller.com/jobs/1";
  const b = "https://shop.example-seller.com/jobs/1/result";
  const f = recordingFetch({
    [a]: () => new Response(null, { status: 307, headers: { location: "/jobs/1/result" } }),
    [b]: () => new Response(JSON.stringify({ status: "completed", output: "x" }), { status: 200, headers: { "content-type": "application/json" } }),
  });
  const r = await fetchAsyncResult(a, { resourceUrl: RES, blind: false, fetchImpl: f.fetchImpl, resolve: PUBLIC_DNS });
  assert.equal(r.outcome, "delivered");
  assert.deepEqual(f.calls, [a, b]);

  const loop = "https://shop.example-seller.com/loop";
  const g = recordingFetch({ [loop]: () => new Response(null, { status: 302, headers: { location: loop } }) });
  const r2 = await fetchAsyncResult(loop, { resourceUrl: RES, blind: false, fetchImpl: g.fetchImpl, resolve: PUBLIC_DNS });
  assert.equal(r2.outcome, "error");
  assert.equal(g.calls.length, 4);
});

test("候補: 本文に URL が無い・他のホストの URL・自動アクセス禁止・final は選ばない。ホストごとと全体の上限", () => {
  const base: AsyncCandidate = { id: "1", resourceUrl: RES, bodyHead: '{"poll_url":"/jobs/1"}', blind: false, automatedAccessProhibited: false, prev: null };
  const rows: AsyncCandidate[] = [
    { ...base, id: "no-url", bodyHead: '{"status":"queued"}' },
    { ...base, id: "other-host", bodyHead: '{"poll_url":"https://other.example.net/jobs/1"}' },
    { ...base, id: "http", bodyHead: '{"poll_url":"http://shop.example-seller.com/jobs/1"}' },
    { ...base, id: "prohibited", automatedAccessProhibited: true },
    { ...base, id: "final", prev: { final: true, attempts: 6 } },
    { ...base, id: "a" },
    { ...base, id: "b" },
    { ...base, id: "c" },
  ];
  assert.deepEqual(
    pickAsyncTargets(rows).map((t) => t.row.id),
    ["a", "b"],
  );
  const many: AsyncCandidate[] = Array.from({ length: 30 }, (_, i) => ({
    ...base,
    id: String(i),
    resourceUrl: `https://h${i}.example-seller.com/v1`,
  }));
  assert.equal(pickAsyncTargets(many).length, 12);
});

// ------------------------------------------------------------
// 送るヘッダー（手元のサーバーで照らす）
// ------------------------------------------------------------

async function withLocalServer<T>(fn: (port: number, seen: IncomingHttpHeaders[]) => Promise<T>): Promise<T> {
  const seen: IncomingHttpHeaders[] = [];
  const server = createServer((req, res) => {
    seen.push(req.headers);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "complete", deliverable: "ok" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await fn((server.address() as AddressInfo).port, seen);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** https の URL を手元の http サーバーへ向け直す（ヘッダーと init はそのまま渡す）。 */
function toLocal(port: number): FetchLike {
  return (url, init) => {
    const u = new URL(url);
    return fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, init);
  };
}

const ALLOWED_HEADER_NAMES = new Set([
  // 送るのはこの 2 つだけ
  "accept",
  "user-agent",
  // fetch（undici）が自分で付けるもの
  "host",
  "connection",
  "accept-encoding",
  "accept-language",
  "sec-fetch-mode",
]);

test("支払いヘッダー・署名・認証・cookie を付けない（受け取ったヘッダーを照らす）", async () => {
  await withLocalServer(async (port, seen) => {
    for (const blind of [false, true]) {
      const r = await fetchAsyncResult("https://shop.example-seller.com/jobs/1?token=abc", { resourceUrl: RES, blind, fetchImpl: toLocal(port), resolve: PUBLIC_DNS });
      assert.equal(r.outcome, "delivered");
    }
    assert.equal(seen.length, 2);
    for (const h of seen) {
      for (const name of Object.keys(h)) {
        assert.ok(ALLOWED_HEADER_NAMES.has(name), `unexpected header ${name}`);
        assert.doesNotMatch(name, /pay|x402|sign|auth|cookie|token/i);
      }
      assert.equal(h["x-payment"], undefined);
      assert.equal(h["payment-signature"], undefined);
      assert.equal(h.authorization, undefined);
      assert.equal(h.cookie, undefined);
    }
    // 名乗り: 通常は購入と同じ vet402 の UA、盲検は購入と同じブラウザの UA（vet402 を名乗らない）
    assert.equal(seen[0]["user-agent"], VET402_L1_USER_AGENT);
    assert.equal(seen[1]["user-agent"], BLIND_L1_USER_AGENT);
    assert.doesNotMatch(String(seen[1]["user-agent"]), /vet402/i);
  });
});

test("UA の写しは blind-purchase.ts と同じ文字列", () => {
  assert.equal(ASYNC_FOLLOW_VET402_UA, VET402_L1_USER_AGENT);
  assert.equal(ASYNC_FOLLOW_BLIND_UA, BLIND_L1_USER_AGENT);
});

test("async-result-follow.ts は署名・支払いのモジュールを import しない", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/async-result-follow.ts"), "utf8");
  const imports = [...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  // 網の関門（safe-fetch・pinned-fetch・public-address）は購入と同じものだが、どれも node:dns・node:net・undici しか読まない。
  assert.deepEqual(
    imports.sort(),
    [
      "@/lib/db/client",
      "@/lib/db/pg-errors",
      "@/lib/decision/rules-version",
      "@/lib/net/pinned-fetch",
      "@/lib/net/public-address",
      "@/lib/net/safe-fetch",
      "@/lib/observatory/delivery",
      // 2026-12-09.1: 結果の本文に L2 を当てる純関数（node:crypto だけを読む・下で固定）。
      "@/lib/observatory/l2-check",
      "drizzle-orm",
    ].sort(),
  );
  const l2Deps = [...readFileSync(join(process.cwd(), "src/lib/observatory/l2-check.ts"), "utf8").matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(l2Deps, ["node:crypto"]);
  for (const f of ["src/lib/net/safe-fetch.ts", "src/lib/net/pinned-fetch.ts", "src/lib/net/public-address.ts"]) {
    const deps = [...readFileSync(join(process.cwd(), f), "utf8").matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    for (const d of deps) assert.ok(["./pinned-fetch", "./public-address", "node:dns/promises", "node:net", "undici"].includes(d), `${f} imports ${d}`);
  }
});

// ------------------------------------------------------------
// 本文の分類と記録
// ------------------------------------------------------------

test("分類: 200 でも status が処理中なら届いていない（本番 cc0.company の形）", () => {
  const j = (o: unknown) => ({ httpStatus: 200, contentType: "application/json", bytes: 100, text: JSON.stringify(o) });
  assert.equal(classifyAsyncAnswer(j({ job: { id: "x", status: "processing" } })), "pending");
  // 2026-12-09.1: 完了の語に加えて状態の語以外の中身が要る（空の deliverable・job_id だけは届いていない）。
  assert.equal(classifyAsyncAnswer(j({ status: "complete", deliverable: { url: "https://cdn.example/x.png" } })), "delivered");
  assert.equal(classifyAsyncAnswer(j({ status: "complete", deliverable: {} })), "unknown");
  assert.equal(classifyAsyncAnswer(j({ job_id: "x", status: "completed" })), "unknown");
  assert.equal(classifyAsyncAnswer(j({ status: "failed" })), "failed");
  assert.equal(classifyAsyncAnswer(j({ result: "something" })), "unknown");
  assert.equal(classifyAsyncAnswer({ httpStatus: 404, contentType: "application/json", bytes: 25, text: '{"error":"Job not found"}' }), "gone");
  assert.equal(classifyAsyncAnswer({ httpStatus: 202, contentType: null, bytes: 0, text: "" }), "pending");
  assert.equal(classifyAsyncAnswer({ httpStatus: 500, contentType: null, bytes: 0, text: "" }), "error");
  // JSON でない本文は、中身が何であっても届いたにしない（公開の規則の文「the answer says the job is complete」）。
  assert.equal(classifyAsyncAnswer({ httpStatus: 200, contentType: "image/png", bytes: 2048, text: "\u0089PNG" }), "unknown");
  assert.equal(classifyAsyncAnswer({ httpStatus: 200, contentType: "text/html", bytes: 2048, text: "<html>" }), "unknown");
  assert.equal(classifyAsyncAnswer({ httpStatus: 200, contentType: "image/png", bytes: 0, text: "" }), "unknown");
  // 上限で切れた JSON
  assert.equal(classifyAsyncAnswer({ httpStatus: 200, contentType: "application/json", bytes: 262144, text: '{"status": "complete", "output": "aaaa', truncated: true }), "delivered");
  // 切れていない・JSON でない本文の "status": "complete" の文字列は数えない
  assert.equal(classifyAsyncAnswer({ httpStatus: 200, contentType: "text/plain", bytes: 30, text: 'note "status": "complete" here' }), "unknown");
});

test("記録: 回数を数え、届いた・消えた・回数を使い切ったら final", () => {
  const t = new Date("2026-12-08T00:00:00Z");
  const a = nextAsyncMeta(null, t, { outcome: "pending", httpStatus: 200, bytes: 10, contentType: "application/json" });
  assert.equal(a.attempts, 1);
  assert.equal(a.final, false);
  assert.equal(a.delivered, false);
  assert.equal(a.firstFetchedAt, t.toISOString());
  let m = a;
  for (let i = 2; i <= ASYNC_FOLLOW_MAX_ATTEMPTS; i++) m = nextAsyncMeta(m, new Date(t.getTime() + i * 1000), { outcome: "pending", httpStatus: 200, bytes: 10, contentType: null });
  assert.equal(m.attempts, ASYNC_FOLLOW_MAX_ATTEMPTS);
  assert.equal(m.final, true);
  assert.equal(m.delivered, false);
  assert.equal(m.firstFetchedAt, t.toISOString());
  const d = nextAsyncMeta(a, t, { outcome: "delivered", httpStatus: 200, bytes: 1000, contentType: "application/json" });
  assert.equal(d.delivered, true);
  assert.equal(d.final, true);
  assert.equal(nextAsyncMeta(null, t, { outcome: "gone", httpStatus: 404, bytes: 0, contentType: null }).final, true);
  // 2026-12-09.1: hasContent（結果の本文に状態の語以外の中身があったか）と、gone を数える材料（sawPending・goneStreak・
  // goneFirstAt）を足した。本文と URL は残さない。
  assert.deepEqual(Object.keys(d).sort(), [
    "attempts", "bytes", "contentType", "delivered", "fetchedAt", "final", "firstFetchedAt", "goneFirstAt", "goneStreak", "hasContent", "httpStatus", "outcome", "sawPending",
  ]);
});

// ------------------------------------------------------------
// スイッチ
// ------------------------------------------------------------

type Exec = { execute: (q: unknown) => Promise<unknown> };
function fakeDb(flag: "absent" | "off" | "on" | "missing_table" | "throws"): { db: Exec; executes: number } {
  const state = { executes: 0 };
  const db: Exec = {
    execute: async () => {
      state.executes++;
      if (state.executes === 1) {
        if (flag === "absent") return { rows: [] };
        if (flag === "off") return { rows: [{ enabled: false }] };
        if (flag === "on") return { rows: [{ enabled: true }] };
        if (flag === "missing_table") throw Object.assign(new Error('relation "runtime_flags" does not exist'), { code: "42P01" });
        throw new Error("connection refused");
      }
      return { rows: [] };
    },
  };
  return {
    db,
    get executes() {
      return state.executes;
    },
  };
}

test("スイッチは既定で止まっている（行が無い・false・表が無い・読めない → 1 件も取りに行かない）", async () => {
  assert.equal(ASYNC_RESULT_FOLLOW_FLAG, "l1_async_result_follow");
  for (const flag of ["absent", "off", "missing_table", "throws"] as const) {
    const f = fakeDb(flag);
    let fetched = 0;
    let loaded = 0;
    const s = await runAsyncResultFollow({
      db: f.db as never,
      fetchImpl: async () => {
        fetched++;
        return new Response("{}");
      },
      loadRows: async () => {
        loaded++;
        return [];
      },
    });
    assert.equal(s.enabled, false, flag);
    assert.equal(fetched, 0, flag);
    assert.equal(loaded, 0, flag);
    assert.equal(f.executes, 1, `${flag}: only the flag read`);
  }
  assert.equal((await asyncFollowEnabled(null)).enabled, false);
});

test("スイッチが入っているときだけ取りに行き、行ごとに 1 回書く", async () => {
  const f = fakeDb("on");
  const urls: string[] = [];
  const s = await runAsyncResultFollow({
    db: f.db as never,
    now: () => new Date("2026-12-10T12:00:00Z"),
    resolve: PUBLIC_DNS,
    fetchImpl: async (url) => {
      urls.push(url);
      return new Response(JSON.stringify({ status: "completed", result: { text: "ok" } }), { status: 200, headers: { "content-type": "application/json" } });
    },
    loadRows: async () => [
      { id: "11111111-1111-1111-1111-111111111111", resourceUrl: RES, bodyHead: '{"poll_url":"/jobs/1"}', blind: false, automatedAccessProhibited: false, prev: null },
      { id: "22222222-2222-2222-2222-222222222222", resourceUrl: RES, bodyHead: '{"status":"queued"}', blind: false, automatedAccessProhibited: false, prev: null },
    ],
  });
  assert.equal(s.enabled, true);
  assert.deepEqual(urls, ["https://shop.example-seller.com/jobs/1"]);
  assert.equal(s.fetched, 1);
  assert.deepEqual(s.outcomes, { delivered: 1 });
  assert.equal(f.executes, 2, "flag read + one UPDATE");
});

// ------------------------------------------------------------
// 述語（TS と SQL）・購入の判断を変えない
// ------------------------------------------------------------

test("isDelivered: 202 は結果を取って届いたと確かめた行だけ届いた", () => {
  assert.equal(isDelivered({ status: "settled", httpStatusPaid: 202, payloadNonEmpty: true }), false);
  assert.equal(isDelivered({ status: "settled", httpStatusPaid: 202, payloadNonEmpty: true, asyncResultDelivered: true }), true);
  assert.equal(isDelivered({ status: "settled", httpStatusPaid: 202, asyncResultDelivered: false }), false);
  assert.equal(isDelivered({ status: "settle_claimed", httpStatusPaid: 202, asyncResultDelivered: true }), false);
  assert.equal(isDelivered({ status: "settled", httpStatusPaid: null, asyncResultDelivered: true }), false);
  assert.equal(isDelivered({ status: "settled", httpStatusPaid: 500, asyncResultDelivered: true }), false);
});

const LEGACY_DELIVERED_PV =
  "coalesce((pv.status = 'settled' AND pv.http_status_paid BETWEEN 200 AND 299 AND pv.http_status_paid <> 202 AND pv.payload_non_empty IS DISTINCT FROM false), false)";

test("SQL: deliveredPredicate は届いた 202 を足し、settledResultUnseen は外す。deliveredHttpOnlyPredicate は以前の文字列のまま", () => {
  assert.equal(deliveredHttpOnlyPredicate("pv"), LEGACY_DELIVERED_PV);
  const dp = deliveredPredicate("pu");
  assert.ok(dp.startsWith("coalesce((") && dp.endsWith("), false)"), dp);
  assert.ok(dp.includes("pu.http_status_paid <> 202 AND pu.payload_non_empty IS DISTINCT FROM false"), dp);
  assert.ok(dp.includes(`OR (pu.http_status_paid = 202 AND ${asyncMetaDeliveredSql("pu")})`), dp);
  assert.ok(settledResultUnseenPredicate("pu").includes(`NOT ${asyncResultDeliveredPredicate("pu")}`));
  assert.match(asyncResultDeliveredPredicate("pu"), /pu\.raw_response_meta->'asyncResult'->>'delivered'\) = 'true'/);
  assert.match(asyncResultDeliveredPredicate("pu"), /pu\.http_status_paid = 202/);
});

test("購入の判断（l1-runner.ts・retest-sellers-sql.ts）は deliveredPredicate を呼ばず、取りに行く処理を import しない", () => {
  for (const f of ["src/lib/observatory/l1-runner.ts", "src/lib/observatory/retest-sellers-sql.ts", "src/lib/observatory/l1-long-wait.ts"]) {
    const src = readFileSync(join(process.cwd(), f), "utf8");
    assert.doesNotMatch(src, /\bdeliveredPredicate\(/, f);
    assert.doesNotMatch(src, /async-result-follow/, f);
  }
  const runner = readFileSync(join(process.cwd(), "src/lib/observatory/l1-runner.ts"), "utf8");
  assert.equal((runner.match(/deliveredHttpOnlyPredicate\(/g) ?? []).length, 5); // 2026-12-26: own_chain の候補、2026-12-28: coverage の候補で 1 つずつ増えた
});

// ------------------------------------------------------------
// 判定: 届いた 202 は WARN から外れる。来ない 202 は WARN のまま。売り手を責める数に入らない
// （tests/l1-paid-result-unseen-decision.test.ts と同じ本番の写しと組み立て）
// ------------------------------------------------------------

type FixtureRow = { facts: SellerRowFacts; l2Schema: string | null; latencyMs: number | null; l2Detail?: unknown; bodyHead?: string | null; contentType?: string | null };
type Fixture = {
  endpoint: { id: string; resource_key: string; url: string; method: string | null; status: string; network: string; declared: boolean; declared_schema: unknown; declared_input: unknown };
  probes: { probedAt: string; verdict: string; dialect: string | null; failReason: string | null }[];
  rows: FixtureRow[];
};
const FIX = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/r7-decision-sellers.json"), "utf8")) as { fetchedAt: string; fixtures: Fixture[] };
const NOW = Date.parse(FIX.fetchedAt);

function decisionOf(f: Fixture, rows: FixtureRow[], now = NOW) {
  const facts = rows.map((r) => r.facts);
  const sides = buildRecordSides(facts, now);
  const windowStart = now - 30 * 86_400_000;
  const purchases: PurchaseInput[] = rows
    .filter((r) => Date.parse(r.facts.attemptedAt) > windowStart)
    .sort((a, b) => b.facts.attemptedAt.localeCompare(a.facts.attemptedAt))
    .map((r) => {
      const shown = sides.rows.get(recordRowKey(r.facts.attemptedAt, r.facts.status, r.facts.txHash));
      return {
        attemptedAt: r.facts.attemptedAt,
        status: r.facts.status,
        latencyMs: r.latencyMs,
        httpStatusPaid: r.facts.httpStatusPaid,
        payloadNonEmpty: r.facts.payloadNonEmpty ?? null,
        l2Schema: r.l2Schema,
        l2Detail: (r.l2Detail as PurchaseInput["l2Detail"]) ?? null,
        bodyHead: r.bodyHead ?? null,
        contentType: r.contentType ?? null,
        txHash: r.facts.txHash,
        network: r.facts.network,
        requestMeta: r.facts.meta,
        amountUnits: r.facts.amountUnits ?? null,
        payer: r.facts.payer ?? null,
        settlementConfirmed: r.facts.settlementConfirmed ?? null,
        authNonce: r.facts.authNonce ?? null,
        asyncResultDelivered: r.facts.meta?.asyncDelivered === true,
        sellerView: shown ? { bucket: shown.bucket, modeKey: shown.mode?.key ?? null, held: shown.held, money: shown.money, delivered: shown.bucket === "delivered" } : null,
      };
    });
  const probes: ProbeInput[] = f.probes.map((p) => ({ ...p, priceAmount: "declared", priceAsset: null, payTo: "declared" }));
  const signed = rows.filter((r) => SIGNED_ROW_STATUSES.has(r.facts.status)).map((r) => r.facts.attemptedAt).sort();
  const input: SellerFactsInput = {
    probes,
    purchases,
    settlements30d: { raw: 0, real: 0, test: 0, uniquePayersReal: 0 },
    payees: [],
    declaredSchema: f.endpoint.declared_schema ?? null,
    method: f.endpoint.method,
    declaredInput: f.endpoint.declared_input ?? null,
    lastAttemptAt: purchases[0]?.attemptedAt ?? null,
    lastSignedAttemptAt: signed.at(-1) ?? null,
    lastDeliveredAt: null,
  };
  const factsOut = assembleSellerFacts(input);
  const options: PayerOptions = {
    l1NotCounted: l1NotCountedOf(input, now),
    l0UnverifiedCause: l0UnverifiedCauseOf(probes),
    l1Timeline: l1TimelineOf(input, now),
    now: new Date(now),
  };
  return { d: decidePayer(factsOut, options), basis: l1BasisOf(factsOut, options), facts: factsOut, input, timeline: options.l1Timeline! };
}

const m2m = FIX.fixtures.find((x) => x.endpoint.url === "https://api.m2msentinel.com/v1/dex/metrics")!;
const deliveredRow = m2m.rows.find((r) => r.facts.httpStatusPaid === 200 && r.facts.payloadNonEmpty)!;

/** 配達の後に 202 を 3 回。asyncDelivered を付けた行は、結果を取りに行って届いたと確かめた行。 */
function with202s(asyncDelivered: boolean): FixtureRow[] {
  const t0 = Date.parse(deliveredRow.facts.attemptedAt);
  const extra: FixtureRow[] = [1, 2, 3].map((i) => ({
    ...deliveredRow,
    l2Schema: null,
    l2Detail: null,
    bodyHead: '{"status":"processing","poll_url":"/jobs/1"}',
    facts: {
      ...deliveredRow.facts,
      attemptedAt: new Date(Math.min(t0 + i * 3_600_000, NOW - 60_000 * (100 + i))).toISOString(),
      status: "settled",
      httpStatusPaid: 202,
      payloadNonEmpty: true,
      txHash: "0x" + String(i + 4).repeat(64),
      meta: { ...(deliveredRow.facts.meta ?? {}), paidTimeoutMs: 20000, ...(asyncDelivered ? { asyncDelivered: true } : {}) },
    },
  }));
  return [...extra.reverse(), ...m2m.rows];
}

test("基準: 配達の後の 202（結果を見ていない）は WARN（l1_paid_result_unseen）のまま・売り手を責める数に入らない", () => {
  const r = decisionOf(m2m, with202s(false));
  assert.equal(r.d.recommendation, "WARN", r.d.reason_codes.join(","));
  assert.ok(r.d.reason_codes.includes("l1_paid_result_unseen"));
  assert.ok(!r.d.reason_codes.includes("l1_paid_not_delivered"));
  assert.equal(r.basis.n_paid_undelivered_since_last_delivery, 0);
  assert.equal(r.timeline.n_paid_undelivered_seller_side_since_delivery, 0);
  assert.equal(r.timeline.n_paid_result_unseen_since_delivery, 3);
  assert.equal(l1SettledNotDeliveredCount(r.input, NOW), 0);
});

test("結果を取りに行って届いた 202 は届いたに数え、WARN（l1_paid_result_unseen）から外れる", () => {
  const before = decisionOf(m2m, with202s(false));
  const r = decisionOf(m2m, with202s(true));
  assert.ok(!r.d.reason_codes.includes("l1_paid_result_unseen"), r.d.reason_codes.join(","));
  assert.ok(!r.d.reason_codes.includes("l1_paid_not_delivered"));
  assert.equal(r.d.recommendation, "ALLOW", r.d.reason_codes.join(","));
  assert.equal(r.timeline.n_paid_result_unseen_since_delivery, 0);
  assert.equal(r.facts.l1.n_delivered, before.facts.l1.n_delivered + 3);
  assert.equal(l1SettledNotDeliveredCount(r.input, NOW), 0);
});

// ------------------------------------------------------------
// 版 2026-12-08.2 と、スイッチが止まっているときに公開面が main と同じであること
// ------------------------------------------------------------

test("版: 2026-12-08.2 は発効（2026-12-08T06:00Z）から。直前は 2026-12-08.1。文の 1 文も発効から", () => {
  assert.deepEqual(ASYNC_RESULT_RULES_ROW, { version: "2026-12-08.2", effectiveAtUtc: "2026-12-08T06:00:00.000Z" });
  assert.equal(rulesVersionAt(new Date("2026-12-08T05:59:59.999Z")), "2026-12-08.1");
  assert.equal(rulesVersionAt(new Date("2026-12-08T06:00:00.000Z")), "2026-12-08.2");
  assert.ok(!decisionRulesTextAt(new Date("2026-12-08T05:59:59.999Z")).includes(ASYNC_RESULT_RULE_TEXT.trim()));
  assert.ok(decisionRulesTextAt(new Date("2026-12-08T06:00:00.000Z")).includes(ASYNC_RESULT_RULE_TEXT.trim()));
});

test("スイッチ off: 判定の数と理由の文が origin/main と同じ。違ってよいのは版名と規則の 1 文だけ", () => {
  const expected = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/async-follow-off-main-snapshot.json"), "utf8"));
  const got = JSON.parse(JSON.stringify(buildAsyncFollowOffSnapshot()));
  // 判定（WARN/ALLOW・理由・L1/L2 の数・settledNotDelivered）と理由の文は 1 文字も変わらない。
  assert.deepEqual(got.decisions, expected.decisions);
  // 2026-12-24.3 で足した新しい語だけは main の写しに無い。それ以外の語の文は 1 文字も変わらない。
  // 2026-12-27.2 で受取先の変化の数え方を変えたので、その 2 語の文は名指しで外し、今の文を下で固定する。
  const { l2_conform_binary_media: addedCode, payto_changed_unverified: unverified, payto_changed_declared: declared, l2_example_mismatch: exampleKeys, network_not_delivered: namedNetwork, pay_to_on_public_sanctions_list: sanctioned, ...reasonTextBefore } =
    got.texts.reasonText;
  assert.equal(typeof addedCode, "string");
  // 2026-12-30.1 で足した語も main の写しに無い。
  assert.equal(
    exampleKeys,
    "Each missing key comes from the output example of the seller's 402, and neither that 402 nor the catalog marks it as required.",
  );
  // 2026-12-30.2 で足した語も同じ。
  assert.equal(
    namedNetwork,
    "vet402 has no delivered purchase on the network you named in the last 30 days, and the last delivery was on another network.",
  );
  // 2026-12-31.1 で足した語も同じ。
  assert.equal(
    sanctioned,
    "A recipient shown on this answer matches an entry on a public sanctions list vet402 reads (OFAC SDN digital currency addresses).",
  );
  const { payto_changed_unverified: _u, payto_changed_declared: _d, ...reasonTextOnMain } = expected.texts.reasonText;
  assert.deepEqual(reasonTextBefore, reasonTextOnMain);
  assert.equal(
    unverified,
    "The payTo of this listing differs from the one vet402 saw before, and vet402 shows no delivered purchase to the payTo in use now on that network.",
  );
  assert.equal(
    declared,
    "The new payTo of this listing is a signed verified payee wallet, a registration not tied to this seller, so payto_changed_unverified stays.",
  );
  // 許す差 1: 版名（main は 2026-12-08.1、変更後は 2026-12-08.2、2026-12-09 から 2026-12-09.1）。
  assert.equal(expected.texts.rulesVersion, "2026-12-08.1");
  assert.equal(got.texts.rulesVersion, ASYNC_RESULT_CONTENT_RULES_ROW.version);
  // 許す差 2: 規則の文に足した文（2026-12-08.2 と 2026-12-09.1 の 1 文ずつ）と、その文の頭の版名。これを戻すと main の文と一致する。
  const back = (t: string) => {
    assert.ok(t.includes(ASYNC_RESULT_RULE_TEXT), "the added rule sentence must be present");
    assert.ok(t.includes(ASYNC_RESULT_CONTENT_RULE_TEXT), "the 2026-12-09.1 rule sentence must be present");
    return t
      .replace(ASYNC_RESULT_RULE_TEXT, "")
      .replace(ASYNC_RESULT_CONTENT_RULE_TEXT, "")
      .split(`Rules ${ASYNC_RESULT_CONTENT_RULES_ROW.version} `)
      .join(`Rules ${expected.texts.rulesVersion} `);
  };
  assert.equal(back(got.texts.rules), expected.texts.rules);
  assert.equal(back(got.texts.openapiReasonCodes), expected.texts.openapiReasonCodes);
  // それ以外のキーは無い（差を許す所を増やさない）。
  assert.deepEqual(Object.keys(got).sort(), Object.keys(expected).sort());
  assert.deepEqual(Object.keys(got.texts).sort(), Object.keys(expected.texts).sort());
});

test("発効より前は取りに行かない（スイッチが入っていても）", async () => {
  const f = fakeDb("on");
  let fetched = 0;
  let loaded = 0;
  const s = await runAsyncResultFollow({
    db: f.db as never,
    now: () => new Date(ASYNC_RESULT_COUNTED_SINCE_MS - 1),
    fetchImpl: async () => {
      fetched++;
      return new Response("{}");
    },
    loadRows: async () => {
      loaded++;
      return [];
    },
  });
  assert.equal(s.enabled, false);
  assert.equal(s.reason, "before_rules_effective");
  assert.equal(fetched + loaded, 0);
});

test("SQL: 発効より前の fetchedAt・時刻の読めない行は届いたに数えない（遡って数を変えない）", () => {
  const q = asyncMetaDeliveredSql("pu");
  assert.match(q, /\(pu\.raw_response_meta->'asyncResult'->>'delivered'\) = 'true'/);
  assert.ok(q.includes("(pu.raw_response_meta->'asyncResult'->>'fetchedAt')::timestamptz >= '2026-12-08T06:00:00.000Z'::timestamptz"), q);
  assert.ok(q.includes("->>'fetchedAt') ~ '^\\d{4}-"), q);
  assert.ok(deliveredPredicate("pu").includes(q));
  assert.ok(settledResultUnseenPredicate("pu").includes(q));
});

// ------------------------------------------------------------
// 確認役の指摘 2 件（12/08）: 内部アドレスへの GET を止める・text/plain を status の語なしに届いたにしない
// ------------------------------------------------------------

test("内部アドレス: 169.254.169.254・127.0.0.1:1 へは 1 回も GET しない", async () => {
  for (const [url, res] of [
    ["https://169.254.169.254/latest/meta-data/", "https://169.254.169.254/v1/tool"],
    ["https://127.0.0.1:1/jobs/1", "https://127.0.0.1:1/v1/tool"],
    ["https://127.0.0.1/jobs/1", "https://127.0.0.1/v1/tool"],
    ["https://[::1]/jobs/1", "https://[::1]/v1/tool"],
    ["https://10.0.0.5/jobs/1", "https://10.0.0.5/v1/tool"],
  ] as const) {
    let calls = 0;
    const r = await fetchAsyncResult(url, {
      resourceUrl: res,
      blind: false,
      resolve: PUBLIC_DNS,
      fetchImpl: async () => {
        calls++;
        return new Response("{}");
      },
    });
    assert.equal(r.outcome, "refused", url);
    assert.equal(calls, 0, url);
  }
});

test("ポートは 443 だけ（同じホストでも :8443 や :1 には行かない）", async () => {
  assert.equal(isAllowedAsyncTarget("https://shop.example-seller.com:443/jobs/1", RES), true);
  assert.equal(isAllowedAsyncTarget("https://shop.example-seller.com:8443/jobs/1", RES), false);
  let calls = 0;
  const r = await fetchAsyncResult("https://shop.example-seller.com:1/jobs/1", {
    resourceUrl: "https://shop.example-seller.com:1/v1/tool",
    blind: false,
    resolve: PUBLIC_DNS,
    fetchImpl: async () => {
      calls++;
      return new Response("{}");
    },
  });
  assert.equal(r.outcome, "refused");
  assert.equal(calls, 0);
});

test("DNS の解決先が内部（rebinding）なら GET しない", async () => {
  for (const address of ["127.0.0.1", "169.254.169.254", "10.1.2.3", "192.168.0.1", "::1"]) {
    let calls = 0;
    const r = await fetchAsyncResult("https://shop.example-seller.com/jobs/1", {
      resourceUrl: RES,
      blind: false,
      resolve: async () => [{ address, family: address.includes(":") ? 6 : 4 }],
      fetchImpl: async () => {
        calls++;
        return new Response("{}");
      },
    });
    assert.equal(r.outcome, "refused", address);
    assert.equal(calls, 0, address);
  }
});

test("同じホストへのリダイレクトでも、解決先が内部に変わったら次のホップへは行かない", async () => {
  const calls: string[] = [];
  let n = 0;
  const r = await fetchAsyncResult("https://shop.example-seller.com/jobs/1", {
    resourceUrl: RES,
    blind: false,
    // 1 回目は公開の IP、2 回目（リダイレクトの先）は内部の IP を返す名前
    resolve: async () => (n++ === 0 ? [{ address: "93.184.216.34", family: 4 }] : [{ address: "127.0.0.1", family: 4 }]),
    fetchImpl: async (url) => {
      calls.push(url);
      return new Response(null, { status: 302, headers: { location: "/jobs/1/result" } });
    },
  });
  assert.equal(r.outcome, "refused");
  assert.deepEqual(calls, ["https://shop.example-seller.com/jobs/1"]);
});

test("text/plain の 200 は status の語が無ければ届いたにしない（processing・Job still running）。final にもしない", async () => {
  for (const text of ["processing", "Job still running", "OK", "here is your result: 42"]) {
    const f = recordingFetch({
      "https://shop.example-seller.com/jobs/1": () => new Response(text, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } }),
    });
    const r = await fetchAsyncResult("https://shop.example-seller.com/jobs/1", { resourceUrl: RES, blind: false, fetchImpl: f.fetchImpl, resolve: PUBLIC_DNS });
    assert.notEqual(r.outcome, "delivered", text);
    assert.ok(r.outcome === "pending" || r.outcome === "unknown", `${text}: ${r.outcome}`);
    const m = nextAsyncMeta(null, new Date("2026-12-10T00:00:00Z"), r);
    assert.equal(m.delivered, false, text);
    assert.equal(m.final, false, text);
  }
  assert.equal(classifyAsyncAnswer({ httpStatus: 200, contentType: "text/plain", bytes: 10, text: "processing" }), "pending");
  assert.equal(classifyAsyncAnswer({ httpStatus: 200, contentType: "text/plain", bytes: 17, text: "Job still running" }), "pending");
});
