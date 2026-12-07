import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { breadcrumbJsonLd, pageMetadata, webPageJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { commitmentsHash } from "@/lib/commitments/commitments-canon";
import { COMMITMENTS_ANCHOR_SCHEDULE_UTC, commitmentsHistoryWithAnchors } from "@/lib/commitments/commitments-anchors";
import {
  COMMITMENTS_API_PATH,
  COMMITMENTS_CHANGE_RULE,
  COMMITMENTS_FINGERPRINT_INTRO,
  commitmentsVerifySteps,
} from "@/lib/commitments/commitments-copy";

const PATH = "/commitments";

const DESCRIPTION =
  "Published commitment documents that describe what vet402 aims to do on a schedule or budget. They are not guarantees and sit apart from API billing limits.";

export const metadata: Metadata = pageMetadata({
  title: "vet402 commitments",
  description: DESCRIPTION,
  path: PATH,
});

// この一覧は commitments-canon.ts の COMMITMENT_DOCUMENTS と同じ（tests/commitments-anchor.test.ts が照合する）。
// 指紋はその正典の正規化 JSON の sha256（2026-12-07）。
const COMMITMENT_PAGES = [
  {
    href: "/commitments/aggregator-tier",
    title: "Aggregator tier",
    summary:
      "Which sellers vet402 re-checks first for aggregators, target intervals, and spend caps on that lane.",
    published: "2026-11-30",
  },
] as const;

export const dynamic = "force-dynamic";

export default async function CommitmentsIndexPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const hash = commitmentsHash();
  const { rows } = await commitmentsHistoryWithAnchors();
  const firstAnchor = rows.find((r) => r.hash === hash)?.firstAnchor ?? null;
  const steps = commitmentsVerifySteps(hash, firstAnchor?.txHash ?? null);
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Commitments", path: PATH },
  ]);
  const webPage = webPageJsonLd({
    name: "vet402 commitments",
    description: DESCRIPTION,
    path: PATH,
  });

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
      />
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(webPage) }}
      />
      <article className="sheet">
        <h1 className="page-title mt-8">Commitments</h1>
        <p className="doc-p mt-8">
          These pages record what vet402 holds itself to on measurement cadence, fairness, and spend.
          They are published before the related code or settings change so a later change can be checked
          against the text. Pricing tiers raise API quotas and caps. They do not replace or override
          these documents. Operational rules that are not tied to a single product lane live on{" "}
          <Link href="/integrity" className="doc-link">
            Integrity Terms
          </Link>{" "}
          and{" "}
          <Link href="/observatory/methodology" className="doc-link">
            methodology
          </Link>
          .
        </p>
        <ul className="mt-8 divide-y divide-hair border-y border-hair">
          {COMMITMENT_PAGES.map((doc) => (
            <li key={doc.href} className="py-6">
              <h2 className="text-[1.0625rem] font-medium text-brand-deep">
                <Link href={doc.href} className="doc-link">
                  {doc.title}
                </Link>
              </h2>
              <p className="doc-p mt-2">{doc.summary}</p>
              <p className="doc-caption mt-2">Published {doc.published}</p>
            </li>
          ))}
        </ul>
        <h2 id="fingerprint" className="sec-head">
          <span>Fingerprint on Base</span>
        </h2>
        <p className="doc-p">{COMMITMENTS_FINGERPRINT_INTRO}</p>
        <dl className="doc-p mt-4 space-y-2">
          <div>
            <dt className="text-brand-deep">Current fingerprint (sha256)</dt>
            <dd>
              <code className="break-all" data-testid="commitments-hash">
                {hash}
              </code>
            </dd>
          </div>
          <div>
            <dt className="text-brand-deep">First anchored on Base</dt>
            <dd>
              {firstAnchor ? (
                <>
                  <a href={firstAnchor.txUrl} className="doc-link break-all" rel="noopener noreferrer">
                    {firstAnchor.txHash}
                  </a>{" "}
                  (anchor of {firstAnchor.day})
                </>
              ) : (
                <>Not yet. The next daily anchor at {COMMITMENTS_ANCHOR_SCHEDULE_UTC} UTC writes it.</>
              )}
            </dd>
          </div>
        </dl>
        <h3 className="mt-6 text-brand-deep">Check it yourself</h3>
        <ol className="doc-p mt-2 list-decimal space-y-3 pl-6">
          {steps.map((step) => (
            <li key={step.text}>
              {step.text}
              {step.command ? (
                <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all">
                  <code>{step.command}</code>
                </pre>
              ) : null}
            </li>
          ))}
        </ol>
        <p className="doc-p mt-6">{COMMITMENTS_CHANGE_RULE}</p>
        <ul className="doc-p mt-2 space-y-2">
          {rows.map((row) => (
            <li key={row.hash}>
              <code className="break-all">{row.hash}</code>, live from {row.publishedOn}
              {row.firstAnchor ? (
                <>
                  , first anchored in{" "}
                  <a href={row.firstAnchor.txUrl} className="doc-link" rel="noopener noreferrer">
                    the anchor of {row.firstAnchor.day}
                  </a>
                </>
              ) : (
                ", waiting for the next anchor"
              )}
            </li>
          ))}
        </ul>
        <p className="doc-p mt-4">
          The same data is served as JSON at <code>{COMMITMENTS_API_PATH}</code>.
        </p>
        <p className="doc-p mt-8">
          Plan prices and monthly score quotas are on{" "}
          <Link href="/pricing" className="doc-link">
            pricing
          </Link>
          .
        </p>
      </article>
    </main>
  );
}