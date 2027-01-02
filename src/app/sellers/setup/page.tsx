import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SellerSetupFlow } from "@/components/seller-setup/SellerSetupFlow";
import { sellerSetupEnabled, SELLER_SETUP_PATH } from "@/lib/seller-setup/config";
import { pageMetadata } from "@/lib/seo";

export const dynamic = "force-dynamic";

const DESCRIPTION =
  "Enter one HTTPS API URL and method. vet402 answers which setup part to do next and how each part looks today.";

export const metadata: Metadata = pageMetadata({
  title: "Seller setup",
  description: DESCRIPTION,
  path: SELLER_SETUP_PATH,
  noindex: true,
});

type Props = { searchParams: Promise<{ url?: string | string[] }> };

function initialUrlFromQuery(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return "";
  if (!value.startsWith("https://")) return "";
  if (value.length > 2048) return "";
  return value;
}

export default async function SellerSetupPage({ searchParams }: Props) {
  if (!sellerSetupEnabled()) notFound();
  const { url } = await searchParams;
  const initialApiUrl = initialUrlFromQuery(url);

  return (
    <main className="px-4 pt-8 pb-12 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet max-w-3xl">
        <h1 className="page-title mt-8">Seller setup</h1>
        <p className="doc-p">
          Enter the HTTPS URL and method of one x402 endpoint. vet402 reads the 402 terms, Protect registration, receipts, invoice page,
          and the last paid test, then names the one part to do next.
        </p>
        <SellerSetupFlow initialUrl={initialApiUrl} />
      </article>
    </main>
  );
}
