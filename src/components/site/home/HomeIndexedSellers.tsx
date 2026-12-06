import Link from "next/link";
import { getIndexableSellerHostsCached } from "@/lib/sellers/seller-index";
import { MetricGlossaryLink } from "@/components/observatory/MetricGlossaryLink";

/** Count and one link to /sellers for index-gated hosts (2026-12-01 LP cleanup). */
export async function HomeIndexedSellers({
  headingClassName,
  bodyClassName,
  actionWrapClassName,
  btnClassName,
}: {
  headingClassName: string;
  bodyClassName: string;
  actionWrapClassName: string;
  btnClassName: string;
}) {
  const hosts = await getIndexableSellerHostsCached().catch(() => [] as string[]);
  if (hosts.length === 0) return null;
  const count = hosts.length.toLocaleString("en-US");
  return (
    <>
      <h3 id="home-indexed-sellers" className={headingClassName}>
        Seller records for Base listings
      </h3>
      <p className={bodyClassName}>
        <MetricGlossaryLink id="indexable-seller-records" className="underline" /> ({count}): vet402 publishes one
        page per host with a Base listing that passes the public index gate. Open the seller directory to search and
        filter by host. vet402 also pays sellers on Solana, Arbitrum, Celo, and other chains. A check result names the
        chain of its transaction.
      </p>
      <div className={actionWrapClassName}>
        <Link href="/sellers" className={btnClassName}>
          Browse seller records
        </Link>
      </div>
    </>
  );
}