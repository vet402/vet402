import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { OPERATOR_IS_REGISTERED } from "@/lib/operator";
import {
  assertOperatorRegistrationComplete,
  operatorHowOperatedIntro,
  type OperatorLegalContext,
} from "@/lib/operator-legal-copy";
import { prepaidConfigured } from "@/lib/billing/plans";
import { keylessDailyEnabled } from "@/lib/keyless-daily/config";
import { paidCheckRails } from "@/lib/paid-check/config";
import { LEGAL_NOTICE_DISPLAY } from "@/lib/legal/document-dates";
import { pageMetadata, breadcrumbJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { CommercialTransactionsDisclosure } from "@/components/legal/CommercialTransactionsDisclosure";
import { SITE_URL } from "@/lib/site-url";

export function jaLegalNoticeMetadata(registered = OPERATOR_IS_REGISTERED): Metadata | null {
  if (!registered) return null;
  return pageMetadata({
    title: "特定商取引法に基づく表記",
    description: "vet402 の販売事業者表示（特定商取引法）。",
    path: "/ja/legal/notice",
    languages: {
      en: `${SITE_URL}/legal/notice`,
      ja: `${SITE_URL}/ja/legal/notice`,
      "x-default": SITE_URL,
    },
  });
}

export function generateMetadata(): Metadata {
  const meta = jaLegalNoticeMetadata();
  return meta ?? { title: "Not found" };
}

export async function JaLegalNoticePageContent(operatorCtx?: OperatorLegalContext) {
  const registered = operatorCtx?.registered ?? OPERATOR_IS_REGISTERED;
  if (!registered) notFound();
  assertOperatorRegistrationComplete(operatorCtx);

  const prepaidEnabled = prepaidConfigured();
  const rails = paidCheckRails();
  const solanaOverage = rails.solana !== null;
  const baseOverage = rails.base !== null;
  const overageOffered = keylessDailyEnabled() && (baseOverage || solanaOverage);
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "ホーム", path: "/ja" },
    { name: "特定商取引法に基づく表記", path: "/ja/legal/notice" },
  ]);

  return (
    <main className="rfc-doc px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet space-y-8 text-[0.8125rem] text-brand" lang="ja">
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />
        <div>
          <p className="text-[0.8125rem] text-brand-lift">
            <Link href="/legal/notice" hrefLang="en" className="doc-link">
              English legal notice
            </Link>
          </p>
          <h1 className="doc-title mt-4">特定商取引法に基づく表記</h1>
          <div className="rule-double mx-auto mt-6 w-full max-w-[34ch]" />
          <p className="doc-note mt-3 text-center">最終更新: {LEGAL_NOTICE_DISPLAY}</p>
        </div>

        <section className="space-y-2">
          <h2 className="sec-head">運営について</h2>
          <p>
            {operatorHowOperatedIntro(operatorCtx)}{" "}
            有料プランをダッシュボードから購入できるため、以下の表示は有料プランに適用されます。
          </p>
        </section>

        <CommercialTransactionsDisclosure
          locale="ja"
          operatorCtx={operatorCtx}
          prepaidEnabled={prepaidEnabled}
          overageOffered={overageOffered}
          baseOverage={baseOverage}
          solanaOverage={solanaOverage}
          rails={rails}
        />
      </article>
    </main>
  );
}

export default async function JaLegalNoticePage() {
  if (!OPERATOR_IS_REGISTERED) notFound();
  return JaLegalNoticePageContent();
}

/** Test helper: sample facts for registered-state assertions without editing production constants. */
export const SAMPLE_REGISTERED_OPERATOR_CTX: OperatorLegalContext = {
  registered: true,
  facts: {
    registeredOn: "2026-12-31",
    representative: null,
    address: null,
    phone: null,
    taxSentence: "Consumption tax is included in the displayed US dollar prices.",
  },
};
