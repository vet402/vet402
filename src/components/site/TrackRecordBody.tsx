import Link from "next/link";
import { TableScroll } from "@/components/site/TableScroll";
import {
  missChain,
  TRACK_RECORD_OUTCOME_LABEL,
  TRACK_RECORD_TABLE_HEAD,
  TRACK_RECORD_VOTE_HEAD,
  trackRecordCite,
  trackRecordMissSections,
  trackRecordRows,
  trackRecordVoteRows,
  type TrackRecord,
} from "@/lib/observatory/track-record";
import { TRACK_RECORD_API_PATH, TRACK_RECORD_PATH, TRACK_RECORD_TITLE } from "@/lib/observatory/track-record-copy";

function CountTable({ caption, head, rows }: { caption: string; head: readonly string[]; rows: string[][] }) {
  return (
    <TableScroll label={caption}>
      <table className="fact-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={i === 0 ? undefined : "num"}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r[0]}>
              {r.map((c, i) => (
                <td key={head[i]} className={i === 0 ? undefined : "num"}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

/** /track-record の本文。数字と文は record（と .md が使う同じ行の関数）からだけ描く。 */
export function TrackRecordBody({ record }: { record: TrackRecord }) {
  return (
    <>
      <div className="page-meta">
        <div className="page-meta-col">
          <span>Page: track-record</span>
          <span>
            Read <time dateTime={record.retrievedAt}>{record.retrievedAt}</time>
          </span>
        </div>
        <div className="page-meta-col">
          <span>vet402</span>
          <span>Window: {record.windowDays} days</span>
        </div>
      </div>

      <h1 className="page-title mt-8">{TRACK_RECORD_TITLE}</h1>
      <p className="doc-p text-brand-deep font-medium">{record.answer}</p>
      <p className="doc-p">
        vet402 pays x402 sellers with its own money and keeps what came back. This page lines those purchases up and asks
        how well one result told the next.
      </p>

      <section className="space-y-3">
        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>The next purchase, by the result of the previous one</span>
        </h2>
        <CountTable
          caption="Next purchase by the result of the previous purchase"
          head={TRACK_RECORD_TABLE_HEAD}
          rows={trackRecordRows(record)}
        />
      </section>

      <section className="space-y-3">
        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>One vote per URL and per seller</span>
        </h2>
        <p className="doc-p">
          A few sellers that vet402 pays often could set the rate above. Here each URL, and then each seller host, counts
          once with its own rate.
        </p>
        <CountTable caption="Rates with one vote per URL and per seller host" head={TRACK_RECORD_VOTE_HEAD} rows={trackRecordVoteRows(record)} />
      </section>

      <section className="space-y-3">
        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>Where the previous result was a wrong guide</span>
        </h2>
        {trackRecordMissSections(record).map((s) => (
          <div key={s.title} className="space-y-2">
            <h3 className="font-semibold text-brand-deep">
              {s.title} ({s.rows.length.toLocaleString("en-US")})
            </h3>
            {s.rows.length === 0 ? (
              <p className="doc-p">None in this window.</p>
            ) : (
              <TableScroll label={s.title}>
                <table className="fact-table">
                  <caption className="sr-only">{s.title}</caption>
                  <thead>
                    <tr>
                      <th scope="col">URL</th>
                      <th scope="col">Next purchase</th>
                      <th scope="col">Previous purchase</th>
                      <th scope="col">Chain</th>
                      <th scope="col">Record</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.rows.map((m) => (
                      <tr key={`${m.recordUrl} ${m.nextAt}`}>
                        <td>
                          <span className="block w-[14rem] break-all">{m.url}</span>
                        </td>
                        <td>
                          <time dateTime={m.nextAt}>{m.nextAt}</time> {TRACK_RECORD_OUTCOME_LABEL[m.nextOutcome]}
                        </td>
                        <td>
                          <time dateTime={m.previousAt}>{m.previousAt}</time> {TRACK_RECORD_OUTCOME_LABEL[m.previousOutcome]}
                        </td>
                        <td>{missChain(m)}</td>
                        <td>
                          <a
                            href={m.recordUrl}
                            aria-label={`Purchase record for ${m.url}`}
                            className="doc-link inline-flex min-h-11 min-w-11 items-center"
                          >
                            Record
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            )}
          </div>
        ))}
      </section>

      <section className="space-y-3">
        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>How vet402 counts</span>
        </h2>
        <ul className="list-disc space-y-2 pl-5">
          {record.limits.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </section>

      <p className="doc-p mt-8">
        JSON:{" "}
        <a href={TRACK_RECORD_API_PATH} className="doc-link">
          {TRACK_RECORD_API_PATH}
        </a>
        . Markdown:{" "}
        <a href={`${TRACK_RECORD_PATH}.md`} className="doc-link">
          {TRACK_RECORD_PATH}.md
        </a>
        . What delivered means:{" "}
        <Link href="/observatory/methodology" className="doc-link">
          methodology
        </Link>
        . {trackRecordCite(record)}
      </p>
    </>
  );
}
