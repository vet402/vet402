import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProtectSignupFlow } from "@/components/protect-signup/ProtectSignupFlow";
import { protectSellerSignupEnabled, PROTECT_SIGNUP_PATH } from "@/lib/protect-signup/config";
import { parseSellerHostParam } from "@/lib/sellers/host";
import { pageMetadata } from "@/lib/seo";

export const dynamic = "force-dynamic";

const DESCRIPTION =
  "Build shop.json and run the protect-seller open command on your machine. vet402 does not take your private key, API key, or wallet.";

export const metadata: Metadata = pageMetadata({
  title: "Protect seller signup",
  description: DESCRIPTION,
  path: PROTECT_SIGNUP_PATH,
  noindex: true,
});

type Props = { searchParams: Promise<{ host?: string | string[] }> };

function initialUrlFromHost(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return "";
  const host = parseSellerHostParam(value);
  if (!host) return "";
  return `https://${host}/`;
}

export default async function ProtectSellerSignupPage({ searchParams }: Props) {
  if (!protectSellerSignupEnabled()) notFound();
  const { host } = await searchParams;
  const initialApiUrl = initialUrlFromHost(host);

  return (
    <main className="px-4 pt-8 pb-12 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet max-w-3xl">
        <h1 className="page-title mt-8">Protect seller signup</h1>
        <p className="doc-p">
          Build shop.json from what you sell, then run the open command on a machine you control. vet402 does not take your private key,
          API key, or wallet.
        </p>
        <ProtectSignupFlow initialApiUrl={initialApiUrl} />
      </article>
    </main>
  );
}