import type { Metadata } from "next";
import CodeBlock from "@/components/docs/CodeBlock";
import { TableScroll } from "@/components/site/TableScroll";
import { WideColumn } from "@/components/site/WideColumn";
import { buildMonth } from "@/lib/build-month";
import {
  DOCS_WALLET_DESCRIPTION,
  DOCS_WALLET_TITLE,
  WALLET_AGENT_TEXT,
  WALLET_APPS,
  WALLET_APPS_TEXT,
  WALLET_BACKUP_TEXT,
  WALLET_BALANCE_TEXT,
  WALLET_COMMAND,
  WALLET_EXIT_CODES,
  WALLET_FUND_TEXT,
  WALLET_KEY_PRESENT_TEXT,
  WALLET_LIMITS_CHANGE,
  WALLET_LIMITS_TEXT,
  WALLET_SETUP_COMMAND,
  WALLET_STOP_STEPS,
  WALLET_SYSTEMS,
  WALLET_TRY_PROMPT,
  WALLET_TRY_TEXT,
  WALLET_WHAT_HAPPENS,
} from "@/lib/docs/wallet-page-text";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: DOCS_WALLET_TITLE,
  description: DOCS_WALLET_DESCRIPTION,
  path: "/docs/wallet",
  markdown: true,
  perRouteOgImage: true,
});

const P = "text-[0.8125rem] text-brand";

export default function WalletDocsPage() {
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <WideColumn />
      <article className="sheet sheet-wide mt-6 space-y-10">
        <div>
          <div className="page-meta">
            <div className="page-meta-col">
              <span>vet402 setup</span>
              <span>USDC on Base</span>
              <span>
                Key: <span className="text-signal">stays on your computer</span>
              </span>
            </div>
            <div className="page-meta-col">
              <span>vet402</span>
              <span>{buildMonth()}</span>
            </div>
          </div>
          <h1 className="page-title mt-8">{DOCS_WALLET_TITLE}</h1>
          <p className="mt-3 max-w-[62ch] text-brand">{DOCS_WALLET_DESCRIPTION}</p>
        </div>

        <section id="setup" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Set it up</h2>
          <CodeBlock label="Set up a wallet" code={WALLET_SETUP_COMMAND} wrap />
          <p className={P}>{WALLET_WHAT_HAPPENS}</p>
        </section>

        <section id="limits" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Limits</h2>
          <p className={P}>{WALLET_LIMITS_TEXT}</p>
          <p className={P}>{WALLET_LIMITS_CHANGE}</p>
        </section>

        <section id="backup" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Save your recovery words</h2>
          <CodeBlock label="Show the recovery words" code={`${WALLET_COMMAND} backup`} wrap />
          <p className={P}>{WALLET_BACKUP_TEXT}</p>
        </section>

        <section id="fund" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Add a little USDC</h2>
          <p className={P}>{WALLET_FUND_TEXT}</p>
        </section>

        <section id="try" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Try it</h2>
          <p className={P}>{WALLET_TRY_TEXT}</p>
          <CodeBlock label="First prompt" code={WALLET_TRY_PROMPT} wrap />
        </section>

        <section id="balance" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">See the balance</h2>
          <CodeBlock label="Show the balance" code={WALLET_COMMAND} wrap />
          <p className={P}>{WALLET_BALANCE_TEXT}</p>
        </section>

        <section id="stop" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Stop using it</h2>
          <ol className={`list-decimal space-y-3 pl-5 ${P}`}>
            {WALLET_STOP_STEPS.map((step) => (
              <li key={step.text}>
                {step.text}
                {step.code ? <CodeBlock label="Disconnect" code={step.code} className="mt-2" wrap /> : null}
              </li>
            ))}
          </ol>
        </section>

        <section id="systems" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Where it runs</h2>
          <p className={P}>{WALLET_SYSTEMS}</p>
        </section>

        <section id="agents" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">When an AI agent runs it</h2>
          <p className={P}>{WALLET_AGENT_TEXT}</p>
          <p className={P}>{WALLET_EXIT_CODES}</p>
        </section>

        <section id="apps" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Pick one app</h2>
          <p className={P}>{WALLET_APPS_TEXT}</p>
          <TableScroll label={WALLET_APPS.label}>
            <table className="fact-table">
              <caption className="sr-only">{WALLET_APPS.label}</caption>
              <thead>
                <tr>
                  {WALLET_APPS.head.map((h) => (
                    <th key={h} scope="col">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {WALLET_APPS.rows.map((row) => (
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

        <section id="existing-key" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">You already have a key in your settings</h2>
          <p className={P}>{WALLET_KEY_PRESENT_TEXT}</p>
          <CodeBlock label="Bring your own key" code={`${WALLET_COMMAND} restore`} wrap />
          <p className={P}>
            To write the settings by hand:{" "}
            <a href="/connect#connect-own-key" className="underline">
              /connect
            </a>
            .
          </p>
        </section>
      </article>
    </main>
  );
}
