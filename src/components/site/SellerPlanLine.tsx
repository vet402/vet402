import Link from "next/link";
import { parseSellerHostParam } from "@/lib/sellers/host";

/** One line from a seller record to the reservation page, with the host filled in. */
export function SellerPlanLine({ host }: { host: string }) {
  const safe = parseSellerHostParam(host);
  if (!safe) return null;
  return (
    <p className="doc-p text-[0.84375rem]">
      <Link href={`/sellers/plan?host=${encodeURIComponent(safe)}`} className="doc-link">
        Is this your listing? Ask for a free re-measure, or see the seller plan
      </Link>
    </p>
  );
}
