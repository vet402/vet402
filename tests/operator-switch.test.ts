// 登記前は origin/main と同じ公開文言。登記後は operator-legal-copy の注入で切り替えを試験する。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { renderToStaticMarkup } from "react-dom/server";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { OPERATOR_IS_REGISTERED } from "@/lib/operator";
import {
  assertOperatorRegistrationComplete,
  operatorHowOperatedIntro,
  operatorNoticePriceTaxParagraph,
  operatorPricingTaxSentences,
  operatorSellerLineEn,
  operatorSellerLineJa,
  operatorTermsTaxParagraph,
} from "@/lib/operator-legal-copy";
import { LegalNoticePageContent } from "@/app/legal/notice/page";
import {
  JaLegalNoticePageContent,
  SAMPLE_REGISTERED_OPERATOR_CTX,
} from "@/app/ja/legal/notice/page";
import { CommercialTransactionsDisclosure } from "@/components/legal/CommercialTransactionsDisclosure";
import { paidCheckRails } from "@/lib/paid-check/config";
import { prepaidConfigured } from "@/lib/billing/plans";
import { keylessDailyEnabled } from "@/lib/keyless-daily/config";
import sitemap from "@/app/sitemap";
import { GET as getLlmsFull } from "@/app/llms-full.txt/route";

const ROOT = process.cwd();

function gitShow(path: string): string {
  return execFileSync("git", ["show", `origin/main:${path}`], { encoding: "utf8" });
}

function squash(html: string): string {
  return html.replace(/\s+/g, " ").trim();
}

