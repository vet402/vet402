import type { ReactNode } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import CodeBlock from "@/components/docs/CodeBlock";
import TrackView from "@/components/site/TrackView";
import { buttonClass } from "@/components/ui/Button";
import { breadcrumbJsonLd, webPageJsonLd } from "@/lib/seo";
import type { ForTypePage } from "@/lib/for-types/content";
import { safeJsonLd } from "@/lib/util/json-ld";

export default async function ForAudiencePage({ page, children }: { page: ForTypePage; children?: ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: page.h1, path: page.path },
  ]);
  const webPage = webPageJsonLd({
    name: page.h1,
    description: page.description,
    path: page.path,
  });

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <TrackView event={page.trackEvent} />
      <article className="sheet space-y-6 text-[0.84375rem] text-brand">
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
            {page.h1}
          </h1>
          <p className="max-w-[62ch] text-brand">{page.lead}</p>
        </header>

        <CodeBlock label={page.codeLabel} code={page.code} />

        {(page.sections ?? []).map((sec) => (
          <section key={sec.id} id={sec.id} className="space-y-3">
            <h2 className="sec-head">{sec.heading}</h2>
            {sec.paragraphs.map((p) => (
              <p key={p.slice(0, 40)} className="max-w-[62ch] text-brand">
                {p}
              </p>
            ))}
            {sec.code ? <CodeBlock label={sec.code.label} code={sec.code.code} /> : null}
          </section>
        ))}
        {page.sections?.some((s) => s.id === "mcp") ? (
          <p className="text-brand">
            More:{" "}
            <Link href="/docs/safe-pay" className="doc-link">
              pay safely with the SDK
            </Link>{" "}
            and{" "}
            <Link href="/docs/mcp" className="doc-link">
              MCP docs
            </Link>
            .
          </p>
        ) : null}

        {children}

        <p className="text-brand">
          Score lookups per month, webhook endpoints, watchlist targets and score history by plan are on the{" "}
          <Link href="/pricing" className="doc-link">
            pricing page
          </Link>
          .
        </p>

        <p>
          <Link href="/signup" className={buttonClass({ variant: "primary", size: "md" })}>
            Get API key
          </Link>
        </p>
      </article>
    </main>
  );
}