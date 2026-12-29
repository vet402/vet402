import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import CodeBlock from "@/components/docs/CodeBlock";
import { AFTER_PAY_DO_RULE } from "@/lib/answer-summary/summary";
import { keylessAfterPayPerMinute } from "@/lib/api/keyless-limits";
import { AFTER_PAY_WINDOW_DAYS } from "@/lib/after-pay/check";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { SHORT_TX_FORM } from "@/lib/short-url/refusal";
import { AUTHORIZATION_CHECK } from "@/lib/x402-errors/commands";
import { MONEY_CHECK, TIMED_OUT_TEXT } from "@/lib/x402-errors/shared-text";
import { safeJsonLd } from "@/lib/util/json-ld";

const PATH = "/docs/after-payment";

export const metadata: Metadata = pageMetadata({
  title: "After you pay an x402 seller",
  description:
    "How to call check_after_payment or POST /api/v1/after-pay after your wallet paid. vet402 does not refund that payment.",
  path: PATH,
  markdown: true,
});

const CURL = `curl -sL -X POST https://vet402.com/api/v1/after-pay \\
  -H 'content-type: application/json' \\
  -d '{"network":"eip155:8453","transaction":"0xTRANSACTION","payer":"0xYOUR_WALLET","url":"https://seller.example/api"}'`;

