import Link from "next/link";
import type { Metadata } from "next";

// 2026-08-13: カスタム404。フレームワーク既定の白紙ページは RFC 紙面の
// 世界観から完全に外れるため、faq/page.tsx と同じ紙面文法（sheet /
// doc-head / doc-title / rule-double / doc-link）で組む。ヘッダ・フッタは
// layout.tsx の SiteChrome が自動で付く。文言は事実語のみ。
// Root layout sets alternates.canonical to "./" for every route; null here removes the
// self-referential canonical on missing pages (2026-12-27 short-urls).
export const metadata: Metadata = {
  title: "404 Not Found",
  robots: { index: false, follow: true },
  alternates: { canonical: null },
};

export default function NotFound() {
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <div className="page-meta">
          <div className="page-meta-col">
            <span>Not found</span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
          </div>
        </div>

        <h1 className="page-title mt-8">404 Not Found</h1>
        <p className="mx-auto mt-3 max-w-[56ch] text-center text-brand-lift">
          To check a seller, paste a URL on the home page.
        </p>
        <p className="mt-8 text-center text-[0.8125rem]">
          <Link href="/#lp-paste-url" className="doc-link">
            Check
          </Link>
          <span aria-hidden="true" className="mx-2 text-brand-lift">
            ·
          </span>
          <Link href="/sellers" className="doc-link">
            Sellers
          </Link>
          <span aria-hidden="true" className="mx-2 text-brand-lift">
            ·
          </span>
          <Link href="/docs/api" className="doc-link">
            Docs
          </Link>
          <span aria-hidden="true" className="mx-2 text-brand-lift">
            ·
          </span>
          <Link href="/observatory" className="doc-link">
            Observatory
          </Link>
          <span aria-hidden="true" className="mx-2 text-brand-lift">
            ·
          </span>
          <Link href="/" className="doc-link">
            Home
          </Link>
        </p>
      </article>
    </main>
  );
}