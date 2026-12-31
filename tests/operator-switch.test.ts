// 登記前は、英語の /legal/notice の4文の主語を vet402 に変えた所だけが main と違う（その変更の前に、支払いの設定6通りで main の描画と全文一致を確かめた）。登記後は operator-legal-copy の注入で切り替えを試験する。
import { test } from "node:test";
import assert from "node:assert/strict";
import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BILLING_PLANS, PREPAID_PACKS } from "@/lib/billing/plans";
import { OPERATOR_IS_REGISTERED } from "@/lib/operator";
import {
  assertOperatorRegistrationComplete,
  operatorHowOperatedIntro,
  operatorNoticePriceTaxParagraph,
  operatorPricingTaxSentences,
  operatorSellerLineEn,
  operatorSellerLineJa,
  operatorTermsTaxParagraph,
  type OperatorLegalContext,
} from "@/lib/operator-legal-copy";
import { LegalNoticePageContent } from "@/app/legal/notice/page";
import { JaLegalNoticePageContent } from "@/app/ja/legal/notice/page";
import { TermsPageContent } from "@/app/legal/terms/page";
import { CommercialTransactionsDisclosure } from "@/components/legal/CommercialTransactionsDisclosure";
import { paidCheckRails } from "@/lib/paid-check/config";
import { prepaidConfigured } from "@/lib/billing/plans";
import { keylessDailyEnabled } from "@/lib/keyless-daily/config";
import sitemap from "@/app/sitemap";
import { GET as getLlmsFull } from "@/app/llms-full.txt/route";
import { priorityRetestPriceLabel } from "@/lib/observatory/priority-retest-price";
import { overagePriceUsdcLabel } from "@/lib/keyless-daily/config";

const SAMPLE_REGISTERED_OPERATOR_CTX: OperatorLegalContext = {
  registered: true,
  facts: {
    registeredOn: "2026-12-31",
    representative: null,
    address: null,
    phone: null,
    taxSentenceEn: "Consumption tax is included in the displayed US dollar prices.",
    taxSentenceJa: "表示された米ドル価格に消費税は含まれています。",
  },
};

function squash(html: string): string {
  return html.replace(/\s+/g, " ").trim();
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
const PRICING_TAX_FULL =
  "Paid plans bill through Stripe in US dollars after an API key exists. The price shown on Billing when checkout completes is the full charge. Japan consumption tax is not added on checkout. vet402 operates as a consumption-tax-exempt sole proprietorship in Japan and is not registered as a qualified invoice issuer. Qualified invoices cannot be issued.";

test("登記前の印は false のまま", () => {
  assert.equal(OPERATOR_IS_REGISTERED, false);
});

test("登記前: 運営者・販売者・税の文は origin/main の固定値と一致", () => {
  assert.equal(operatorHowOperatedIntro(), MAIN_NOTICE_INTRO);
  assert.equal(operatorSellerLineEn(), MAIN_SELLER);
  assert.equal(operatorNoticePriceTaxParagraph(), MAIN_NOTICE_TAX);
  assert.equal(operatorTermsTaxParagraph(), MAIN_TERMS_TAX);
  const pricing = operatorPricingTaxSentences();
  assert.equal(pricing.beforeQualified + pricing.qualifiedInvoices, PRICING_TAX_FULL);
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
          taxSentenceEn: "Tax words.",
          taxSentenceJa: "税の文。",
        },
      }),
    /registeredOn or taxSentence is null/,
  );
});

test("登記後に taxSentenceEn が null でも落ちる", () => {
  assert.throws(
    () =>
      assertOperatorRegistrationComplete({
        registered: true,
        facts: {
          registeredOn: "2026-12-31",
          representative: null,
          address: null,
          phone: null,
          taxSentenceEn: null,
          taxSentenceJa: "税の文。",
        },
      }),
    /registeredOn or taxSentence is null/,
  );
});

test("登記後に taxSentenceJa が null でも落ちる", () => {
  assert.throws(
    () =>
      assertOperatorRegistrationComplete({
        registered: true,
        facts: {
          registeredOn: "2026-12-31",
          representative: null,
          address: null,
          phone: null,
          taxSentenceEn: "Tax words.",
          taxSentenceJa: null,
        },
      }),
    /registeredOn or taxSentence is null/,
  );
});

