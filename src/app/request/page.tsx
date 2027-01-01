import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { invoicePagesEnabled } from "@/lib/invoices/config";
import { pageMetadata } from "@/lib/seo";
import RequestPayment from "./RequestPayment";

export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata({
  title: "Request a payment",
  description: "Sign once with your wallet to open a page where people and AI agents pay you in USDC.",
  path: "/request",
  noindex: true,
});

export default function RequestPage() {
  if (!invoicePagesEnabled()) notFound();
  return (
    <main className="mx-auto w-full max-w-lg px-4 py-8 text-base">
      <h1 className="text-2xl font-semibold">Request a payment</h1>
      <p className="mt-2">
        Sign once and get a page where people and AI agents pay you in USDC. The money goes from the payer&apos;s wallet to yours. vet402
        never holds this money.
      </p>
      <RequestPayment />
    </main>
  );
}
