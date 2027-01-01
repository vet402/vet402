import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/lib/db/client";
import { exactUsdc } from "@/lib/invoices/amount";
import { INVOICE_CHAINS } from "@/lib/invoices/chains";
import { invoicePagesEnabled } from "@/lib/invoices/config";
import { getInvoice } from "@/lib/invoices/store";
import { invoiceRequirements } from "@/lib/invoices/x402-invoice";
import { pageMetadata } from "@/lib/seo";
import { isUuid } from "@/lib/validation/uuid";
import InvoicePayWallet from "./InvoicePayWallet";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return pageMetadata({
    title: "Pay with a browser wallet",
    description: "Pay a USDC payment request from your browser wallet.",
    path: `/inv/${(await params).id}/pay`,
    noindex: true,
  });
}

export default async function InvoicePayPage({ params }: Props) {
  const { id } = await params;
  const db = invoicePagesEnabled() && isUuid(id) ? getDb() : null;
  const row = db && (await getInvoice(db, id));
  if (!row || row.status === "draft") notFound();
  // 支払い済み・取り消し・期限切れは、状態の頁が答える。確かめている間（settling）は、払った人がここで結果を待つ。
  if (row.status !== "settling" && !(row.status === "open" && invoiceRequirements(row, new Date()))) redirect(`/inv/${id}`);
  const facts = [
    ["Amount", `${exactUsdc(row.amountAtomic)} USDC`],
    ["Pay to", row.payTo],
    ["Network", INVOICE_CHAINS[row.network]!.label],
    ["Expires (UTC)", row.expiresAt.toISOString().slice(0, 16).replace("T", " ")],
  ];
  return (
    <main className="mx-auto w-full max-w-lg px-4 py-8 text-base">
      <h1 className="text-2xl font-semibold">Pay with a browser wallet</h1>
      <dl className="mt-4 space-y-3">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt className="text-sm">{name}</dt>
            <dd className="break-all font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      {row.merchantText.trim() ? (
        <section className="mt-4 border border-hair p-3">
          <h2 className="text-sm">From the seller</h2>
          <p className="mt-1 whitespace-pre-wrap break-words">{row.merchantText.trim()}</p>
        </section>
      ) : null}
      <InvoicePayWallet
        id={id}
        open={row.status === "open"}
        terms={{ network: row.network, payTo: row.payTo, amountAtomic: row.amountAtomic }}
      />
      <p className="mt-6 text-sm">The money goes from your wallet to the seller&apos;s wallet. vet402 never holds this money.</p>
    </main>
  );
}
