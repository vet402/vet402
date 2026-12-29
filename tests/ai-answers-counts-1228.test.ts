// 件数を言う文は、何を数えた数かが文だけで分かる（2026-12-28）。
// 「N 回払って M 回届いた」の残りを、使える答えが無かった数と、それ以外に分ける。どの口でも、文の数を足すと試行の数になる。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildAfterPay, type AfterPayDeps, type PaymentRead } from "@/lib/after-pay/check";
import { beforePaySummary, type BeforePayInput } from "@/lib/answer-summary/before-pay";
import { testCountsText, unjudgedAttempts } from "@/lib/answer-summary/summary";
import { FIND_RULE } from "@/lib/find/find-handler";
import { KYS_DISCLAIMER } from "@/lib/kys/build-response";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { TOOL_TEXT } from "@/lib/mcp/text";
import { shortFindText, type FindRow } from "@/lib/short-url/find-answer";
import { shortTxText } from "@/lib/short-url/tx-answer";
import { urlPrefixAnswerText } from "@/lib/url-prefix/answer";

type Counts = { n: number; d: number; u: number };
const GRID: Counts[] = [];
for (let n = 0; n <= 9; n++) for (let d = 0; d <= n; d++) for (let u = 0; u <= n - d; u++) GRID.push({ n, d, u });
const label = (c: Counts) => `${c.n}/${c.d}/${c.u}`;

const BASE = "eip155:8453";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const SELLER = `0x${"22".repeat(20)}`;
const TX = `0x${"ab".repeat(32)}`;
const URL_A = "https://seller.example/v1/x";
const RECORD = "https://vet402.com/observatory/e/00000000-0000-4000-8000-000000000001";
const REST = "had no confirmed payment, or a result vet402 could not judge or caused itself";

const before = (c: Counts, mouth: "rest" | "mcp" = "rest") =>
  beforePaySummary(
    {
      recommendation: "WARN", not_in_catalog: false, reason_codes: [], reasons: [], pay_to_flags: [], verified_pay_to_by_network: [], verified_terms: null,
      delivery: { paid_attempts: c.n, delivered: c.d, settled_not_delivered: c.u, window_days: 30 },
    } satisfies BeforePayInput,
    { mouth },
  );

/** 払った網だけの数（network あり）と、網をまたぐ数（null）の両方。 */
const after = (c: Counts, network: string | null) =>
  buildAfterPay({ network: BASE, transaction: TX, payer: null, url: URL_A, method: "GET" }, {
    now: () => new Date("2026-12-28T00:00:00.000Z"),
    proof: async () => ({ found: true, network: BASE, tx: TX, status: "confirmed", block: "1", from: `0x${"11".repeat(20)}`, to: SELLER, asset: USDC, amount: "7000", ambiguous: false, payer_found: null, assets_read: ["USDC"], explorer: null, as_of: "2026-12-28T00:00:00.000Z" }) as never as PaymentRead,
    listingsByUrl: async () => [{ ref: { endpoint_id: "e", resource_id: "r", observatory_id: "00000000-0000-4000-8000-000000000001", canonical_url: URL_A, method: "GET", payee_id: `${BASE}:${SELLER}`, catalog_status: "listed", first_seen: null, last_seen: null }, accepts: [] }],
    listingsByTx: async () => [],
    listingsByPayee: async () => [],
    pastPayees: async () => [],
    delivery: async () => ({
      field: { paidAttempts30d: c.n, delivered30d: c.d, settledNotDelivered30d: c.u, deliveryRateLowerBps30d: null, deliveryRateBand30d: "insufficient", lastAttemptAt30d: null, lastDeliveredAt30d: null, recordUrl: RECORD, network },
      purchase_networks: [BASE],
    }),
  } satisfies AfterPayDeps);

const prefix = (c: Counts) =>
  urlPrefixAnswerText(
    {
      evidence_age: null, method: "GET", not_in_catalog: false, recommendation: "WARN", reason_codes: [], reasons: [], verified_terms: null, pay_to_flags: [], l1_purchases: [],
      delivery: { paid_attempts: c.n, delivered: c.d, settled_not_delivered: c.u, result_unseen: 0, last_attempt_at: null, window_days: 30 }, record_url: RECORD, as_of: "2026-12-28T00:00:00.000Z",
    } as unknown as CheckSellerOutput,
    URL_A,
    false,
  );

/** 文に書いてある数だけから、試行・届いた・使える答えが無い・残りを読み戻す。 */
const num = (text: string, re: RegExp): number => Number(re.exec(text)?.[1] ?? 0);
function same(text: string, c: Counts, read: { n: RegExp; d: RegExp; u: RegExp; rest: RegExp }, where: string) {
  const got = { n: num(text, read.n), d: num(text, read.d), u: num(text, read.u), rest: num(text, read.rest) };
  assert.deepEqual(got, { ...c, rest: c.n - c.d - c.u }, `${where} ${label(c)}: ${text}`);
  assert.equal(got.d + got.u + got.rest, got.n, `${where} ${label(c)}`);
}

const TESTS = { n: /: (\d+) paid attempts?,/, d: / (\d+) delivered/, u: / (\d+) settled without a usable response/, rest: new RegExp(`, and (\\d+) ${REST}`) };

