import { MCP_TOOL_DAILY_NOTE } from "@/lib/keyless-daily/config";
import type { Metadata } from "next";
import CodeBlock from "@/components/docs/CodeBlock";
import DocsToc, { type TocItem } from "@/components/docs/DocsToc";
import { WideColumn } from "@/components/site/WideColumn";
import { buildMonth } from "@/lib/build-month";
import {
  DOCS_SAFE_PAY_DESCRIPTION,
  DOCS_SAFE_PAY_TITLE,
  FETCH_WRAPPER,
  BEFORE_PAY_SIGNATURE,
  PAY_FUNCTION,
  SAFE_PAY_ACROSS_PROCESSES,
  SAFE_PAY_KEEPS,
  SAFE_PAY_RULES,
  X402_FETCH_HOOKS,
} from "@/lib/docs/safe-pay-page-text";
import {
  FALLBACK_NOTE,
  JOURNAL_FAILURES,
  MEMORY_JOURNAL_NOTE,
  MCP_TOOLS_NOTE,
  NETWORKS,
  NETWORKS_NOTE,
  OPTIONS_NOTES,
  PACKAGES,
  REASON_CODES,
  REPEAT_MEMORY,
  REPEAT_NOTES,
  SAFE_PAY_OPTIONS,
  SAFE_PAY_ORDER,
  STATUS_AND_MONEY,
  TERMS_COMPARED,
  VERDICT_BY_FUNCTION,
  type DocTableData,
} from "@/lib/docs/safe-pay-details";
import { TableScroll } from "@/components/site/TableScroll";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: DOCS_SAFE_PAY_TITLE,
  description: DOCS_SAFE_PAY_DESCRIPTION,
  path: "/docs/safe-pay",
  markdown: true,
  perRouteOgImage: true,
});

const TOC: TocItem[] = [
  { href: "#function", label: "In your pay function" },
  { href: "#fetch", label: "As a fetch wrapper" },
  { href: "#why", label: "What stays with you" },
  { href: "#rules", label: "What it does" },
  { href: "#compare", label: "Order and comparison" },
  { href: "#verdicts", label: "WARN and no record" },
  { href: "#repeat", label: "Across restarts" },
  { href: "#result", label: "Read the result" },
  { href: "#options", label: "Options" },
  { href: "#networks", label: "Networks" },
  { href: "#packages", label: "Which package" },
  { href: "#plan", label: "Plan without the SDK" },
  { href: "#report", label: "Report a result" },
];