test("登記後: 会社名だけが現行運営者、KIZUNA と sole proprietorship は移行文だけ", () => {
  const ctx = SAMPLE_REGISTERED_OPERATOR_CTX;
  const intro = operatorHowOperatedIntro(ctx);
  assert.match(intro, /vet402 Inc（株式会社vet402）/);
  assert.match(intro, /Until 2026-12-31, vet402 was operated by KIZUNA Creation, a sole proprietorship in Japan/);
  assert.equal(intro.includes("sole proprietorship established in Japan"), false);
  assert.equal(intro.includes("otherwise unchanged"), false);
  assert.equal(operatorSellerLineEn(ctx), "vet402 Inc（株式会社vet402）");
  assert.match(operatorNoticePriceTaxParagraph(ctx), /Consumption tax is included/);
  assert.equal(operatorNoticePriceTaxParagraph(ctx).includes("not added on top"), false);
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
      showSectionHeading: false,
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
  assert.equal(ja.includes("None from vet402"), false);
  assert.ok(ja.includes("vet402 からの追加費用はありません。"));
  if (prepaidEnabled) {
    for (const id of ["pack5", "pack20"] as const) {
      const pack = PREPAID_PACKS[id];
      assert.ok(ja.includes(pack.credits.toLocaleString("ja-JP")));
    }
  }
  assert.ok(ja.includes(priorityRetestPriceLabel()));
  assert.ok(ja.includes(overagePriceUsdcLabel()));
});

test("登記前: 鍵なし支払い方法に No card とカードはありませんがある", () => {
  const rails = paidCheckRails();
  const prepaidEnabled = prepaidConfigured();
  const en = squash(
    renderToStaticMarkup(
      CommercialTransactionsDisclosure({
        locale: "en",
        prepaidEnabled,
        overageOffered: true,
        baseOverage: true,
        solanaOverage: false,
        rails,
      }),
    ),
  );
  const ja = squash(
    renderToStaticMarkup(
      CommercialTransactionsDisclosure({
        locale: "ja",
        prepaidEnabled,
        overageOffered: true,
        baseOverage: true,
        solanaOverage: false,
        rails,
        showSectionHeading: false,
      }),
    ),
  );
  assert.ok(en.includes("Payment method.</strong> No card."));
  assert.ok(
    en.includes("No card. /api/v1/check takes USDC on Base (eip155:8453) over x402 only."),
  );
  assert.ok(ja.includes("支払い方法。</strong> カードはありません。"));
  assert.ok(ja.includes("/api/v1/check は x402 で Base（eip155:8453）の USDC だけを受けます。"));
});

test("false のとき /ja/legal/notice は sitemap に無い", async () => {
  const urls = (await sitemap()).map((e) => e.url);
  assert.equal(urls.includes("https://vet402.com/ja/legal/notice"), false);
});

test("false のとき /ja/legal/notice は notFound", async () => {
  const { default: Page, generateMetadata } = await import("@/app/ja/legal/notice/page");
  await assert.rejects(() => Page(), (err: unknown) => {
    const digest = String((err as { digest?: string }).digest ?? "");
    return digest.includes("404");
  });
  assert.throws(() => generateMetadata(), (err: unknown) => {
    const digest = String((err as { digest?: string }).digest ?? "");
    return digest.includes("404");
  });
});

test("登記前: /legal/notice・/legal/terms・/llms-full.txt に会社名と移行の文は出ない", async () => {
  const draw = async (route: string, page: () => Promise<ReactElement> | ReactElement) =>
    squash(renderToStaticMarkup(await workAsyncStorage.run({ forceStatic: true, route } as unknown as Parameters<typeof workAsyncStorage.run>[0], page)));
  const terms = await draw("/legal/terms", () => TermsPageContent());
  assert.ok(terms.includes(MAIN_TERMS_TAX.replaceAll("'", "&#x27;")));
  const llms = await (await getLlmsFull(new Request("https://vet402.com/llms-full.txt") as import("next/server").NextRequest)).text();
  for (const text of [terms, llms, await draw("/legal/notice", () => LegalNoticePageContent())]) {
    assert.ok(text.length > 1000);
    assert.doesNotMatch(text, /vet402 Inc|株式会社vet402|vet402 was operated by/);
  }
});

