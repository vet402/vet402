import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import TrackView from "@/components/site/TrackView";
import { breadcrumbJsonLd, pageMetadata, webPageJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { publicRulesVersion } from "@/lib/decision/rules-version-public";
import {
  TRUST_CONTACT_HREF,
  TRUST_CONTACT_TITLE,
  TRUST_H1,
  TRUST_LEAD,
  TRUST_LICENSES_TITLE,
  TRUST_LICENSE_DATA_HREF,
  TRUST_LICENSE_MIT_HREF,
  TRUST_METADATA_DESCRIPTION,
  TRUST_METADATA_TITLE,
  TRUST_NEUTRALITY_BULLETS,
  TRUST_NEUTRALITY_TITLE,
  TRUST_PATH,
  TRUST_SECTION_LINKS,
} from "@/lib/trust/trust-page-copy";

export const metadata: Metadata = pageMetadata({
  title: TRUST_METADATA_TITLE,
  description: TRUST_METADATA_DESCRIPTION,
  path: TRUST_PATH,
  perRouteOgImage: true,
});

export default async function TrustPage() {
  const rulesVersion = publicRulesVersion(new Date());
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: TRUST_H1, path: TRUST_PATH },
  ]);
  const webPage = webPageJsonLd({
    name: TRUST_H1,
    description: TRUST_METADATA_DESCRIPTION,
    path: TRUST_PATH,
  });

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <TrackView event="trust_view" />
      <article className="sheet space-y-8 text-[0.8125rem] text-brand">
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

        <header className="space-y-3 border-b border-hair pb-6">
          <h1 className="font-[family-name:var(--font-display)] text-[1.75rem] font-semibold leading-tight text-brand-deep">
            {TRUST_H1}
          </h1>
          <p className="max-w-[62ch] text-brand">{TRUST_LEAD}</p>
        </header>

        <ol className="list-none space-y-6 p-0">
          {TRUST_SECTION_LINKS.map((s) => (
            <li key={s.n} className="space-y-1">
              <h2 className="font-[family-name:var(--font-display)] text-[1.0625rem] font-semibold text-brand-deep">
                {s.n}. {s.title}
              </h2>
              {s.body ? <p className="text-brand">{s.body}</p> : null}
              <p>
                <Link href={s.href} className="doc-link">
                  {s.linkLabel}
                </Link>
              </p>
            </li>
          ))}
        </ol>

        <section className="space-y-2 border-t border-hair pt-6" aria-labelledby="trust-licenses">
          <h2 id="trust-licenses" className="font-[family-name:var(--font-display)] text-[1.0625rem] font-semibold text-brand-deep">
            {TRUST_LICENSES_TITLE}
          </h2>
          <p className="text-brand">
            The code is{" "}
            <Link href={TRUST_LICENSE_MIT_HREF} className="doc-link">
              MIT
            </Link>
            . The data is{" "}
            <Link href={TRUST_LICENSE_DATA_HREF} className="doc-link">
              CC BY 4.0
            </Link>
            . Anyone can rerun a probe with the self-hosted stack.
          </p>
        </section>

        <section className="space-y-2" aria-labelledby="trust-neutrality">
          <h2 id="trust-neutrality" className="font-[family-name:var(--font-display)] text-[1.0625rem] font-semibold text-brand-deep">
            {TRUST_NEUTRALITY_TITLE}
          </h2>
          <ul className="list-disc space-y-2 pl-5 text-brand">
            {TRUST_NEUTRALITY_BULLETS.map((line) => (
              <li key={line}>{line}</li>
            ))}
            <li>
              ALLOW, WARN and BLOCK follow the published decision rules ({rulesVersion}), which is separate from the
              methodology version above.
            </li>
          </ul>
        </section>

        <section className="space-y-2 border-t border-hair pt-6" aria-labelledby="trust-contact">
          <h2 id="trust-contact" className="font-[family-name:var(--font-display)] text-[1.0625rem] font-semibold text-brand-deep">
            {TRUST_CONTACT_TITLE}
          </h2>
          <p>
            <Link href={TRUST_CONTACT_HREF} className="doc-link">
              Contact and legal notice
            </Link>
          </p>
        </section>
      </article>
    </main>
  );
}