test("check・decision・MCP: summary.answer と record.tests の数は、足すと試行の数になる", () => {
  for (const c of GRID) {
    const s = before(c);
    // 数の文は MCP の答えだけにある。REST は answer と delivery が同じ数を言う。
    assert.equal("tests" in s.record, false);
    same(before(c, "mcp").record.tests!, c, TESTS, "tests");
    if (c.n === 0) assert.match(s.answer, / This record shows no paid attempt here in the last 30 days\.$/);
    else if (c.n === 1) assert.ok(s.answer.endsWith(` Its one paid attempt here in the last 30 days ${c.d ? "delivered" : c.u ? "settled without a usable response" : REST}.`), s.answer);
    else same(s.answer, c, { n: /made (\d+) paid attempts/, d: /and (\d+) delivered/, u: /(\d+) settled without a usable response\./, rest: new RegExp(`(\\d+) ${REST}\\.`) }, "answer");
  }
});

test("after-pay・返金の根拠の文・/tx: どの網の数え方でも同じ", async () => {
  for (const c of GRID.filter((x) => x.n <= 5)) for (const network of [BASE, null]) {
    const out = await after(c, network);
    same(out.summary.record.tests, c, TESTS, "after-pay");
    // 届いた記録だけの時は、売り手に送る文に数を書かない（delivery の欄には出る）。
    if (out.delivery.status === "delivered") assert.doesNotMatch(out.refund_basis.summary!, /Delivery record/);
    else same(out.refund_basis.summary!, c, { n: /vet402 made (\d+) paid requests? to this listing itself/, d: /Delivered with a non-empty 2xx: (\d+)\./, u: /Paid without that: (\d+)\./, rest: /In the other (\d+), vet402 confirmed no payment, could not judge the result, or caused it itself\./ }, "refund_basis");
    const line = shortTxText(out, { network: BASE, transaction: TX }, null, false).split("\n").find((l) => l.startsWith("Tests: "))!;
    assert.equal(line, `Tests: ${out.summary.record.tests}`);
  }
});

test("URL の前に vet402.com/ を付ける口: Paid tests の行も同じ", () => {
  for (const c of GRID) {
    const line = prefix(c).split("\n").find((l) => l.startsWith("Paid tests: "))!;
    if (c.n === 0) assert.equal(line, "Paid tests: 0 in the last 30 days");
    else same(line, c, { n: /of (\d+) delivered/, d: /: (\d+) of/, u: /\. (\d+) settled without a usable response/, rest: new RegExp(`\\. (\\d+) ${REST}$`) }, "prefix");
  }
});

test("/find: 届いていない試しのある行が 1 つでもあれば、残りが何かを 1 度だけ言う", () => {
  const row = (d: number, n: number): FindRow => ({
    url: "https://a.example/v1/weather", price_usd: 0.01, network: BASE, delivered_30d: d, paid_attempts_30d: n, last_delivered_at: "2026-12-27T06:30:00.000Z", last_paid_test_at: null, record_url: RECORD,
    check: { recommendation: "ALLOW" }, call_with: { method: "GET", url: "https://a.example/x", query: null, body: null, source: null, reason: null },
  });
  const notes = (rows: FindRow[]) => shortFindText({ alternatives: rows }, "weather", false).split(`A paid test that did not count as delivered may have ${REST}.`).length - 1;
  for (let n = 1; n <= 9; n++) for (let d = 1; d <= n; d++) assert.equal(notes([row(3, 3), row(d, n)]), d < n ? 1 : 0, `${d}/${n}`);
  assert.equal(notes([row(4, 5), row(8, 9)]), 1);
});

test("find・kys・MCP の説明は、試行の数に何が入るかを言う", () => {
  const says = "counts payments vet402 signed, including ones with no confirmed payment and results it could not judge or caused itself.";
  for (const text of [FIND_RULE, TOOL_TEXT.find_x402_sellers.detail]) assert.ok(text.includes(`paid_attempts_30d ${says}`));
  assert.ok(KYS_DISCLAIMER.includes(`attempts ${says}`));
});

test("残りの数は負にならず、残りが無い時は残りの話をしない", () => {
  assert.equal(unjudgedAttempts(1, 1, 1), 0);
  assert.equal(testCountsText(1, 1, 0), "1 paid attempt, 1 delivered, 0 settled without a usable response");
});

// 新しい文が残りを言わずに試行の数を出したら、ここで落ちる。足す時は上の試験にその口を入れてから数を直す。
test("答えの文で試行の数を差し込む所は、上で見た所だけ", () => {
  const found: Record<string, number> = {};
  const walk = (dir: string): string[] => readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
  for (const dir of ["answer-summary", "after-pay", "short-url", "url-prefix", "find", "kys", "mcp", "decision", "answer"]) {
    for (const file of walk(`src/lib/${dir}`)) {
      if (!/\.tsx?$/.test(file)) continue;
      const src = readFileSync(join(process.cwd(), file), "utf8").replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");
      const hits = src.match(/\$\{[^}]*(?:paid_?attempts|testCountsText|n_attempts)[^}]*\}|\$\{n\} paid /gi)?.length ?? 0;
      if (hits > 0) found[file.replace("src/lib/", "")] = hits;
    }
  }
  assert.deepEqual(found, {
    "answer-summary/summary.ts": 2, // paidAttemptsText と testCountsText
    "answer-summary/before-pay.ts": 3, // 届かなかった試しの答えの番号を言う文と、 summary.answer と record.tests
    "after-pay/summary.ts": 1, // record.tests（/tx も同じ値）
    "after-pay/check.ts": 2, // refund_basis.summary（網だけの数・網をまたぐ数）
    "url-prefix/answer.ts": 1,
    "short-url/find-answer.ts": 1,
  });
});
