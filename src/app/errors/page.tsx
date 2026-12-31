// 失敗の辞典の索引（2026-12-28 案3）。文は src/lib/x402-errors の catalog.ts と shared-text.ts。
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { ErrorTable } from "@/components/errors/ErrorTable";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { X402_ERRORS, X402_ERRORS_DESCRIPTION, X402_ERRORS_PATH, X402_ERRORS_TITLE, x402ErrorPath } from "@/lib/x402-errors/catalog";
import { INDEX_COLUMNS, SERVER_ERROR, TIMED_OUT } from "@/lib/x402-errors/index-columns";
import { INDEX_TEXT } from "@/lib/x402-errors/shared-text";
import { STILL_402, STILL_402_PATH } from "@/lib/x402-errors/still-402";

export const metadata: Metadata = pageMetadata({
  title: X402_ERRORS_TITLE,
  description: X402_ERRORS_DESCRIPTION,
  path: X402_ERRORS_PATH,
  markdown: true,
});

export default async function X402ErrorsPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "x402 errors", path: X402_ERRORS_PATH },
  ]);
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet space-y-6 text-[0.8125rem] text-brand">
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />
        <h1 className="page-title mt-8">{X402_ERRORS_TITLE}</h1>
        <p className="doc-p">{INDEX_TEXT.lead}</p>
        <p className="doc-p">
          You paid, and the seller answers 402 again?{" "}
          <Link href={STILL_402_PATH} className="doc-link relative py-4">
            {STILL_402.title}
          </Link>
        </p>
        <ErrorTable
          rows={[{ ...TIMED_OUT, href: `${TIMED_OUT.path}${TIMED_OUT.hash}` }, { ...SERVER_ERROR, href: SERVER_ERROR.path }, ...X402_ERRORS.map((e) => ({
            href: x402ErrorPath(e.slug),
            text: e.text,
            alsoSeenAs: e.alsoSeenAs,
            short: e.short,
            raisedBy: e.raisedBy,
            ...INDEX_COLUMNS[e.slug]!,
          }))]}
          label={INDEX_TEXT.filterLabel}
          note={INDEX_TEXT.filterNote}
          none={INDEX_TEXT.none}
          noneHref={`${x402ErrorPath("unexpected-settle-error")}#money`}
        />
        <p className="doc-p">{INDEX_TEXT.sources}</p>
      </article>
    </main>
  );
}
