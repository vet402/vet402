import Link from "next/link";
import { PRO_USDC_DOCS_HREF, proUsdcOfferSentence } from "@/lib/billing/pro-usdc-copy";

/** One line under the Pro price: pay in USDC, with a link to that endpoint in the API reference. */
export function ProUsdcOffer({ className = "doc-p mt-4" }: { className?: string } = {}) {
  return (
    <p className={className} data-testid="pro-usdc-offer">
      {proUsdcOfferSentence()}{" "}
      <Link href={PRO_USDC_DOCS_HREF} className="doc-link">
        API reference
      </Link>
      .
    </p>
  );
}