function hashText(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/** Frozen from origin/main legal notice (登記前の運営者・税の文言). */
const MAIN_NOTICE_INTRO =
  "vet402 (formerly known as Vouch) is developed and operated by KIZUNA Creation, a sole proprietorship established in Japan. The product was renamed in August 2026; the operator, the service, and these pages are otherwise unchanged.";
const MAIN_SELLER =
  "KIZUNA Creation (trade name of a sole proprietorship established in Japan)";
const MAIN_NOTICE_TAX =
  "Prices are in US dollars. The listed price is the full amount charged each billing period; Japan consumption tax is not added on top at checkout. vet402 operates as a consumption-tax-exempt sole proprietorship in Japan and is not registered as a qualified invoice issuer under Japan's invoice system, so qualified invoices cannot be issued. The price that applies is the one shown on the Billing page when you pay.";
const MAIN_TERMS_TAX =
  "Prices on Billing are quoted in US dollars. The amount charged at checkout is the full price; Japan consumption tax is not added on top. vet402 is operated as a consumption-tax-exempt sole proprietorship in Japan and is not registered as a qualified invoice issuer under Japan's invoice system, so qualified invoices cannot be issued.";

test("登記前の印は false のまま", () => {
  assert.equal(OPERATOR_IS_REGISTERED, false);
});

test("登記前: 運営者・販売者・税の文は origin/main の固定値と一致", () => {
  assert.equal(operatorHowOperatedIntro(), MAIN_NOTICE_INTRO);
  assert.equal(operatorSellerLineEn(), MAIN_SELLER);
  assert.equal(operatorNoticePriceTaxParagraph(), MAIN_NOTICE_TAX);
  assert.equal(operatorTermsTaxParagraph(), MAIN_TERMS_TAX);
  const pricing = operatorPricingTaxSentences();
  assert.match(
    pricing.beforeQualified + pricing.qualifiedInvoices,
    /consumption-tax-exempt sole proprietorship/,
  );
});

test("origin/main の notice ソースに凍結した語句がまだある", () => {
  const mainNotice = gitShow("src/app/legal/notice/page.tsx");
  assert.ok(mainNotice.includes(MAIN_NOTICE_INTRO.slice(0, 60)));
  assert.ok(mainNotice.includes("KIZUNA Creation (trade name"));
});

test("登記後に registeredOn か taxSentence が無いと落ちる", () => {
  assert.throws(
  () =>
      assertOperatorRegistrationComplete({
        registered: true,
        facts: {
          registeredOn: null,
          representative: null,
          address: null,
          phone: null,
          taxSentence: "Tax words.",
        },
      }),
    /registeredOn or taxSentence is null/,
  );
});

test("登記後: 会社名だけが現行運営者、KIZUNA と sole proprietorship は移行文だけ", () => {
  const ctx = SAMPLE_REGISTERED_OPERATOR_CTX;
  const intro = operatorHowOperatedIntro(ctx);
  assert.match(intro, /vet402 Inc/);
  assert.match(intro, /Until 2026-12-31, vet402 was operated by KIZUNA Creation, a sole proprietorship in Japan/);
  assert.equal(intro.includes("sole proprietorship established in Japan"), false);
  assert.equal(operatorSellerLineEn(ctx), "vet402 Inc（株式会社vet402）");
  assert.match(operatorNoticePriceTaxParagraph(ctx), /Consumption tax is included/);
});

test("登記後: 英語と日本語のプラン価格の数値が同じ", async () => {
  const ctx = SAMPLE_REGISTERED_OPERATOR_CTX;
  const rails = paidCheckRails();
  const prepaidEnabled = prepaidConfigured();
  const solanaOverage = rails.solana !== null;
  const baseOverage = rails.base !== null;
  const overageOffered = keylessDailyEnabled() && (baseOverage || solanaOverage);
  const en = renderToStaticMarkup(
    CommercialTransactionsDisclosure({
      locale: "en",
      operatorCtx: ctx,
      prepaidEnabled,
      overageOffered,
      baseOverage,
      solanaOverage,
      rails,
    }),
  );
  const ja = renderToStaticMarkup(
    CommercialTransactionsDisclosure({
      locale: "ja",
      operatorCtx: ctx,
      prepaidEnabled,
      overageOffered,
      baseOverage,
      solanaOverage,
      rails,
    }),
  );
  for (const id of ["free", "pro", "scale"] as const) {
    const plan = BILLING_PLANS[id];
    assert.ok(en.includes(`US$${plan.monthlyUsd}`));
    assert.ok(ja.includes(`US$${plan.monthlyUsd}`));
    assert.ok(en.includes(plan.monthlyLimit.toLocaleString("en-US")));
    assert.ok(ja.includes(plan.monthlyLimit.toLocaleString("ja-JP")));
  }
  assert.equal(operatorSellerLineJa(ctx).includes("KIZUNA"), false);
});

test("登記前: Legal Notice の特商法ブロックは origin/main 固定ハッシュと一致", async () => {
  const store = { forceStatic: true, route: "/legal/notice" } as unknown as Parameters<
    typeof workAsyncStorage.run
  >[0];
  const root = await workAsyncStorage.run(store, () => LegalNoticePageContent());
  const html = squash(renderToStaticMarkup(root));
  const section = html.match(/id="commercial-transactions"[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.ok(section.length > 100);
  const fixturePath = `${ROOT}/tests/fixtures/operator-switch-notice-commercial-origin-main.sha256`;
  const expected = readFileSync(fixturePath, "utf8").trim();
  const got = hashText(section);
  assert.equal(got, expected, "commercial-transactions HTML changed from origin/main baseline");
});

test("false のとき /ja/legal/notice は sitemap に無い", async () => {
  const urls = (await sitemap()).map((e) => e.url);
  assert.equal(urls.includes("https://vet402.com/ja/legal/notice"), false);
});

test("llms-full.txt は登記前でも operator 公開名のみ（origin/main の行パターン）", async () => {
  const res = await getLlmsFull(
    new Request("https://vet402.com/llms-full.txt") as import("next/server").NextRequest,
  );
  const body = await res.text();
  const mainRoute = readFileSync("src/app/llms-full.txt/route.ts", "utf8");
  assert.equal(mainRoute.includes("operatorPublicNameEn"), true);
  assert.equal(body.includes("vet402 Inc"), false);
  assert.equal(body.includes("株式会社vet402"), false);
});

test("登記後の日本語特商法頁が描画できる", async () => {
  const store = { forceStatic: true, route: "/ja/legal/notice" } as unknown as Parameters<
    typeof workAsyncStorage.run
  >[0];
  const root = await workAsyncStorage.run(store, () =>
    JaLegalNoticePageContent(SAMPLE_REGISTERED_OPERATOR_CTX),
  );
  const html = squash(renderToStaticMarkup(root));
  assert.match(html, /特定商取引法に基づく表記/);
  assert.match(html, /販売事業者/);
});