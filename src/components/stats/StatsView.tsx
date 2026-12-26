import Link from "next/link";
import { TableScroll } from "@/components/site/TableScroll";
import {
  STATS_BOT_RULE,
  STATS_NOTES,
  STATS_SOURCES,
  type PublicStatsBody,
  type WindowCounts,
} from "@/lib/stats/public-stats";

/** /stats の本文（2026-11-30 A-L6）。DB を読まない表示だけの部品（tests/public-stats.test.ts が描いて確かめる）。 */
const n = (v: number | null | undefined) => (typeof v === "number" ? v.toLocaleString("en-US") : "not read");
const H2 = "font-[family-name:var(--font-display)] text-[1.0625rem] font-semibold text-brand-deep";

type Row = { label: string; source: string; values: (w: WindowCounts) => string };

const ROWS: Row[] = [
  { label: "Page views", source: STATS_SOURCES.page_views, values: (w) => n(w.page_views) },
  { label: "Keyless check calls (GET /api/v1/check)", source: STATS_SOURCES.keyless_calls, values: (w) => n(w.keyless_calls?.check_calls) },
  { label: "Keyless decision calls", source: STATS_SOURCES.keyless_calls, values: (w) => n(w.keyless_calls?.decision_calls) },
  { label: "Other keyless calls", source: STATS_SOURCES.keyless_calls, values: (w) => n(w.keyless_calls?.other_calls) },
  { label: "MCP connections (no tool called)", source: STATS_SOURCES.mcp, values: (w) => n(w.mcp?.connections) },
  { label: "MCP tool calls", source: STATS_SOURCES.mcp, values: (w) => n(w.mcp?.tool_calls) },
  { label: "Bot calls, any route", source: STATS_SOURCES.bots, values: (w) => n(w.bots?.calls) },
  { label: "Bot MCP connections", source: STATS_SOURCES.bots, values: (w) => n(w.bots?.mcp_connections) },
  {
    label: "Keyed decision calls",
    source: STATS_SOURCES.keyed,
    values: (w) => (w.keyed?.calls_withheld ? "withheld" : n(w.keyed?.calls)),
  },
  { label: "Keys used", source: STATS_SOURCES.keyed, values: (w) => n(w.keyed?.keys_used) },
  { label: "Keys used on 2 or more days", source: STATS_SOURCES.keyed, values: (w) => n(w.keyed?.keys_used_on_2_or_more_days) },
];

function Breakdown({ title, by }: { title: string; by: Record<string, number> | undefined }) {
  const entries = Object.entries(by ?? {});
  return (
    <div className="space-y-1">
      <h3 className="font-semibold text-brand-deep">{title}</h3>
      {entries.length === 0 ? (
        <p>0</p>
      ) : (
        <ul className="list-disc pl-5">
          {entries.map(([k, v]) => (
            <li key={k}>
              <code>{k}</code>: {n(v)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function StatsView({ body }: { body: PublicStatsBody | null }) {
  const w7 = body?.windows.find((w) => w.days === 7);
  const w30 = body?.windows.find((w) => w.days === 30);
  return (
    <>
        {body === null || !w7 || !w30 ? (
        <p>The usage tables could not be read just now. The JSON route answers 503 at the same time.</p>
      ) : (
        <>
          <section className="space-y-3" aria-labelledby="stats-windows">
            <h2 id="stats-windows" className={H2}>
              Calls and views
            </h2>
            <TableScroll label="Calls and views">
              <table className="fact-table">
                <thead>
                  <tr>
                    <th scope="col">Figure</th>
                    <th scope="col">
                      7 days ({w7.from} to {w7.to})
                    </th>
                    <th scope="col">
                      30 days ({w30.from} to {w30.to})
                    </th>
                    <th scope="col">Source</th>
                  </tr>
                </thead>
                <tbody>
                  {ROWS.map((r) => (
                    <tr key={r.label}>
                      <td>{r.label}</td>
                      <td>{r.values(w7)}</td>
                      <td>{r.values(w30)}</td>
                      <td>{r.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </section>

          <section className="space-y-3" aria-labelledby="stats-mcp">
            <h2 id="stats-mcp" className={H2}>
              MCP in the last 30 days
            </h2>
            <p>
              A connection is an MCP initialize. A tool call is a call to one of the tools. A client can connect without
              calling a tool, so the two are counted apart.
            </p>
            <div className="grid gap-4 sm:grid-cols-3">
              <Breakdown title="Tool calls by tool" by={w30.mcp?.tool_calls_by_tool} />
              <Breakdown title="Tool calls by client" by={w30.mcp?.tool_calls_by_client} />
              <Breakdown title="Connections by client" by={w30.mcp?.connections_by_client} />
            </div>
          </section>

          <section className="space-y-3" aria-labelledby="stats-keys">
            <h2 id="stats-keys" className={H2}>
              Keys, plans and packages
            </h2>
            <ul className="list-disc space-y-1 pl-5">
              <li>API keys issued: {n(body.keys?.issued)}. Not revoked: {n(body.keys?.active)}. Source: {STATS_SOURCES.keys}.</li>
              <li>
                Paid subscriptions: {n(body.paid?.subscriptions)}. Prepaid purchases in the last 30 days:{" "}
                {n(body.paid?.prepaid_purchases_30d)}. Source: {STATS_SOURCES.paid}.
              </li>
            </ul>
            <TableScroll label="npm package downloads">
              <table className="fact-table">
                <thead>
                  <tr>
                    <th scope="col">npm package</th>
                    <th scope="col">Last week</th>
                    <th scope="col">Last month</th>
                  </tr>
                </thead>
                <tbody>
                  {body.npm.packages.map((p) => (
                    <tr key={p.package}>
                      <td>
                        <code>{p.package}</code>
                      </td>
                      <td>{n(p.last_week)}</td>
                      <td>{n(p.last_month)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
            <p>
              npm read at {body.npm.read_at ?? "not read"} from {body.npm.source}. npm counts downloads from mirrors and CI
              too.
            </p>
          </section>

          <section className="space-y-2" aria-labelledby="stats-since">
            <h2 id="stats-since" className={H2}>
              Counting since
            </h2>
            <ul className="list-disc space-y-1 pl-5">
              <li>Keyless calls and MCP: {body.counting_since.client_usage ?? "not read"}</li>
              <li>Page views: {body.counting_since.page_views ?? "not read"}</li>
              <li>Keyed decision calls: {body.counting_since.keyed_usage ?? "not read"}</li>
            </ul>
            <p>Nothing before these days is filled in.</p>
          </section>
        </>
      )}

      <section className="space-y-2 border-t border-hair pt-6" aria-labelledby="stats-how">
        <h2 id="stats-how" className={H2}>
          How the figures are counted
        </h2>
        <ul className="list-disc space-y-2 pl-5">
          {STATS_NOTES.map((line) => (
            <li key={line}>{line}</li>
          ))}
          <li>{STATS_BOT_RULE}</li>
        </ul>
        <p>
          The{" "}
          <Link href="/legal/privacy" className="doc-link">
            privacy policy
          </Link>{" "}
          says what is stored for these counts.
        </p>
      </section>
    </>
  );
}