test("登記後の日本語の税は taxSentenceJa そのもの", () => {
  assert.equal(
    operatorNoticePriceTaxParagraph(SAMPLE_REGISTERED_OPERATOR_CTX, "ja"),
    "表示価格は米ドルです。各請求期間に請求する額は、表示された全額です。表示された米ドル価格に消費税は含まれています。 適用される価格は、支払う時に Billing の頁に出ている価格です。",
  );
});

test("登記後の notice 全文で KIZUNA と sole proprietorship は移行の1文だけ", async () => {
  const store = { forceStatic: true, route: "/legal/notice" } as unknown as Parameters<
    typeof workAsyncStorage.run
  >[0];
  const root = await workAsyncStorage.run(store, () =>
    LegalNoticePageContent(SAMPLE_REGISTERED_OPERATOR_CTX),
  );
  const html = squash(renderToStaticMarkup(root));
  const marker = "Until 2026-12-31, vet402 was operated by KIZUNA Creation, a sole proprietorship in Japan.";
  assert.equal(html.split("KIZUNA Creation").length - 1, 1);
  assert.equal(html.split("sole proprietorship").length - 1, 1);
  assert.ok(html.includes(marker));
  assert.ok(html.includes("vet402 Inc（株式会社vet402）"));
  assert.equal(html.includes("not added on top"), false);
});

test("登記後の terms に移行文と会社名があり、pricing の税だけが変わる", async () => {
  const ctx = SAMPLE_REGISTERED_OPERATOR_CTX;
  const store = { forceStatic: true, route: "/legal/terms" } as unknown as Parameters<
    typeof workAsyncStorage.run
  >[0];
  const root = await workAsyncStorage.run(store, () => TermsPageContent(ctx));
  const html = squash(renderToStaticMarkup(root));
  const marker =
    "Until 2026-12-31, vet402 was operated by KIZUNA Creation, a sole proprietorship in Japan.";
  assert.ok(html.includes(marker));
  assert.ok(html.includes("vet402 Inc（株式会社vet402）"));
  const pricing = operatorPricingTaxSentences(ctx);
  assert.match(pricing.beforeQualified, /Consumption tax is included/);
  assert.equal(pricing.beforeQualified.includes("KIZUNA"), false);
  assert.equal(pricing.beforeQualified.includes("Until "), false);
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
  assert.equal(html.includes('id="commercial-transactions"'), true);
  assert.equal(html.includes('sec-head">特定商取引法に基づく表記'), false);
  assert.ok(html.includes("最終更新: 2026-12-31"));
  assert.ok(html.includes("表示された米ドル価格に消費税は含まれています。"));
  assert.equal(html.includes("日本の消費税はチェックアウトで上乗せしません"), false);
});

test("登記後に代表者だけ出す時、英語は英語の句点・日本語は日本語の句点でただし書きへ続く", () => {
  const ctx: OperatorLegalContext = {
    ...SAMPLE_REGISTERED_OPERATOR_CTX,
    facts: { ...SAMPLE_REGISTERED_OPERATOR_CTX.facts!, representative: "Yamada Taro", address: null, phone: null },
  };
  const en = squash(renderToStaticMarkup(CommercialTransactionsDisclosure({ locale: "en", operatorCtx: ctx, prepaidEnabled: false, overageOffered: true, baseOverage: true, solanaOverage: false, rails: paidCheckRails() })));
  const ja = squash(renderToStaticMarkup(CommercialTransactionsDisclosure({ locale: "ja", operatorCtx: ctx, prepaidEnabled: false, overageOffered: true, baseOverage: true, solanaOverage: false, rails: paidCheckRails() })));
  assert.ok(en.includes("Yamada Taro. Any item not listed here is provided without delay"));
  assert.ok(ja.includes("Yamada Taro。ここに無い項目は、請求があれば遅滞なく示します"));
});

test("日本語の特商法にも、英語と同じプライバシーポリシーと利用規約第17節へのリンクがある", () => {
  const ja = squash(renderToStaticMarkup(CommercialTransactionsDisclosure({ locale: "ja", operatorCtx: SAMPLE_REGISTERED_OPERATOR_CTX, prepaidEnabled: false, overageOffered: true, baseOverage: true, solanaOverage: false, rails: paidCheckRails() })));
  assert.match(ja, /<a class="doc-link" href="\/legal\/privacy">プライバシーポリシー<\/a>を見てください）。/);
  assert.match(ja, /返金: <a class="doc-link" href="\/legal\/terms#priority-re-measure">利用規約第17節<\/a>のとおりです。/);
});
