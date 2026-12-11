import { VerdictBadge } from "@/components/site/VerdictBadge";
import type { HomeVerdictSamples as Samples } from "@/lib/observatory/home-verdict-samples";
import { purchaseEvidenceLine } from "@/lib/verdict/purchase-evidence";
import type homeStyles from "@/app/home.module.css";

type HomeModule = typeof homeStyles;

/** The heading names only the verdicts that have a row, so it never promises a row that is not shown. */
function verdictHeading(verdicts: string[]): string {
  const order = ["ALLOW", "WARN", "BLOCK"].filter((v) => verdicts.includes(v));
  if (order.length <= 1) return order[0] ?? "Verdicts";
  return `${order.slice(0, -1).join(", ")}${order.length > 2 ? "," : ""} and ${order[order.length - 1]}`;
}

export function HomeVerdictSamples({ samples, s }: { samples: Samples; s: HomeModule }) {
  if (samples.rows.length === 0) return null;
  return (
    <section aria-labelledby="lp-verdict-samples" className={s.section}>
      <h2 id="lp-verdict-samples" className={s.h2}>
        {verdictHeading(samples.rows.map((r) => r.recommendation))}
      </h2>
      <p className={s.body}>
        One real ledger row for each recommendation on record now.
        {samples.rows.some((r) => r.recommendation === "BLOCK")
          ? " The BLOCK row shows a URL hash in place of the seller hostname."
          : null}{" "}
        Counted leaves out paid tests that say nothing about the seller, for example a 4xx that can come from the
        shape of vet402&apos;s own request.
      </p>
      <div className={s.verdictSampleScroll}>
        <table className={s.verdictSampleTable}>
          <caption className="sr-only">Examples of verdicts from purchase records</caption>
          <thead>
            <tr>
              <th scope="col">Verdict</th>
              <th scope="col">Subject</th>
              <th scope="col">Paid tests</th>
              <th scope="col">Top reason</th>
            </tr>
          </thead>
          <tbody>
            {samples.rows.map((row) => (
              <tr key={row.recommendation}>
                <th scope="row">
                  <VerdictBadge verdict={row.recommendation} />
                  <p className={s.mono} data-testid="home-verdict-purchase-evidence">
                    {purchaseEvidenceLine({
                      purchaseCount: row.attempts,
                      daysSinceLastPurchase: row.daysSinceLastPurchase,
                      windowDays: row.windowDays,
                    })}
                  </p>
                </th>
                <td className={s.mono}>
                  {/* API link: a plain anchor, so next/link never prefetches an /api/ path. */}
                  <a href={row.href} className={s.inlineLink}>
                    {row.subjectLabel}
                  </a>
                </td>
                <td className={s.mono}>
                  {row.attempts} paid, {row.counted} counted, {row.delivered} delivered
                </td>
                <td className={s.mono}>{row.topReason ?? "none"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={s.readAt}>
        From the same window as the public delivery feed. Read at{" "}
        <time dateTime={samples.readAt}>{samples.readAt.replace(/\.\d{3}Z$/, "Z")}</time>.
      </p>
    </section>
  );
}