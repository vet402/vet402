// ============================================================
// 請求の頁。script なし。店の文は「From the seller」の枠の中の文字だけ。
// ============================================================
import { exactUsdc } from "./amount";
import { INVOICE_CHAINS } from "./chains";
import type { InvoiceRow, InvoiceStatus } from "./types";

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const STATE: Record<Exclude<InvoiceStatus, "draft">, { headline: string; detail: string }> = {
  open: {
    headline: "Payment requested",
    detail: "Give this page's address to an AI agent or an x402 client. It pays the exact amount below from its own wallet.",
  },
  settling: {
    headline: "Payment in progress",
    detail: "A payment for this request is being confirmed on chain. Reload this page to see the result.",
  },
  paid: { headline: "Paid", detail: "The transfer below is confirmed on chain." },
  expired: { headline: "Expired", detail: "This request no longer takes a payment. Ask the seller for a new one." },
  cancelled: { headline: "Cancelled", detail: "This request no longer takes a payment. Ask the seller for a new one." },
};

const STYLE = `
body{margin:0;background:#f7f7f7;color:#111;font:1rem/1.55 system-ui,-apple-system,sans-serif}
main{box-sizing:border-box;max-width:34rem;margin:0 auto;padding:1.5rem 1rem 2.5rem}
article{background:#fff;border:1px solid #dedede;padding:1.25rem 1rem}
h1{margin:0 0 .5rem;font-size:1.375rem;line-height:1.3}
p{margin:0}
dl{margin:1.25rem 0 0}
dt{margin-top:.75rem;color:#555}
dd{margin:0;overflow-wrap:anywhere}
section{margin-top:1.25rem;padding:.75rem;border:1px solid #dedede;background:#fafafa}
h2{margin:0 0 .25rem;font-size:1rem}
section p{white-space:pre-wrap;overflow-wrap:anywhere}
.note{margin-top:1.25rem;color:#333}
a{color:#111;font-weight:500}`;

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)} | vet402</title>
<style>${STYLE}</style>
</head>
<body><main><article>
${body}
</article></main></body>
</html>`;
}

export function invoicePageHtml(row: InvoiceRow): string {
  const { headline, detail } = STATE[row.status as Exclude<InvoiceStatus, "draft">];
  const item = (label: string, value: string) => `<dt>${label}</dt><dd>${esc(value)}</dd>`;
  return page(
    headline,
    [
      `<h1>${headline}</h1>`,
      `<p>${detail}</p>`,
      "<dl>",
      item("Amount", `${exactUsdc(row.amountAtomic)} USDC`),
      item("Seller wallet", row.payTo),
      item("Network", INVOICE_CHAINS[row.network]?.label ?? row.network),
      row.status === "paid"
        ? item("Paid from", row.paidPayer ?? "") + item("Transaction", row.paidTx ?? "")
        : item("Expires (UTC)", row.expiresAt.toISOString().slice(0, 16).replace("T", " ")),
      "</dl>",
      row.status === "open"
        ? `<p><a href="/inv/${esc(row.id)}/pay">Pay with a browser wallet</a></p>`
        : "",
      row.merchantText.trim() && `<section><h2>From the seller</h2><p>${esc(row.merchantText.trim())}</p></section>`,
      `<p class="note">The money goes from the payer's wallet to the seller's wallet. vet402 never holds this money.</p>`,
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

export function invoiceNotFoundHtml(): string {
  return page("Not found", "<h1>Not found</h1>\n<p>There is no payment request at this address.</p>");
}
