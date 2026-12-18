import Link from "next/link";
import {
  PRO_KEYLESS_DOCS_HREF,
  PRO_USDC_DOCS_HREF,
  proKeylessOfferSentence,
  proUsdcClientCapNote,
  proUsdcOfferSentence,
} from "@/lib/billing/pro-usdc-copy";

/**
 * Lines under the Pro price: pay in USDC with no API key (keyless, 2026-12-12 on /pricing), or with the key you
 * already have. Each links to its endpoint in the API reference.
 */
export function ProUsdcOffer({ className = "doc-p mt-4" }: { className?: string } = {}) {
  return (
    <>
      <p className={className} data-testid="pro-keyless-offer">
        {proKeylessOfferSentence()}{" "}
        <Link href={PRO_KEYLESS_DOCS_HREF} className="doc-link">
          API reference
        </Link>
        .
      </p>
      <p className={className} data-testid="pro-usdc-offer">
        {proUsdcOfferSentence()}{" "}
        <Link href={PRO_USDC_DOCS_HREF} className="doc-link">
          API reference
        </Link>
        .
      </p>
      <p className={className} data-testid="pro-usdc-client-cap">
        {proUsdcClientCapNote()}
      </p>
    </>
  );
}
