// 「金は動いたか」を確かめる節の中身（エラー文の頁と、困りごとの頁が同じ物を出す）。文は shared-text.ts、コマンドは commands.ts。
import Link from "next/link";
import CodeBlock from "@/components/docs/CodeBlock";
import { AFTER_PAY_CHECK, AUTHORIZATION_CHECK } from "@/lib/x402-errors/commands";
import { ASKED_FULL_CHECK_FRAGMENT, ASKED_FULL_CHECK_HEADING } from "@/lib/x402/asked-pages-head";
import { MONEY_CHECK } from "@/lib/x402-errors/shared-text";

export function MoneyCheck({
  note,
  heading = MONEY_CHECK.heading,
  id = heading === ASKED_FULL_CHECK_HEADING ? ASKED_FULL_CHECK_FRAGMENT : "money",
}: {
  note?: string;
  heading?: string;
  id?: string;
}) {
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h2 id={id} className="sec-head">
        {heading}
      </h2>
      <p className="doc-p">
        {note ? `${note} ` : null}
        {MONEY_CHECK.intro}
      </p>
      <p className="doc-p">{MONEY_CHECK.paste}</p>
      <h3 className="font-semibold">{MONEY_CHECK.authorization.title}</h3>
      <p className="doc-p">{MONEY_CHECK.authorization.before}</p>
      <CodeBlock code={AUTHORIZATION_CHECK} label={MONEY_CHECK.authorization.title} />
      <p className="doc-p">
        {MONEY_CHECK.authorization.after}
      </p>
      <h3 className="font-semibold">{MONEY_CHECK.solana.title}</h3>
      <ol className="list-decimal space-y-2 pl-5">
        {MONEY_CHECK.solana.steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <p>
        <a href={MONEY_CHECK.solanaUrl} className="doc-link inline-flex min-h-11 items-center" rel="noopener">
          Before retrying a failed payment (SDK README)
        </a>
      </p>
      <h3 className="font-semibold">{MONEY_CHECK.transaction.title}</h3>
      <p className="doc-p">{MONEY_CHECK.transaction.before}</p>
      <CodeBlock code={AFTER_PAY_CHECK} label={MONEY_CHECK.transaction.title} />
      <p className="doc-p">
        {MONEY_CHECK.transaction.after}
      </p>
      <p>
        <Link href="/docs/after-payment" className="doc-link inline-flex min-h-11 items-center">
          What the fields mean
        </Link>
      </p>
    </section>
  );
}