function DocTable({ data }: { data: DocTableData }) {
  return (
    <TableScroll label={data.label}>
      <table className="fact-table">
        <caption className="sr-only">{data.label}</caption>
        <thead>
          <tr>
            {data.head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row) => (
            <tr key={row.join("|")}>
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
  );
}

const PLAN_CALL = `# ${MCP_TOOL_DAILY_NOTE}
curl -sL https://vet402.com/mcp -H 'content-type: application/json' \\
  -H 'accept: application/json, text/event-stream' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"safe_pay_plan","arguments":{"url":"https://api.example.com/v1/quote"}}}'`;

export default function SafePayDocsPage() {
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <DocsToc items={TOC} />
      <WideColumn />
      <article className="sheet sheet-wide mt-6 space-y-10">
        <div>
          <div className="page-meta">
            <div className="page-meta-col">
              <span>@vet402/sdk safePay</span>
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
          <h1 className="page-title mt-8">{DOCS_SAFE_PAY_TITLE}</h1>
          <p className="mt-3 max-w-[62ch] text-brand">{DOCS_SAFE_PAY_DESCRIPTION}</p>
        </div>

        <section id="function" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">In your pay function</h2>
          <p className="text-[0.8125rem] text-brand">
            <code className="text-brand-deep">npm install @vet402/sdk@0.16.0 viem</code>. Replace the call that pays with
            safePay. Program:{" "}
            <a href="https://vet402.com/docs/sdk-program.md" className="underline">
              sdk-program.md
            </a>
            . Python:{" "}
            <a href="https://vet402.com/docs/python.md" className="underline">
              python.md
            </a>
            .{" "}
            <a href="/docs/langchain" className="underline">
              LangChain
            </a>
            .
          </p>
          <p className="text-[0.8125rem] text-brand">{FALLBACK_NOTE}</p>
          <CodeBlock label="safePay in a runtime's pay function" code={PAY_FUNCTION} />
        </section>

        <section id="fetch" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">As a fetch wrapper</h2>
          <p className="text-[0.8125rem] text-brand">
            wrapFetchWithSafePay(fetch, account, options) takes your signer, where @x402/fetch takes a client. It resolves with
            the answer, or throws SafePayError with the full result. To keep @x402/fetch, add the
            hooks under WARN, no record and no answer.
          </p>
          <CodeBlock label="wrapFetchWithSafePay" code={FETCH_WRAPPER} />
        </section>

        <section id="why" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">What stays with you</h2>
          <ul className="list-disc space-y-1 pl-5 text-[0.8125rem] text-brand">
            {SAFE_PAY_KEEPS.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </section>

        <section id="rules" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">What it does</h2>
          <ul className="list-disc space-y-1 pl-5 text-[0.8125rem] text-brand">
            {SAFE_PAY_RULES.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </section>

        <section id="compare" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">What is read, in order, and what is compared</h2>
          <ol className="list-decimal space-y-1 pl-5 text-[0.8125rem] text-brand">
            {SAFE_PAY_ORDER.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ol>
          <p className="text-[0.8125rem] text-brand">
            pay and payOrRefuse compare the same. payOrRefuse reads the decision before the 402.
          </p>
          <DocTable data={TERMS_COMPARED} />
        </section>

        <section id="verdicts" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">WARN, no record and no answer, by function</h2>
          <DocTable data={VERDICT_BY_FUNCTION} />
          <p className="text-[0.8125rem] text-brand">{BEFORE_PAY_SIGNATURE}</p>
          <CodeBlock label="@x402/fetch with vet402 before each signature" code={X402_FETCH_HOOKS} />
        </section>

        <section id="repeat" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Across restarts and servers</h2>
          <p className="text-[0.8125rem] text-brand">
            createFilePaymentJournal keeps the record of a payment on disk, with no key and no signature in it. Servers on different machines need storage they
            share: any object with get and put works for paying. Tools that look up an earlier payment by its
            URL, without the method and body, also need list.
          </p>
          <CodeBlock label="paymentJournal" code={SAFE_PAY_ACROSS_PROCESSES} />
          <DocTable data={REPEAT_MEMORY} />
          <ul className="list-disc space-y-1 pl-5 text-[0.8125rem] text-brand">
            {REPEAT_NOTES.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <DocTable data={JOURNAL_FAILURES} />
          <p className="text-[0.8125rem] text-brand">{MEMORY_JOURNAL_NOTE}</p>
        </section>

        <section id="result" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Read the result</h2>
          <p className="text-[0.8125rem] text-brand">
            Read status and paymentState first, then reasonCodes. status is about the whole job: the money moved and the
            answer arrived. paymentState is about the money. Decide from status what to do with response: it can be part of an
            answer or an error page.
          </p>
          <DocTable data={STATUS_AND_MONEY} />
          <DocTable data={REASON_CODES} />
          <ul className="list-disc space-y-1 pl-5 text-[0.8125rem] text-brand">
            <li>
              <code className="text-brand-deep">attempts</code>: each URL tried, vet402&apos;s verdict, whether it was
              signed and paid, the transaction and the USD signed.
            </li>
            <li>
              <code className="text-brand-deep">delivery</code>: whether the answer arrived (a 2xx status, a body, and the
              content type the seller declared), and whether the body fits a declared output schema.
            </li>
            <li>
              <code className="text-brand-deep">receipt</code>: the transaction, the seller&apos;s 402, the answer&apos;s
              status and body hash and vet402&apos;s verdict, signed by the payer&apos;s wallet as EIP-712 typed data.
            </li>
            <li>
              <code className="text-brand-deep">refundRequest</code>: when a signed payment did not deliver, a ready text
              and the evidence for the seller.
            </li>
          </ul>
        </section>

        <section id="options" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Options</h2>
          <DocTable data={SAFE_PAY_OPTIONS} />
          <ul className="list-disc space-y-1 pl-5 text-[0.8125rem] text-brand">
            {OPTIONS_NOTES.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </section>

        <section id="networks" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Networks and currency</h2>
          <DocTable data={NETWORKS} />
          <p className="text-[0.8125rem] text-brand">{NETWORKS_NOTE}</p>
        </section>

        <section id="packages" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Which package</h2>
          <DocTable data={PACKAGES} />
          <p className="text-[0.8125rem] text-brand">{MCP_TOOLS_NOTE}</p>
        </section>

        <section id="plan" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Plan without the SDK</h2>
          <p className="text-[0.8125rem] text-brand">
            In another language, read the plan and sign with your own code. The hosted MCP tool
            safe_pay_plan returns the payee, the price of the last delivered purchase as suggested_max_usd, and each
            alternative with same_input_shape and pay_automatically. GET /api/v1/check returns the same alternatives
            and inputShapeHash.
          </p>
          <CodeBlock label="safe_pay_plan" code={PLAN_CALL} />
          <p className="text-[0.8125rem] text-brand">
            A plan can have a protect block. Its fields:{" "}
            <a href="https://vet402.com/schemas/safe_pay_protect.v1.json" className="underline">
              safe_pay_protect.v1.json
            </a>
            .
          </p>
        </section>

        <section id="report" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Report a result</h2>
          <p className="text-[0.8125rem] text-brand">
            A runtime may send {`{"receipt": result.receipt}`} to POST /api/v1/safepay/reports. vet402 counts a report when the receipt
            signature checks and the transaction is found on chain, once per transaction. The seller page shows the
            counts of delivered and not delivered reports, with no body and no buyer. Until the report store is open, the
            route answers 503 with not_accepting_yet and keeps nothing.
          </p>
        </section>
      </article>
    </main>
  );
}
