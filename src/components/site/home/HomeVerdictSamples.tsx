import { VerdictBadge } from "@/components/site/VerdictBadge";
import type { HomeVerdictSamples as Samples } from "@/lib/observatory/home-verdict-samples";
import type homeStyles from "@/app/home.module.css";

type HomeModule = typeof homeStyles;

export function HomeVerdictSamples({ samples, s }: { samples: Samples; s: HomeModule }) {
  if (samples.rows.length === 0) return null;
  return (
    <section aria-labelledby="lp-verdict-samples" className={s.section}>
      <h2 id="lp-verdict-samples" className={s.h2}>
        ALLOW, WARN, and BLOCK
      </h2>
      <p className={s.body}>
        One real ledger row for each recommendation. The BLOCK row shows a URL hash in place of the seller hostname.
        Counted leaves out paid tests that say nothing about the seller, for example a 4xx that can come from the
        shape of vet402&apos;s own request.
      </p>
      <div className={s.verdictSampleScroll}>
        <table className={s.verdictSampleTable}>
          <caption className="sr-only">Examples of ALLOW, WARN, and BLOCK from purchase records</caption>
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