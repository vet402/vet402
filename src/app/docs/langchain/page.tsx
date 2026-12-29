import type { Metadata } from "next";
import CodeBlock from "@/components/docs/CodeBlock";
import { TableScroll } from "@/components/site/TableScroll";
import { WideColumn } from "@/components/site/WideColumn";
import { buildMonth } from "@/lib/build-month";
import {
  DOCS_LANGCHAIN_DESCRIPTION,
  DOCS_LANGCHAIN_TITLE,
  LANGCHAIN_AGENT,
  LANGCHAIN_BEFORE_USE,
  LANGCHAIN_INSTALL,
  LANGCHAIN_RESULTS,
  LANGCHAIN_TOOL,
} from "@/lib/docs/langchain-page-text";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: DOCS_LANGCHAIN_TITLE,
  description: DOCS_LANGCHAIN_DESCRIPTION,
  path: "/docs/langchain",
  markdown: true,
  perRouteOgImage: true,
});

const P = "text-[0.8125rem] text-brand";

export default function LangchainDocsPage() {
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <WideColumn />
      <article className="sheet sheet-wide mt-6 space-y-10">
        <div>
          <div className="page-meta">
            <div className="page-meta-col">
              <span>LangChain, TypeScript</span>
              <span>x402</span>
              <span>
                Key: <span className="text-signal">stays with the payer</span>
              </span>
            </div>
            <div className="page-meta-col">
              <span>vet402</span>
              <span>{buildMonth()}</span>
            </div>
          </div>
          <h1 className="page-title mt-8">{DOCS_LANGCHAIN_TITLE}</h1>
          <p className="mt-3 max-w-[62ch] text-brand">{DOCS_LANGCHAIN_DESCRIPTION}</p>
        </div>

        <section id="install" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Install</h2>
          <CodeBlock label="Install" code={LANGCHAIN_INSTALL} />
          <p className={P}>Node 20 or later, with &quot;type&quot;: &quot;module&quot; in package.json.</p>
        </section>

        <section id="tool" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">pay-tool.ts</h2>
          <CodeBlock label="pay-tool.ts" code={LANGCHAIN_TOOL} />
        </section>

        <section id="agent" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Give it to the agent</h2>
          <CodeBlock label="agent.ts" code={LANGCHAIN_AGENT} />
          <p className={P}>
            Your app sets taskId. One taskId buys one answer: use a new one for each purchase, and the same one when you
            run a task again.
          </p>
        </section>

        <section id="test" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Test it without money</h2>
          <p className={P}>
            <a href="https://vet402.com/docs/langchain-test.md" className="underline">
              pay-tool.test.ts
            </a>{" "}
            runs the tool with a signer that has no key: repeated and parallel calls, a cut answer, WARN, BLOCK, NO RECORD,
            vet402 down, another recipient, and a price above maxUsd.
          </p>
        </section>

        <section id="result" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">What the tool returns</h2>
          <TableScroll label={LANGCHAIN_RESULTS.label}>
            <table className="fact-table">
              <caption className="sr-only">{LANGCHAIN_RESULTS.label}</caption>
              <thead>
                <tr>
                  {LANGCHAIN_RESULTS.head.map((h) => (
                    <th key={h} scope="col">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {LANGCHAIN_RESULTS.rows.map((row) => (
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
          <p className={P}>
            Reason codes and options:{" "}
            <a href="/docs/safe-pay" className="underline">
              /docs/safe-pay
            </a>
            .
          </p>
        </section>

        <section id="before" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Before you use it</h2>
          <ul className={`list-disc space-y-1 pl-5 ${P}`}>
            {LANGCHAIN_BEFORE_USE.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </section>
      </article>
    </main>
  );
}
