// ============================================================
// pay.sh カタログ配達一覧（pay-skills-listings.ts・2026-11-24）。
// ============================================================
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import {
  PAY_SKILLS_LISTINGS,
  PAY_SKILLS_LISTINGS_FILE,
  PAY_SKILLS_SOURCE,
  parsePaySkillsListings,
  paySkillsFetchResult,
  paySkillsExampleBody,
} from "@/lib/observatory/pay-skills-listings";
import { PAYSH_PINNED_PURCHASES } from "@/lib/observatory/pay-skills-pinned-data";
import { PINNED_PURCHASES, pinnedPurchaseMetaOf } from "@/lib/observatory/pinned-purchases";
import { feedListedIn, LISTED_IN_CASE_SQL } from "@/lib/delivery/listed-in";
import { parseDeliverySellersQuery } from "@/lib/delivery/sellers-feed-query";
import { selectPaidRequestBody } from "@/lib/observatory/declared-input-rules";
import { SOLANA_DAILY_CAP_USD_DEFAULT, solanaDailyCapUnits } from "@/lib/observatory/budget";
import { SOLANA_MAINNET_CAIP2 } from "@/lib/observatory/sol402-payer";
import { parseCsvRows, excludeReason, sideEffectReason } from "../scripts/build-paysh-catalog.mjs";

const ROOT = process.cwd();
const EXCLUDED_CSV = join(ROOT, "data/pay-skills/paysh_excluded.csv");

test("parseCsvRows: 引用符内の改行は1レコードとして読む", () => {
  const rows = parseCsvRows('order,endpoint,method\n42,"/v1/x\n/y",POST\n');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1], ["42", "/v1/x\n/y", "POST"]);
});

test("除外: POST /v0/pods と GET /air/orders", () => {
  assert.equal(excludeReason("POST", "/v0/pods"), "keyword:create");
  assert.equal(excludeReason("GET", "/air/orders/ord_x"), null);
});

test("一覧は規則どおりに読め、件数が purchase_plan の残りと一致する", () => {
  const items = parsePaySkillsListings(PAY_SKILLS_LISTINGS);
  assert.equal(items.length, PAY_SKILLS_LISTINGS.length);
  assert.equal(PAYSH_PINNED_PURCHASES.length, PAY_SKILLS_LISTINGS.length);
  assert.equal(items.length, 349); // 2026-11-25: 350 → 349, paysponge/textbelt POST /text (SMS) left out
  assert.equal(PAY_SKILLS_SOURCE, "pay_skills");
  assert.ok(readFileSync(join(ROOT, PAY_SKILLS_LISTINGS_FILE), "utf8").includes("export const PAY_SKILLS_LISTINGS"));
});

test("catalogOrder は CSV の order 順（昇順）", () => {
  let prev = 0;
  for (const row of PAY_SKILLS_LISTINGS) {
    assert.ok(row.catalogOrder > prev, `order not increasing at ${row.url}`);
    prev = row.catalogOrder;
  }
});

test("除外規則: 残す読み取り系（3件）は一覧に含まれる", () => {
  const urls = PAY_SKILLS_LISTINGS.map((l) => l.url);
  assert.ok(urls.some((u) => u.includes("/v4/wallets/top-traders")), "vybe top-traders");
  assert.ok(urls.some((u) => u.includes("/x402/token/v1/transfer/total")), "birdeye transfer/total");
  assert.ok(urls.some((u) => u.includes("/v4/wallets/batch/token-balances")), "vybe batch token-balances");
});

test("除外規則: 変更系は paysh_excluded に載る（pods は create）", () => {
  const ex = readFileSync(EXCLUDED_CSV, "utf8");
  assert.ok(ex.includes("/v4/wallets/util/close-token-accounts") && ex.includes("keyword:close-"), "close-token-accounts");
  assert.ok(ex.includes("/v4/wallets/util/withdraw-mev") && ex.includes("keyword:withdraw"), "withdraw-mev");
  assert.ok(ex.includes("/api/book") && ex.includes("keyword:book"), "book");
  assert.ok(ex.includes("createTask") && ex.includes("keyword:create"), "create");
  assert.ok(ex.includes("/v0/pods") && ex.includes("keyword:create"), "pods as create");
  assert.ok(!ex.includes("keyword:email"), "no noun email keyword");
  assert.ok(!ex.includes("keyword:order"), "no noun order keyword");
});

