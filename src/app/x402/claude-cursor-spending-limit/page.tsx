import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { AskedPagesRelated } from "@/components/site/AskedPagesRelated";
import CodeBlock from "@/components/docs/CodeBlock";
import {
  CLAUDE_CURSOR_LIMIT_TABLE_HEAD,
  CLAUDE_CURSOR_LIMIT_TABLE_ROWS,
  CLAUDE_CURSOR_SETUP_TABLE_HEAD,
  CLAUDE_CURSOR_SETUP_TABLE_ROWS,
} from "@/lib/x402/asked-pages-head";
import { articleJsonLd, breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import {
  CLAUDE_CURSOR_SETUP_CLAUDE,
  CLAUDE_CURSOR_SETUP_CURSOR,
  CLAUDE_CURSOR_SPEND_RULES_EXAMPLE,
  CLAUDE_CURSOR_SPENDING_LIMIT_PAGE,
  CLAUDE_CURSOR_SPENDING_LIMIT_PUBLISHED,
  CLAUDE_CURSOR_VERIFY_CLAUDE,
  CLAUDE_CURSOR_VERIFY_CURSOR,
} from "@/lib/x402/claude-cursor-spending-limit-sections";
import { WALLET_COMMAND } from "@/lib/docs/wallet-page-text";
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
    { name: "Claude Code and Cursor spending limit", path: PAGE.path },
  ]);
  const s = PAGE.sections;

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(article) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>Claude Code or Cursor</span>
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
        <TableScroll label="Setup command per app">
          <table className="doc-table mt-4 w-full">
            <thead>
              <tr>
                {CLAUDE_CURSOR_SETUP_TABLE_HEAD.map((h) => (
                  <th key={h} className="text-left">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {CLAUDE_CURSOR_SETUP_TABLE_ROWS.map((row) => (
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
          <span>{s.apps.title}</span>
        </h2>
        <p className="doc-p">
          Claude Code: <code>{CLAUDE_CURSOR_SETUP_CLAUDE}</code>. Cursor: <code>{CLAUDE_CURSOR_SETUP_CURSOR}</code>.
          Confirm with <code>{CLAUDE_CURSOR_VERIFY_CLAUDE}</code> (look for vet402-wallet) or{" "}
          <code>{CLAUDE_CURSOR_VERIFY_CURSOR}</code>. Flags table:{" "}
          <Link href="/docs/wallet" className="doc-link">
            wallet doc
          </Link>
          .
        </p>
        <div className="mt-4 space-y-4">
          <CodeBlock
            code={[CLAUDE_CURSOR_SETUP_CLAUDE, CLAUDE_CURSOR_SETUP_CURSOR, CLAUDE_CURSOR_VERIFY_CLAUDE, CLAUDE_CURSOR_VERIFY_CURSOR].join("\n")}
            label="Register and confirm vet402-wallet"
          />
        </div>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>{s.beforeFund.title}</span>
        </h2>
        <p className="doc-p">{s.beforeFund.body}</p>
        <p className="mt-4 min-h-11">
          <CodeBlock code={WALLET_COMMAND} label="Wallet balance and limits in the terminal" />
        </p>

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>{s.rules.title}</span>
        </h2>
        <p className="doc-p">{s.rules.body}</p>
        <p className="mt-4 min-h-11">
          <CodeBlock code={CLAUDE_CURSOR_SPEND_RULES_EXAMPLE} label="~/.vet402/spend-rules.json after first setup" />
        </p>

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>{s.refused.title}</span>
        </h2>
        <p className="doc-p">{s.refused.body}</p>

        <h2 className="sec-head">
          <span className="sec-no">5.</span>
          <span>{s.limits.title}</span>
        </h2>
        <p className="doc-p">{s.limits.body}</p>

        <h2 className="sec-head">
          <span className="sec-no">6.</span>
          <span>{s.run.title}</span>
        </h2>
        <p className="doc-p">
          {s.run.body.replace("the wallet doc", "")}
          <Link href="/docs/wallet" className="doc-link">
            wallet doc
          </Link>
          .
        </p>
      </article>
    </main>
  );
}