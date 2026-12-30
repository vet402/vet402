import type { Metadata } from "next";
import { headers } from "next/headers";
import { AskedPagesRelated } from "@/components/site/AskedPagesRelated";
import CodeBlock from "@/components/docs/CodeBlock";
import {
  CLAUDE_CURSOR_LIMIT_TABLE_HEAD,
  CLAUDE_CURSOR_LIMIT_TABLE_ROWS,
} from "@/lib/x402/asked-pages-head";
import { articleJsonLd, breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import {
  CLAUDE_CURSOR_SETUP_COMMAND,
  CLAUDE_CURSOR_SPENDING_LIMIT_PAGE,
  CLAUDE_CURSOR_SPENDING_LIMIT_PUBLISHED,
} from "@/lib/x402/claude-cursor-spending-limit-sections";
import { WALLET_APPS } from "@/lib/docs/wallet-page-text";
import { TableScroll } from "@/components/site/TableScroll";

const PAGE = CLAUDE_CURSOR_SPENDING_LIMIT_PAGE;

export const metadata: Metadata = pageMetadata({
  title: PAGE.title,
  description: PAGE.description,
  path: PAGE.path,
  markdown: true,
});

export const revalidate = 3600;

export default async function ClaudeCursorSpendingLimitPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const article = articleJsonLd({
    headline: PAGE.h1,
    description: PAGE.description,
    path: PAGE.path,
    datePublished: CLAUDE_CURSOR_SPENDING_LIMIT_PUBLISHED,
    dateModified: CLAUDE_CURSOR_SPENDING_LIMIT_PUBLISHED,
  });
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "x402", path: "/x402" },
    { name: "Claude and Cursor spending limit", path: PAGE.path },
  ]);
  const s = PAGE.sections;

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(article) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>For Claude and Cursor</span>
            <span>Local wallet</span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>{CLAUDE_CURSOR_SPENDING_LIMIT_PUBLISHED}</span>
          </div>
        </div>

        <h1 className="page-title mt-8">{PAGE.h1}</h1>
        {PAGE.lead.map((sentence) => (
          <p key={sentence} className="doc-p">
            {sentence}
          </p>
        ))}
        <p className="mt-4 min-h-11">
          <CodeBlock code={CLAUDE_CURSOR_SETUP_COMMAND} label="Add vet402-wallet with limits" />
        </p>
        <TableScroll label="Default spending limits">
          <table className="doc-table mt-4 w-full">
            <thead>
              <tr>
                {CLAUDE_CURSOR_LIMIT_TABLE_HEAD.map((h) => (
                  <th key={h} className="text-left">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {CLAUDE_CURSOR_LIMIT_TABLE_ROWS.map((row) => (
                <tr key={row[0]}>
                  <td>{row[0]}</td>
                  <td>{row[1]?.includes("npx") ? <code>{row[1]}</code> : row[1]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        <AskedPagesRelated self={PAGE.path} />

        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>{s.run.title}</span>
        </h2>
        <p className="doc-p">{s.run.body}</p>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>{s.limits.title}</span>
        </h2>
        <p className="doc-p">{s.limits.body}</p>

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>{s.apps.title}</span>
        </h2>
        <p className="doc-p">{s.apps.body}</p>
        <TableScroll label={WALLET_APPS.label}>
          <table className="doc-table w-full">
            <caption className="sr-only">{WALLET_APPS.label}</caption>
            <thead>
              <tr>
                {WALLET_APPS.head.map((h) => (
                  <th key={h} className="text-left">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {WALLET_APPS.rows.map((row) => (
                <tr key={row[0]}>
                  <td>{row[0]}</td>
                  <td>
                    <code>{row[1]}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>{s.key.title}</span>
        </h2>
        <p className="doc-p">{s.key.body}</p>

        <h2 className="sec-head">
          <span className="sec-no">5.</span>
          <span>{s.more.title}</span>
        </h2>
        <p className="doc-p">{s.more.body}</p>
      </article>
    </main>
  );
}