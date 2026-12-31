// Legal Notice — vet402's operator-disclosure page (2026-07-20; the product
// was renamed from Vouch in August 2026).
//
// 2026-09-29 (adversarial audit, round 4 — regulator / compliance seat):
// this page used to say that Japan's Act on Specified Commercial Transactions
// "does not currently apply" because vet402 is B2B. That position no longer
// matched the product: anyone can create an account at /signup and pay
// US$49 / US$199 a month from the dashboard, and live Stripe keys are
// registered in production. The page now carries the statutory disclosure
// (Art. 11), with the proprietor's legal name, address and phone number
// withheld under the Art. 11 proviso (provided without delay on request).
// Whether a trade name alone satisfies the "seller" line for a sole
// proprietorship is flagged for professional review, not settled here.
//
// The same audit added "Relationships": vet402 calls itself independent while
// winning prizes from parties connected to networks it measures. Only funding
// actually received is listed (pending or declined applications are not a
// funding relationship); each row comes from the operator's own records. Personal investments of the operator are out of scope
// of this page by owner instruction and are not listed.
import type { Metadata } from "next";
import { headers } from "next/headers";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/support";
import { prepaidConfigured } from "@/lib/billing/plans";
import { pageMetadata, breadcrumbJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { CREDENTIALS } from "@/lib/about/credentials";
import { keylessDailyEnabled } from "@/lib/keyless-daily/config";
import { paidCheckRails } from "@/lib/paid-check/config";
import {
  assertOperatorRegistrationComplete,
  operatorHowOperatedIntro,
  operatorNoticeRevision,
  type OperatorLegalContext,
} from "@/lib/operator-legal-copy";
import { CommercialTransactionsDisclosure } from "@/components/legal/CommercialTransactionsDisclosure";

export const metadata: Metadata = pageMetadata({
  // 2026-08-13 [m2]: 二重サフィックス解消（template が " | vet402" を付ける）。
  title: "Legal Notice",
  description:
    "Operator, commercial-transactions disclosure, funding relationships and contact information for vet402.",
  path: "/legal/notice",
});

/**
 * Funding relationships, as of the revision date. 2026-09-29: pending or declined applications are
 * not listed — they are not a funding relationship, and listing them would publish the operator's
 * own application history. 2026-11-08: the rows come from src/lib/about/credentials.json, the one
 * record /about also reads, so a grant cannot be on one page and missing from the other. A row is
 * added when a prize is awarded, a grant selects vet402 or a grant agreement is signed. Amounts
 * appear only where the other party published them.
 */
const RELATIONSHIPS: { who: string; what: string; status: string }[] = CREDENTIALS.credentials
  .filter((c) => c.disclosure !== null)
  .map((c) => ({ who: c.title, what: c.detail, status: c.disclosure!.status }));

export async function LegalNoticePageContent(operatorCtx?: OperatorLegalContext) {
  assertOperatorRegistrationComplete(operatorCtx);
  const prepaidEnabled = prepaidConfigured();
  // 鍵なしの上限を超えた 1 回払いで MPP（Solana）を受けるのは decision の口だけで、Solana のレールがあるときだけ。
  const rails = paidCheckRails();
  const solanaOverage = rails.solana !== null;
  const baseOverage = rails.base !== null;
  // 払える口が 1 つも無ければ上限の先は 429 で、1 回払いは無い（行も返金の文も出さない）。
  const overageOffered = keylessDailyEnabled() && (baseOverage || solanaOverage);
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Legal Notice", path: "/legal/notice" },
  ]);
  return (
    <main className="rfc-doc px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet space-y-8 text-[0.8125rem] text-brand">
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />
        <div className="doc-head doc-head-compact">
          <div className="doc-head-col">
            <span>Independent Measurement</span>
            <span>Instrument: legal notice</span>
            <span>
              {/* この頁のシアン1点。改訂日という事実。 */}
              Revision: <span className="text-signal">{operatorNoticeRevision(operatorCtx)}</span>
            </span>
          </div>
          <div className="doc-head-col">
            <span>vet402</span>
            <span>x402 Economy</span>
            <span>{operatorNoticeRevision(operatorCtx)}</span>
          </div>
        </div>
        <div>
          <h1 className="doc-title mt-8">Legal Notice</h1>
          <div className="rule-double mx-auto mt-6 w-full max-w-[34ch]" />
          <p className="doc-note mt-3 text-center">Last updated: {operatorNoticeRevision(operatorCtx)}</p>
        </div>

        <section className="space-y-2">
          <h2 className="sec-head">How vet402 is operated</h2>
          <p>
            {operatorHowOperatedIntro(operatorCtx)} It is built for agent developers who need to verify
            an x402 endpoint before paying it, and for the service operators who accept those
            payments. Anyone can create an account and pay for a plan from the dashboard, so the
            disclosure below applies to the paid plans.
          </p>
        </section>

        <CommercialTransactionsDisclosure
          locale="en"
          operatorCtx={operatorCtx}
          prepaidEnabled={prepaidEnabled}
          overageOffered={overageOffered}
          baseOverage={baseOverage}
          solanaOverage={solanaOverage}
          rails={rails}
        />

        {/* 2026-09-29: 独立性の開示。記録で確かめられた事実だけを載せる。 */}
        <section id="relationships" className="scroll-mt-24 space-y-3">
          <h2 className="sec-head">Relationships: grants and prizes</h2>
          <p>
            vet402 calls itself an independent measurement. So that you can judge that for
            yourself, these are the grants, prizes and funding vet402 has been awarded as of November
            8, 2026, including from parties connected to networks or payment companies whose
            payments vet402 measures. vet402 also applies to ecosystem grant programs and enters
            hackathons. A row is added here when a prize is awarded, a grant selects vet402 or a
            grant agreement is signed.
          </p>
          <ul className="space-y-3">
            {RELATIONSHIPS.map((r) => (
              <li key={r.who} className="border-l border-hair pl-3">
                <p className="text-brand-deep">{r.who}</p>
                <p className="mt-1">{r.what}</p>
                <p className="mt-1 doc-note">Status: {r.status}</p>
              </li>
            ))}
          </ul>
          <p>
            Separately, vet402 pays ordinary list prices to the businesses it uses: it buys from
            x402 sellers with its own funds to produce the measurement record, pays network fees on
            each chain, and bills paid plans through Stripe, one of the companies behind Tempo, a
            network vet402 measures. None of these is funding.
          </p>
          <p>
            <strong>Our rule:</strong> no grant, prize, application or payment changes how we
            measure. The same published{" "}
            <a className="doc-link" href="/observatory/methodology">
              methodology
            </a>{" "}
            and publication gate apply to each endpoint whoever the seller, the network or the
            funder is.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">Why the proprietor&apos;s personal details are not on this page</h2>
          <p>
            The operator&apos;s trade name is disclosed above. The proprietor&apos;s legal name,
            home address and phone number are kept off this public page, as many independent
            developers do, and are provided without delay to anyone who asks by email, as the
            disclosure above says.
          </p>
        </section>

        <section id="contact" className="scroll-mt-24 space-y-2">
          <h2 className="sec-head">Contact / disclosure requests</h2>
          <p>
            For support, billing questions, or to request operator disclosure details, email{" "}
            <a className="doc-link" href={SUPPORT_MAILTO}>
              {SUPPORT_EMAIL}
            </a>
            . Operator disclosure requests are answered without delay, before you decide to buy.
            Support and billing questions get a reply within a few business days.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">Data handling</h2>
          <p>
            See the{" "}
            <a className="doc-link" href="/legal/privacy">
              Privacy Policy
            </a>{" "}
            for what we collect and how it is used, and the{" "}
            <a className="doc-link" href="/legal/terms">
              Terms of Service
            </a>{" "}
            for the terms of use.
          </p>
        </section>
      </article>
    </main>
  );
}

export default async function LegalNoticePage() {
  return LegalNoticePageContent();
}
