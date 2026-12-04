import { TableScroll } from "@/components/site/TableScroll";
import type { DeliveredRates } from "@/lib/observatory/delivered-rates";
import { L1_DELIVERED_RATE_ROWS } from "@/lib/observatory/l1-delivered-rates-copy";
import { formatPct1 } from "@/lib/util/pct";

const fmt = (n: number) => n.toLocaleString("en-US");

export function L1DeliveredRatesTable({
  delivered,
  rates,
  caption = "L1 delivered share by denominator",
  className,
}: {
  delivered: number;
  rates: DeliveredRates;
  caption?: string;
  className?: string;
}) {
  return (
    <TableScroll label={caption} className={className}>
      <table className="fact-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Rate</th>
            <th scope="col" className="num">
              Delivered / denominator
            </th>
            <th scope="col" className="num">
              Share
            </th>
          </tr>
        </thead>
        <tbody>
          {L1_DELIVERED_RATE_ROWS.map((row) => {
            const denom = rates.denominators[row.denominatorField];
            return (
              <tr key={row.id}>
                <td className="text-brand">
                  <span className="block font-medium text-brand-deep">{row.heading}</span>
                  <span className="mt-1 block text-[0.8125rem] text-brand-lift">{row.definition}</span>
                </td>
                <td className="num">
                  {fmt(delivered)} / {fmt(denom)}
                </td>
                {/* Same pct1 rounding as rates[row.pctField] (the state API value). */}
                <td className="num">{formatPct1(delivered, denom)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableScroll>
  );
}