export default async function AfterPaymentPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const perMinute = keylessAfterPayPerMinute();
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "API reference", path: "/docs/api" },
    { name: "After payment", path: PATH },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet space-y-6 text-[0.8125rem] text-brand">
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />
        <h1 className="page-title mt-8">After you pay</h1>
        <p className="doc-p">
          Use this after your own wallet has paid an x402 seller. The check reads the transaction on its chain and
          vet402&apos;s record of its own purchases. It does not pay and it does not sign. It is a measurement. It is
          not a guarantee that the seller will deliver the next call.
        </p>
        <ol className="list-decimal space-y-3 pl-5">
          <li>
            Keep the seller <code>PAYMENT-RESPONSE</code> header, or the network (for example{" "}
            <code>eip155:8453</code>) and the transaction hash. An optional <code>url</code> is the https URL you paid.
            Optional <code>method</code> and <code>payer</code> narrow the read.
          </li>
          <li>
            Call hosted MCP <code>check_after_payment</code>, or <code>POST /api/v1/after-pay</code> with the same
            fields. The curl below sends <code>network</code> and <code>transaction</code>, which both accept. To pass
            the payment header instead, HTTP uses <code>paymentResponse</code> and MCP uses <code>payment_response</code>
            . No API key. Up to {perMinute} requests a minute per IP.
          </li>
          <li>
            Follow <code>summary.next</code>. {AFTER_PAY_DO_RULE}
          </li>
          <li>
            Read <code>payment.status</code>, <code>payee.status</code>, and <code>delivery</code>.{" "}
            <code>match</code> means the recipient fits a payTo the catalog lists for that URL and method.{" "}
            <code>mismatch</code> means no recipient fits. <code>payee_match_asset_unverified</code> means the recipient
            fits and the asset was not confirmed. That status is not a ground for a refund from vet402.{" "}
            <code>past_payee_match</code> means the current listing names another recipient and purchases
            vet402 made of that listing settled to this one. When one transaction pays more than one recipient,{" "}
            <code>payment.ambiguous</code> is true and <code>payee.status</code> is <code>not_checked</code>.{" "}
            <code>not_found</code> means not found yet, so check again later.
          </li>
          <li>
            <code>refund_basis.summary</code> is an English statement you can send the seller. It is null when the
            transaction is vet402&apos;s own purchase. vet402 has no contact for the seller to give you.{" "}
            <code>POST /api/v1/after-pay/refund-basis</code> returns a longer statement for the same body. vet402 does
            not refund the payment. The transfer went to the seller. Whether that seller can void or refund depends on
            the payment scheme. See{" "}
            <Link href="/x402/refunds" className="doc-link">
              x402 refunds
            </Link>
            .
          </li>
          <li>
            <code>delivery</code> counts paid requests vet402 itself made to that listing in the last{" "}
            {AFTER_PAY_WINDOW_DAYS} days. vet402 did not see the response your wallet received.{" "}
            <code>delivery.counts_scope</code> says whether the counts are from the paid chain (<code>paid_chain</code>)
            or from any chain (<code>all_chains</code>).
          </li>
        </ol>
        <CodeBlock code={CURL} label="POST /api/v1/after-pay" />
        <p className="doc-p">
          For a tool that can open a page and nothing else, open{" "}
          <code className="[overflow-wrap:anywhere]">{SHORT_TX_FORM}</code>, with a network name such as base or solana. It
          answers in plain text from the same read, without the URL you paid, and shares the limit above. When you leave the
          network out, vet402 answers if the form of the id or its own index settles it. Otherwise it names the networks to
          try. The hash is part of the address, so it is in vet402&apos;s request logs. With POST it is in the body.
        </p>
        <h2 id="empty-answer" className="sec-head scroll-mt-32">
          The answer came back empty
        </h2>
        <p className="doc-p">
          A paid call can answer 200 with an empty body, or with no results in it. The payment still went through.
          vet402 counts a non-empty 2xx as delivered and does not judge the results, so a delivered record says nothing
          about this.
        </p>
        <ol className="list-decimal space-y-3 pl-5">
          <li>
            Run the check above and read <code>summary.money.moved</code> and <code>payment.from</code>. When moved is{" "}
            <code>yes</code> and <code>payment.from</code> is your wallet, the money left your wallet for{" "}
            <code>summary.money.to</code>. When <code>payment.from</code> is another wallet, it is not your payment, so find
            your own transaction hash first.
          </li>
          <li>
            Send the seller <code>refund_basis.summary</code> with your request and the response you got. Ask whether it
            charges for an empty result, and ask for the result or a refund. Look for a contact on the seller&apos;s own site
            or in its OpenAPI file.
          </li>
          <li>
            Do not pay for the same request again to see whether it fills in. That is a second purchase, and it can come back
            empty too.
          </li>
        </ol>
        <h2 id="timed-out" className="sec-head scroll-mt-32">
          Timed out, no hash
        </h2>
        <p className="doc-p">{TIMED_OUT_TEXT.first}</p>
        <p className="doc-p">{TIMED_OUT_TEXT.order}</p>
        <h3 className="font-semibold">{MONEY_CHECK.authorization.title}</h3>
        <p className="doc-p">{MONEY_CHECK.paste}</p>
        <p className="doc-p">{MONEY_CHECK.authorization.before}</p>
        <CodeBlock code={AUTHORIZATION_CHECK} label={MONEY_CHECK.authorization.title} />
        <ul className="list-disc space-y-1 pl-5">
          {TIMED_OUT_TEXT.results.map((r) => (
            <li key={r.word}>
              <code>{r.word}</code>: {r.means}
            </li>
          ))}
        </ul>
        <p className="doc-p">{MONEY_CHECK.authorization.after}</p>
        <p className="doc-p">
          For Solana, follow the{" "}
          <Link href="/errors/settle-unconfirmed#money" className="doc-link">
            Solana check
          </Link>
          .
        </p>
        <p className="doc-p">
          If a payment came back with an error, look the error up in{" "}
          <Link href="/errors" className="doc-link">
            x402 payment errors
          </Link>
          .
        </p>
        <p className="doc-p">
          Tool reference:{" "}
          <Link href="/docs/mcp#tools" className="doc-link">
            hosted MCP
          </Link>
          . Field reference:{" "}
          <Link href="/docs/api" className="doc-link">
            API
          </Link>
          .
        </p>
      </article>
    </main>
  );
}
