import type { Metadata } from "next";
import CodeBlock from "@/components/docs/CodeBlock";
import { TableScroll } from "@/components/site/TableScroll";
import { WideColumn } from "@/components/site/WideColumn";
import { buildMonth } from "@/lib/build-month";
import {
  BAZAAR_AGENTKIT,
  BAZAAR_AGENTKIT_INSTALL,
  BAZAAR_CURL,
  BAZAAR_CURL_RESPONSE,
  BAZAAR_LEAD,
  BAZAAR_NOTES,
  BAZAAR_VET402_FIELDS,
  BAZAAR_X402,
  BAZAAR_X402_INSTALL,
  DOCS_BAZAAR_DESCRIPTION,
  DOCS_BAZAAR_TITLE,
} from "@/lib/docs/bazaar-page-text";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: DOCS_BAZAAR_TITLE,
  description: DOCS_BAZAAR_DESCRIPTION,
  path: "/docs/bazaar",
  markdown: true,
  perRouteOgImage: true,
});

const P = "text-[0.8125rem] text-brand";

export default function BazaarDocsPage() {
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <WideColumn />
      <article className="sheet sheet-wide mt-6 space-y-10">
        <div>
          <div className="page-meta">
            <div className="page-meta-col">
              <span>AgentKit, x402 client</span>
              <span>Discovery</span>
              <span>
                Key: <span className="text-signal">not required</span>
              </span>
            </div>
            <div className="page-meta-col">
              <span>vet402</span>
              <span>{buildMonth()}</span>
            </div>
          </div>
          <h1 className="page-title mt-8">{DOCS_BAZAAR_TITLE}</h1>
          <p className="mt-3 max-w-[62ch] text-brand">{DOCS_BAZAAR_DESCRIPTION}</p>
          <p className={`mt-3 max-w-[62ch] ${P}`}>{BAZAAR_LEAD}</p>
        </div>

        <section id="agentkit" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">AgentKit</h2>
          <p className={P}>
            <code className="text-brand-deep">@coinbase/agentkit</code> paginates through{" "}
            <code className="text-brand-deep">/discovery/resources</code> for the base URL you pass as{" "}
            <code className="text-brand-deep">facilitator</code>, then filters locally.
          </p>
          <CodeBlock label="Install" code={BAZAAR_AGENTKIT_INSTALL} />
          <CodeBlock label="agentkit-discovery.ts" code={BAZAAR_AGENTKIT} />
        </section>

        <section id="x402-client" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">x402 Bazaar client</h2>
          <CodeBlock label="Install" code={BAZAAR_X402_INSTALL} />
          <CodeBlock label="bazaar-client.ts" code={BAZAAR_X402} />
        </section>

        <section id="curl" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">curl</h2>
          <CodeBlock label="Search" code={BAZAAR_CURL} />
          <p className={P}>Example JSON shape (counts are illustrative):</p>
          <CodeBlock label="Response" code={BAZAAR_CURL_RESPONSE} />
        </section>

        <section id="vet402-fields" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">extensions.vet402</h2>
          <TableScroll label={BAZAAR_VET402_FIELDS.label}>
            <table className="fact-table">
              <caption className="sr-only">{BAZAAR_VET402_FIELDS.label}</caption>
              <thead>
                <tr>
                  {BAZAAR_VET402_FIELDS.head.map((h) => (
                    <th key={h} scope="col">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {BAZAAR_VET402_FIELDS.rows.map((row) => (
                  <tr key={row[0]}>
                    {row.map((cell, i) => (
                      <td key={i} className={i === 0 ? "text-brand-deep" : "text-brand"}>
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </section>

        <section id="notes" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Before you pay</h2>
          <ul className={`list-disc space-y-1 pl-5 ${P}`}>
            {BAZAAR_NOTES.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </section>
      </article>
    </main>
  );
}