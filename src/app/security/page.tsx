import {
  OPERATOR_IS_REGISTERED,
  OPERATOR_LEGAL_NAME_EN,
  OPERATOR_LEGAL_NAME_JA,
  operatorPublicNameEn,
} from "@/lib/operator";
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { CREDENTIALS } from "@/lib/about/credentials";
import { SPENDING_HALT_FLAG } from "@/lib/observatory/kill-switch";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/support";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";

const PATH = "/security";
const PAGE_DATE = "2026-11-30";
const SECURITY_POLICY_URL = "https://github.com/vet402/vet402/security/policy";

export const metadata: Metadata = pageMetadata({
  title: "vet402 security and operations",
  description:
    "Who operates vet402, how secrets and signing keys are handled, backups and incident contact paths, and what is not in place yet.",
  path: PATH,
  markdown: true,
});

export default async function SecurityPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const operator = CREDENTIALS.builder.builderName;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Security", path: PATH },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet space-y-8 text-[0.8125rem] text-brand">
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>Page: security</span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>{PAGE_DATE}</span>
          </div>
        </div>

        <h1 className="page-title mt-8">Security and operations</h1>
        <p className="doc-p">
          Facts vet402 can point to in this repository and on the live site. This page does not change the{" "}
          <Link href="/legal/terms" className="doc-link">
            Terms of Service
          </Link>
          .
        </p>

        <section className="space-y-2">
          <h2 className="sec-head">Who runs it</h2>
          <p className="doc-p">
            vet402 is operated by one person, {operator}. The service is published from Japan by{" "}
            {operatorPublicNameEn()}. There is no separate security team or on-call roster beyond that operator.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">Keys and spending</h2>
          <p className="doc-p">
            Private keys and API secrets live in the hosting environment, not in the git tree. Observatory purchases
            draw from a dedicated wallet funded with a small balance for buying, and a database flag named{" "}
            <code>{SPENDING_HALT_FLAG}</code> can stop new L1 signatures without waiting for a redeploy. When the flag
            cannot be read, purchase code treats spending as halted (fail-closed on the money path). Payment signing
            keys and registry-write keys are separate entries.
          </p>
          <p className="doc-p">
            Selected JSON responses carry an Ed25519 signature over the path, a timestamp and the body, in the{" "}
            <code>vet402-signature</code> response header. Public keys are published at{" "}
            <a href="/.well-known/vet402-keys.json" className="doc-link">
              /.well-known/vet402-keys.json
            </a>
            . Each entry lists valid_from and valid_until as UTC dates. null means that bound is not published. Details
            are in{" "}
            <a
              className="doc-link"
              href="https://github.com/vet402/vet402/blob/main/docs/response-signatures.md"
              rel="noopener noreferrer"
            >
              docs/response-signatures.md
            </a>
            .
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">Backups and sealed records</h2>
          <p className="doc-p">
            The purchase ledger lives in managed Postgres (Neon). The operator can branch or restore to an earlier
            point in time through Neon&apos;s console or CLI when retention allows. Each UTC day of L1 rows is sealed
            into a hash chain (the day&apos;s root covers the previous root and that day&apos;s rows). Roots with an
            anchor transaction are also recorded on chain. The roots are published at{" "}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- JSON API, not a page (link-api-prefetch test) */}
            <a href="/api/v1/observatory/anchors" className="doc-link">
              /api/v1/observatory/anchors
            </a>{" "}
            and can be recomputed from the public export. Closed months are frozen as CSV and JSON under{" "}
            <Link href="/reports" className="doc-link">
              /reports
            </Link>{" "}
            with published SHA-256 hashes.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">Incidents and contact</h2>
          <p className="doc-p">
            Outages and maintenance notes are posted on{" "}
            <Link href="/status" className="doc-link">
              /status
            </Link>
            . Email{" "}
            <a className="doc-link" href={SUPPORT_MAILTO}>
              {SUPPORT_EMAIL}
            </a>{" "}
            for operator contact. Security researchers can use{" "}
            <Link href="/.well-known/security.txt" className="doc-link" prefetch={false}>
              /.well-known/security.txt
            </Link>{" "}
            and the{" "}
            <a className="doc-link" href={SECURITY_POLICY_URL} rel="noopener noreferrer">
              GitHub security policy
            </a>
            .
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">Reporting vulnerabilities</h2>
          <p className="doc-p">
            Do not open a public GitHub issue for vulnerabilities on the purchase or scoring path. Scope, rules of
            engagement and what counts as a finding are in{" "}
            <a
              className="doc-link"
              href="https://github.com/vet402/vet402/blob/main/docs/PENTEST_SCOPE.md"
              rel="noopener noreferrer"
            >
              docs/PENTEST_SCOPE.md
            </a>
            . Contact the operator through this site with a reproduction. Report anything that could move funds or
            expose a production secret as soon as you find it, not batched in a queue.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">Not yet</h2>
          <p className="doc-p">
            {OPERATOR_IS_REGISTERED
              ? `${OPERATOR_LEGAL_NAME_EN}（${OPERATOR_LEGAL_NAME_JA}） operates vet402.`
              : "vet402 is not a separate legal entity yet."}{" "}
            A contracted third-party penetration test is drafted in{" "}
            <a
              className="doc-link"
              href="https://github.com/vet402/vet402/blob/main/docs/PENTEST_SCOPE.md"
              rel="noopener noreferrer"
            >
              docs/PENTEST_SCOPE.md
            </a>{" "}
            but has not been delivered, so vet402 should not be described as externally audited. Public recovery targets
            for HTML and API are written as goals in{" "}
            <a
              className="doc-link"
              href="https://github.com/vet402/vet402/blob/main/docs/INCIDENT_RUNBOOK.md"
              rel="noopener noreferrer"
            >
              docs/INCIDENT_RUNBOOK.md
            </a>{" "}
            (30 minutes for pages, 60 minutes for API). Those are targets, not a customer SLA.{" "}
            {OPERATOR_IS_REGISTERED
              ? "An external test remains on the roadmap before vet402 claims a fuller operational envelope."
              : "Incorporation and an external test remain on the roadmap before vet402 claims a fuller operational envelope."}
          </p>
        </section>
      </article>
    </main>
  );
}