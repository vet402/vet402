import { TableScroll } from "@/components/site/TableScroll";
import {
  PRESIGN_LATENCY_FACTS,
  PRESIGN_LATENCY_PATH,
  type PresignLatencyFacts,
} from "@/lib/for-types/presign-latency";

// /for/wallets の「測った速さ」。数字はすべて public/data/presign-latency.json から（頁に固定で書かない）。
export default function PresignLatencySection({ facts = PRESIGN_LATENCY_FACTS }: { facts?: PresignLatencyFacts | null }) {
  if (!facts) return null;
  return (
    <section aria-labelledby="presign-latency" className="space-y-3 border-t border-hair pt-6">
      <h2
        id="presign-latency"
        className="font-[family-name:var(--font-display)] text-[1.0625rem] font-semibold text-brand-deep"
      >
        Measured speed of the check before sign
      </h2>
      <p className="max-w-[62ch] text-brand">
        vet402 measured <code>POST /api/v1/check/presign</code> with its own probe at {facts.measuredAt}. It sent the
        real 402 of {facts.requests} sellers that delivered in the last 30 days, one URL each, the first check of each
        seller. {facts.samples} answered 200 and are counted below. {facts.non200} did not answer 200. Before
        sending, {facts.skippedNot402} URLs did not return a 402 and {facts.skippedNoAnswer} did not answer. Those were
        not sent.
      </p>
      <TableScroll label="Measured presign latency, first check of distinct sellers">
        <table className="fact-table">
          <thead>
            <tr>
              <th scope="col">Part</th>
              <th scope="col">Calls</th>
              <th scope="col">p50</th>
              <th scope="col">p90</th>
              <th scope="col">p95</th>
              <th scope="col">p99</th>
              <th scope="col">Slowest</th>
            </tr>
          </thead>
          <tbody>
            {facts.rows.map((r) => (
              <tr key={r.label}>
                <td>{r.label}</td>
                <td>{r.n}</td>
                <td>{r.p50}</td>
                <td>{r.p90}</td>
                <td>{r.p95}</td>
                <td>{r.p99}</td>
                <td>{r.max}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      {facts.decideP95 !== null && facts.decideTargetMs !== null ? (
        <p className="max-w-[62ch] text-brand">
          In this run the decision step p95 was {facts.decideP95.toFixed(1)} ms,{" "}
          {facts.decideUnderTarget ? "under" : "above"} the {facts.decideTargetMs} ms target for that step. The target
          is for the decision step p95 only, not for the whole check. This is one measured run. The next run can be
          faster or slower.
        </p>
      ) : null}
      {facts.sameSeller ? (
        <p className="max-w-[62ch] text-brand">
          The same seller checked again {facts.sameSeller.n} times at {facts.sameSeller.measuredAt}: server time p50{" "}
          {facts.sameSeller.p50}, p95 {facts.sameSeller.p95}, p99 {facts.sameSeller.p99}.
        </p>
      ) : null}
      <p className="max-w-[62ch] text-brand">
        Every number and its definition is in{" "}
        <a href={PRESIGN_LATENCY_PATH} className="doc-link">
          {PRESIGN_LATENCY_PATH}
        </a>
        . Each response also carries its own server time in the <code>Server-Timing</code> header.
      </p>
    </section>
  );
}
