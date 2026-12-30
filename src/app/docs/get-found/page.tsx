import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import CodeBlock from "@/components/docs/CodeBlock";
import { TableScroll } from "@/components/site/TableScroll";
import { WideColumn } from "@/components/site/WideColumn";
import { buildMonth } from "@/lib/build-month";
import {
  CDP_GET_DISCOVERED_URL,
  DOCS_GET_FOUND_DESCRIPTION,
  DOCS_GET_FOUND_TITLE,
  GET_FOUND_ASK_TEXT,
  GET_FOUND_ASK_URL,
  GET_FOUND_BAZAAR_STEPS,
  GET_FOUND_BAZAAR_TEXT,
  GET_FOUND_CATALOGS,
  GET_FOUND_CATALOGS_TEXT,
  GET_FOUND_DECLARE_RULES,
  GET_FOUND_DECLARE_TEXT,
  GET_FOUND_DIAGNOSE_CODE,
  GET_FOUND_DIAGNOSE_TEXT,
  GET_FOUND_INSTALL,
  GET_FOUND_LINT_CODE,
  GET_FOUND_LINT_TEXT,
  GET_FOUND_ORDER_TEXT,
  GET_FOUND_QUEUE_CODE,
  GET_FOUND_QUEUE_FIELDS,
  GET_FOUND_QUEUE_TEXT,
  GET_FOUND_RECORD_CODE,
  GET_FOUND_RECORD_TEXT,
  GET_FOUND_PROXY_TEXT,
  GET_FOUND_RUN_TEXT,
  GET_FOUND_TESTNET_TEXT,
  GET_FOUND_SERVER_CODE,
  GET_FOUND_TIMES,
  GET_FOUND_TIMES_TEXT,
  GET_FOUND_VALIDATE_CODE,
  GET_FOUND_VALIDATE_TEXT,
} from "@/lib/docs/get-found-text";
import type { DocTableData } from "@/lib/docs/safe-pay-details";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: DOCS_GET_FOUND_TITLE,
  description: DOCS_GET_FOUND_DESCRIPTION,
  path: "/docs/get-found",
  markdown: true,
  perRouteOgImage: true,
});

const P = "text-[0.8125rem] text-brand";
/** 文の中の住所は、狭い画面で折り返す。 */
const LINK = "underline break-words";

function withLinks(text: string): ReactNode[] {
  return text.split(/(https:\/\/[^\s,]*[^\s,.])/).map((part, i) =>
    i % 2 ? (
      <a key={i} href={part} className={LINK}>
        {part}
      </a>
    ) : (
      part
    ),
  );
}

function DocTable({ table }: { table: DocTableData }) {
  return (
    <TableScroll label={table.label}>
      <table className="fact-table">
        <caption className="sr-only">{table.label}</caption>
        <thead>
          <tr>
            {table.head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => (
            <tr key={row[0]}>
              {row.map((cell, i) => (
                <td key={i} className={i === 0 ? "text-brand-deep" : "text-brand"}>
                  {/^POST https/.test(cell) ? cell : withLinks(cell)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-32 space-y-3">
      <h2 className="sec-head">{title}</h2>
      {children}
    </section>
  );
}

export default function GetFoundDocsPage() {
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <WideColumn />
      <article className="sheet sheet-wide mt-6 space-y-10">
        <div>
          <div className="page-meta">
            <div className="page-meta-col">
              <span>For sellers</span>
              <span>x402 on Base</span>
            </div>
            <div className="page-meta-col">
              <span>vet402</span>
              <span>{buildMonth()}</span>
            </div>
          </div>
          <h1 className="page-title mt-8">{DOCS_GET_FOUND_TITLE}</h1>
          <p className="mt-3 max-w-[62ch] text-brand">{DOCS_GET_FOUND_DESCRIPTION}</p>
        </div>

        <Section id="declare" title="1. Say what your URL takes and returns">
          <p className={P}>{GET_FOUND_DECLARE_TEXT}</p>
          <CodeBlock label="Install" code={GET_FOUND_INSTALL} wrap />
          <CodeBlock label="server.mjs" code={GET_FOUND_SERVER_CODE} />
          <p className={P}>{GET_FOUND_RUN_TEXT}</p>
          <p className={P}>{GET_FOUND_PROXY_TEXT}</p>
          <p className={P}>{GET_FOUND_TESTNET_TEXT}</p>
          <ul className={`list-disc space-y-2 pl-5 ${P}`}>
            {GET_FOUND_DECLARE_RULES.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </Section>

        <Section id="test" title="2. Test before you release">
          <CodeBlock label="Test the 402 on your computer" code={GET_FOUND_LINT_CODE} wrap />
          <p className={P}>{GET_FOUND_LINT_TEXT}</p>
          <CodeBlock label="Test the 402 at its public address" code={GET_FOUND_DIAGNOSE_CODE} wrap />
          <p className={P}>{GET_FOUND_DIAGNOSE_TEXT}</p>
          <CodeBlock label="Test the declared input and output" code={GET_FOUND_VALIDATE_CODE} wrap />
          <p className={P}>{GET_FOUND_VALIDATE_TEXT}</p>
        </Section>

        <Section id="bazaar" title="3. Get into the CDP Bazaar">
          <p className={P}>{GET_FOUND_BAZAAR_TEXT}</p>
          <ol className={`list-decimal space-y-2 pl-5 ${P}`}>
            {GET_FOUND_BAZAAR_STEPS.map((step) => (
              <li key={step}>{withLinks(step)}</li>
            ))}
          </ol>
          <p className={P}>
            CDP&apos;s guide:{" "}
            <a href={CDP_GET_DISCOVERED_URL} className={LINK}>
              {CDP_GET_DISCOVERED_URL}
            </a>
          </p>
        </Section>

        <Section id="catalogs" title="Other catalogs vet402 reads">
          <p className={P}>{GET_FOUND_CATALOGS_TEXT}</p>
          <DocTable table={GET_FOUND_CATALOGS} />
        </Section>

        <Section id="first-record" title="4. When a first record can appear">
          <p className={P}>{GET_FOUND_TIMES_TEXT}</p>
          <DocTable table={GET_FOUND_TIMES} />
          <p className={P}>{GET_FOUND_ORDER_TEXT}</p>
          <p className={P}>{GET_FOUND_QUEUE_TEXT}</p>
          <CodeBlock label="Read the state of the record" code={GET_FOUND_QUEUE_CODE} wrap />
          <DocTable table={GET_FOUND_QUEUE_FIELDS} />
        </Section>

        <Section id="record" title="5. Read your record">
          <CodeBlock label="Read your record" code={GET_FOUND_RECORD_CODE} wrap />
          <p className={P}>{GET_FOUND_RECORD_TEXT}</p>
        </Section>

        <Section id="ask" title="6. Ask for a free test purchase">
          <p className={P}>{GET_FOUND_ASK_TEXT}</p>
          <p className={P}>
            Ask here:{" "}
            <Link href="/sellers/plan#free-remeasure" className={LINK}>
              {GET_FOUND_ASK_URL}
            </Link>
          </p>
          <p className={P}>
            What the verdicts mean and how to fix one:{" "}
            <a href="/docs/sellers.md" className={LINK}>
              /docs/sellers.md
            </a>
          </p>
        </Section>
      </article>
    </main>
  );
}
