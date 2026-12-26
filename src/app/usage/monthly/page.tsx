import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import {
  loadMonthlyDecisionUsage,
  MonthlyUsageRejected,
  monthlyPublicationError,
  monthlyUsageErrorMessage,
  parseMonthlyUsageQuery,
  PUBLIC_USAGE_CHAINS,
  USAGE_MONTHLY_EMPTY_MESSAGE,
  USAGE_MONTHLY_UNAVAILABLE_MESSAGE,
  type MonthlyDecisionUsage,
} from "@/lib/api/decision-usage";

export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata({
  title: "Decision, payment hook and batch check call counts",
  description:
    "Counts of keyed decision API answers, payment hook calls and batch check answers, for one published chain and one closed UTC month. Payment hook calls count fresh presign answers whose recommendation is ALLOW, WARN or BLOCK and not_in_catalog is not true. Batch check answers count URLs in POST /api/v1/check/batch that got ALLOW, WARN or BLOCK. The figures are stored on the first read after 00:00 UTC on the 3rd day of the next month. Answers are summed by relation. Owner counts cover keyed decision, payment hook and batch use together. A labeled relation shows the number of owners. Fewer than 3 owners shows <3 and leaves the three counts out. An unclassified relation leaves the three counts out. This table lists keyed decision answers, keyed payment hook calls and keyed batch check answers. Key-less call counts by network are kept in client_usage_daily_network and are not listed on this page. The page leaves out the key, the email address, and the name.",
  path: "/usage/monthly",
  noindex: true,
});

function one(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function CountTable({
  label,
  headers,
  rows,
}: {
  label: string;
  headers:
    | [string, string, string, string, string]
    | [string, string, string, string]
    | [string, string, string]
    | [string, string];
  rows: string[][];
}) {
  return (
    <div className="table-scroll" role="region" tabIndex={0} aria-label={label}>
      <table>
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header} scope="col">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={headers.length}>None for this chain and month.</td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={row.join("\u0000")}>
                {row.map((cell, index) => (
                  <td key={`${index}-${cell}`}>{cell}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

function Figures({ data }: { data: MonthlyDecisionUsage }) {
  const empty = data.relations.length === 0;
  return (
    <>
      {empty ? <p>{USAGE_MONTHLY_EMPTY_MESSAGE}</p> : null}
      <h2>Calls by relation</h2>
      <p>
        A labeled relation with fewer than 3 owners shows &lt;3 and leaves the three counts off this page. An
        unclassified relation leaves the three counts off this page. Older frozen months show zero in a column that was
        not stored yet.
      </p>
      <CountTable
        label="Keyed decision, payment hook and batch check calls by relation"
        headers={["Relation", "Owners", "Decision API calls", "Payment hook calls", "Batch check answers"]}
        rows={data.relations.map((row) => [
          row.owner_relation ?? "unclassified",
          row.owners === "<3" ? "<3" : String(row.owners),
          row.calls === undefined ? "withheld" : String(row.calls),
          row.hook_calls === undefined ? "withheld" : String(row.hook_calls),
          row.batch_calls === undefined ? "withheld" : String(row.batch_calls),
        ])}
      />
      <p>
        <a href={`/api/v1/usage/monthly?chain=${encodeURIComponent(data.chain)}&month=${encodeURIComponent(data.month)}`}>
          JSON for this chain and month
        </a>
      </p>
    </>
  );
}

export default async function UsageMonthlyPage({
  searchParams,
}: {
  searchParams: Promise<{ chain?: string | string[]; month?: string | string[] }>;
}) {
  const sp = await searchParams;
  const chainRaw = one(sp.chain);
  const monthRaw = one(sp.month);
  const submitted = sp.chain !== undefined || sp.month !== undefined;
  const parsed = submitted ? parseMonthlyUsageQuery(chainRaw, monthRaw) : null;
  let data: MonthlyDecisionUsage | null = null;
  let failure: string | null = null;
  if (parsed?.ok) {
    const publication = monthlyPublicationError(parsed);
    if (publication) {
      failure = monthlyUsageErrorMessage(publication);
    } else {
      try {
        data = await loadMonthlyDecisionUsage(parsed);
      } catch (error) {
        failure =
          error instanceof MonthlyUsageRejected
            ? monthlyUsageErrorMessage(error.code)
            : USAGE_MONTHLY_UNAVAILABLE_MESSAGE;
      }
    }
  }

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <h1 className="page-title mt-8">Decision, payment hook and batch check call counts</h1>
        <p className="doc-p">
          This page sums decision API answers, payment hook answers and batch check answers made with a key, each in its
          own column, for one published chain and one closed UTC month. The figures are stored on the first read after
          00:00 UTC on the 3rd day of the next month, and later reads return that stored copy. Answers are grouped by
          relation. A labeled relation shows the number of owners and the three counts. An owner across the three uses
          counts once. Payment hook answers are counted since 2026-12-24. Batch check answers are counted since
          2026-12-29. Fewer than 3 owners shows &lt;3 and leaves the three counts off this page. An unclassified relation
          leaves the three counts off this page. This table lists keyed decision answers, keyed payment hook answers and
          keyed batch check answers. Key-less call
          counts by network are kept in client_usage_daily_network and are not listed on this page. Relation is
          a label an operator sets by hand. A new key of the same account takes the label its other keys already
          share, revoked keys included. This table leaves no relation out. Keys labeled self and related have their own
          rows, and an unlabeled key is counted as unclassified. The prezenti_grantee relation marks an owner matched by hand to a public
          record of a Prezenti grant, such as a post on the Celo Forum. Keys marked prezenti_grantee are counted in their
          own row. Published chains: {PUBLIC_USAGE_CHAINS.join(", ")}.
        </p>
        <form method="get" action="/usage/monthly" className="doc-p">
          <label>
            Chain <input name="chain" defaultValue={chainRaw} />
          </label>
          <label>
            Month <input name="month" defaultValue={monthRaw} placeholder="YYYY-MM" />
          </label>
          <button type="submit">Show counts</button>
        </form>
        {!submitted ? <p className="doc-p">Choose a chain and a UTC month.</p> : null}
        {parsed && !parsed.ok ? <p className="doc-p">{monthlyUsageErrorMessage(parsed.error)}</p> : null}
        {failure ? <p className="doc-p">{failure}</p> : null}
        {data ? <Figures data={data} /> : null}
      </article>
    </main>
  );
}
