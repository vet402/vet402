import type { Metadata } from "next";
import Link from "next/link";
import { DOCS_INDEX_DESCRIPTION, DOCS_INDEX_TITLE } from "@/lib/docs/docs-index";
import { DOCS_API_OG_TITLE, DOCS_MCP_OG_TITLE } from "@/lib/og/docs-copy";
import { DOCS_BAZAAR_TITLE } from "@/lib/docs/bazaar-page-text";
import { DOCS_LANGCHAIN_TITLE } from "@/lib/docs/langchain-page-text";
import { DOCS_RECEIPTS_TITLE } from "@/lib/docs/receipts-page-text";
import { DOCS_GET_FOUND_TITLE } from "@/lib/docs/get-found-text";
import { DOCS_WALLET_TITLE } from "@/lib/docs/wallet-page-text";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: DOCS_INDEX_TITLE,
  description: DOCS_INDEX_DESCRIPTION,
  path: "/docs",
  markdown: true,
});

const LINKS = [
  { href: "/docs/wallet", label: DOCS_WALLET_TITLE },
  { href: "/docs/get-found", label: DOCS_GET_FOUND_TITLE },
  { href: "/docs/sellers.md", label: "vet402 for x402 sellers" },
  { href: "/docs/api", label: DOCS_API_OG_TITLE },
  { href: "/docs/mcp", label: DOCS_MCP_OG_TITLE },
  { href: "/docs/receipts", label: DOCS_RECEIPTS_TITLE },
  { href: "/docs/safe-pay", label: "Payment plan" },
  { href: "/docs/langchain", label: DOCS_LANGCHAIN_TITLE },
  { href: "/docs/bazaar", label: DOCS_BAZAAR_TITLE },
  { href: "/docs/after-payment", label: "After you pay an x402 seller" },
  { href: "/errors", label: "Look up an x402 payment error" },
  { href: "/docs/catalogs", label: "Show vet402 receipts on an x402 catalog" },
] as const;

export default function DocsIndexPage() {
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <h1 className="page-title mt-8">{DOCS_INDEX_TITLE}</h1>
        <p className="doc-p">{DOCS_INDEX_DESCRIPTION}</p>
        <ul className="doc-p">
          {LINKS.map((link) => (
            <li key={link.href}>
              <Link href={link.href} className="doc-link">
                {link.label}
              </Link>{" "}
              {/* Tools that turn a page into text drop link targets, so the path is text too. */}
              <code className="inline-block whitespace-nowrap">{link.href}</code>
            </li>
          ))}
        </ul>
      </article>
    </main>
  );
}
