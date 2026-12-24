import Link from "next/link";
import { headers } from "next/headers";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { SITE_UPDATES } from "@/lib/site/updates";
import { SITE_URL } from "@/lib/site-url";

const DESCRIPTION =
  "What shipped on vet402 for people who pay x402 sellers: approvals, find filters, receipts, and MCP tools. Newest first.";

export const metadata = pageMetadata({
  title: "What's new on vet402",
  description: DESCRIPTION,
  path: "/updates",
});

export default async function UpdatesPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "What's new", path: "/updates" },
  ]);
  const itemList = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: "vet402 product updates",
    itemListElement: SITE_UPDATES.map((row, i) => ({
      "@type": "ListItem",
      position: i + 1,
      url: `${SITE_URL}${row.href}`,
      name: row.title,
    })),
  };

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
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
          dangerouslySetInnerHTML={{ __html: safeJsonLd(itemList) }}
        />
        <UpdatesPageMeta />
        <h1 className="page-title mt-8">What&apos;s new</h1>
        <p className="mt-3 max-w-[56ch] text-brand-lift">{DESCRIPTION}</p>
        <ol className="mt-10 border-t border-brand-deep">
          {SITE_UPDATES.map((row) => (
            <li key={`${row.date}-${row.title}`} className="border-b border-hair py-6">
              <p className="text-[0.8125rem] text-brand-lift">
                <time dateTime={row.date}>{row.date}</time>
              </p>
              <h2 className="mt-2 text-[1.125rem] font-semibold text-brand-deep">
                <Link href={row.href} className="doc-link">
                  {row.title}
                </Link>
              </h2>
              <p className="mt-2 max-w-[56ch] text-brand">{row.body}</p>
            </li>
          ))}
        </ol>
      </article>
    </main>
  );
}

function UpdatesPageMeta() {
  return (
    <div className="page-meta">
      <div className="page-meta-col">
        <span>Product</span>
        <span>
          Entries: <span className="text-signal">{SITE_UPDATES.length}</span>
        </span>
      </div>
      <div className="page-meta-col">
        <span>vet402</span>
        <Link href="/" className="doc-link">
          Home
        </Link>
      </div>
    </div>
  );
}