test("除外規則: contactcenterai（CSV 改行1行）と GET /air/orders は一覧に残る", () => {
  const urls = PAY_SKILLS_LISTINGS.map((l) => l.url);
  assert.ok(urls.some((u) => u.includes("contactcenterai") && u.includes("/ccai/app/")), "contactcenterai");
  assert.ok(urls.some((u) => u.includes("/air/orders/")), "air orders GET");
});

test("FactGate の予約は先頭のまま（weather-forecast）", () => {
  assert.ok(PINNED_PURCHASES[0]!.url.includes("weather-forecast"));
  assert.ok(PINNED_PURCHASES[0]!.reason.includes("FactGate"));
  const presign = PINNED_PURCHASES.find((p) => p.reason === "presign-gate-2611");
  assert.ok(presign);
  assert.deepEqual(pinnedPurchaseMetaOf(presign!).pinnedPurchaseReason, "presign-gate-2611");
  assert.equal(presign!.approvedAt, "2026-11-23T23:25:00.000Z");
  assert.equal(presign!.requestedBy, "solana-paysh special session (pay.sh catalog delivery report)");
});

test("Solana 別枠: 一覧の先頭だけを買っても $2 を超えない（quoted 合計の検算）", () => {
  assert.equal(SOLANA_DAILY_CAP_USD_DEFAULT, 2);
  const cap = solanaDailyCapUnits();
  let spent = 0n;
  let n = 0;
  for (const row of PAY_SKILLS_LISTINGS) {
    if (row.network !== SOLANA_MAINNET_CAIP2) continue;
    const next = spent + BigInt(row.amount);
    if (next > cap) break;
    spent = next;
    n++;
  }
  assert.ok(n >= 1);
  assert.ok(spent <= cap);
});

test("取得は常に完全・listed_in pay_skills", () => {
  const result = paySkillsFetchResult();
  assert.equal(result.complete, true);
  assert.equal(feedListedIn(PAY_SKILLS_SOURCE), "pay_skills");
  assert.match(LISTED_IN_CASE_SQL, /WHEN 'pay_skills' THEN 'pay_skills'/);
  const q = parseDeliverySellersQuery(new URLSearchParams("listed_in=pay_skills"));
  assert.equal(typeof q, "object");
  if (typeof q !== "object") return;
  assert.equal(q.listedIn, "pay_skills");
});

test("POST 本文: pay_skills_example は operator の次", () => {
  const empty = { body: "{}", source: "empty" as const };
  const example = '{"q":1}';
  assert.deepEqual(selectPaidRequestBody({ declared: empty, operatorExample: null, paySkillsExample: example }), {
    body: example,
    source: "pay_skills_example",
  });
  const firstPost = PAY_SKILLS_LISTINGS.find((l) => l.method === "POST");
  assert.ok(firstPost);
  assert.notEqual(paySkillsExampleBody(firstPost!.url), null);
});

test("同期は catalog-sync-aux に載る", () => {
  const route = readFileSync(join(ROOT, "src/app/api/cron/catalog-sync-aux/route.ts"), "utf8");
  assert.ok(route.includes("await syncPaySkillsListings()"));
  const openapi = readFileSync(join(ROOT, "docs/openapi.yaml"), "utf8");
  assert.ok(openapi.includes("enum: [bazaar, circle, mpp, operator, pay_skills]"));
});
test("SMS を送る口（paysponge/textbelt POST /text）は除外され、予約にも出品にも無い", async () => {
  assert.equal(sideEffectReason("paysponge/textbelt", "POST", "/text"), "side_effect:sms_send");
  assert.equal(sideEffectReason("paysponge/textbelt", "GET", "/text"), null);
  const { PAYSH_PINNED_PURCHASES } = await import("../src/lib/observatory/pay-skills-pinned-data");
  const { PAY_SKILLS_LISTINGS } = await import("../src/lib/observatory/pay-skills-listings");
  assert.ok(!PAYSH_PINNED_PURCHASES.some((p) => p.url === "https://api.paysponge.com/text"));
  assert.ok(!PAY_SKILLS_LISTINGS.some((l) => l.url === "https://api.paysponge.com/text"));
});
