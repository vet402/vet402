import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import CodeBlock from "@/components/docs/CodeBlock";
import { AeoFaqBlock } from "@/components/site/AeoFaqBlock";
import { articleJsonLd, breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { X402_ECONOMY_SERIES } from "@/lib/site/x402-doc-head";
import { AEO_CHECK_CURL_GEDX402 } from "@/lib/x402/aeo-check-example";
import { agentPaymentSafetyFaq, faqPageJsonLd } from "@/lib/x402/aeo-faqs";
import { safeJsonLd } from "@/lib/util/json-ld";
import {
  AGENT_PAYMENT_SAFETY_CLI,
  AGENT_PAYMENT_SAFETY_PAGE,
  AGENT_PAYMENT_SAFETY_PAY_OR_REFUSE,
  AGENT_PAYMENT_SAFETY_PUBLISHED,
} from "@/lib/x402/agent-payment-safety-sections";

const PAGE = AGENT_PAYMENT_SAFETY_PAGE;

export const metadata: Metadata = pageMetadata({
  title: PAGE.title,
  description: PAGE.description,
  path: PAGE.path,
  markdown: true,
});

export const revalidate = 3600;

export default async function AgentPaymentSafetyPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const article = articleJsonLd({
    headline: PAGE.h1,
    description: PAGE.description,
    path: PAGE.path,
    datePublished: AGENT_PAYMENT_SAFETY_PUBLISHED,
    dateModified: AGENT_PAYMENT_SAFETY_PUBLISHED,
  });
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "x402", path: "/x402" },
    { name: "Agent payment safety", path: PAGE.path },
  ]);
  const faq = agentPaymentSafetyFaq();
  const s = PAGE.sections;

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(article) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(faqPageJsonLd(faq)) }} />

        <div className="doc-head doc-head-compact">
          <div className="doc-head-col">
            <span>Before The Signature</span>
            <span>For agent builders</span>
          </div>
          <div className="doc-head-col">
            <span>vet402</span>
            <span>{X402_ECONOMY_SERIES}</span>
            <span>
              Page published <time dateTime={AGENT_PAYMENT_SAFETY_PUBLISHED}>{AGENT_PAYMENT_SAFETY_PUBLISHED}</time>
            </span>
          </div>
        </div>

        <h1 className="doc-title mt-8">{PAGE.h1}</h1>
        {PAGE.lead.map((sentence) => (
          <p key={sentence} className="doc-p">
            {sentence}
          </p>
        ))}
        <div className="rule-double mx-auto mt-6 w-full max-w-[34ch]" />

        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>{s.local.title}</span>
        </h2>
        <p className="doc-p">{s.local.body}</p>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>{s.record.title}</span>
        </h2>
        <p className="doc-p">{s.record.body}</p>
        <CodeBlock label="GET /api/v1/check" code={AEO_CHECK_CURL_GEDX402} />
        <p className="doc-p mt-4">
          <Link href="/x402/seller-reputation-api" className="doc-link">
            Fields in the check response
          </Link>
          .
        </p>

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>{s.cli.title}</span>
        </h2>
        <p className="doc-p">{s.cli.body}</p>
        <CodeBlock label="terminal" code={AGENT_PAYMENT_SAFETY_CLI} />

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>{s.presign.title}</span>
        </h2>
        <p className="doc-p">{s.presign.body}</p>
        <p className="doc-p">
          <Link href="/docs/api" className="doc-link">
            Request and response shapes in the API reference
          </Link>
          .
        </p>

        <h2 className="sec-head">
          <span className="sec-no">5.</span>
          <span>{s.refuse.title}</span>
        </h2>
        <p className="doc-p">{s.refuse.body}</p>
        <CodeBlock label="vet402/buyer" code={AGENT_PAYMENT_SAFETY_PAY_OR_REFUSE} />

        <h2 className="sec-head">
          <span className="sec-no">6.</span>
          <span>{s.after.title}</span>
        </h2>
        <p className="doc-p">{s.after.body}</p>
        <p className="doc-p">
          <Link href="/x402/refunds" className="doc-link">
            x402 refunds: failed payment and non-delivery
          </Link>
          .
        </p>

        <AeoFaqBlock faq={faq} sectionNo={7} />

        <p className="doc-p mt-6">
          <Link href="/x402/check-a-seller" className="doc-link">
            How a seller check works
          </Link>
          ,{" "}
          <Link href="/docs/mcp" className="doc-link">
            x402 MCP server
          </Link>
          ,{" "}
          <Link href="/connect" className="doc-link">
            Connect vet402
          </Link>
          .
        </p>
      </article>
    </main>
  );
}
