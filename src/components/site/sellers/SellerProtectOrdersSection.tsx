import { PROTECT_ORDERS_SECTION_TITLE, protectOrdersSummaryLine } from "@/lib/protect-orders/copy";
import { loadProtectOrdersForHost } from "@/lib/protect-orders/load";

export default async function SellerProtectOrdersSection({ host }: { host: string }) {
  const orders = await loadProtectOrdersForHost(host);
  if (!orders) return null;
  return (
    <section className="mx-auto mt-8 max-w-[70ch] break-words">
      <h2 className="doc-h2">{PROTECT_ORDERS_SECTION_TITLE}</h2>
      <p className="doc-p">{protectOrdersSummaryLine(orders.released, orders.returned, orders.payers)}</p>
      <p className="doc-p">{orders.about}</p>
    </section>
  );
}
