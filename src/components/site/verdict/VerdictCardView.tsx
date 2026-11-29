import Link from "next/link";
import CodeBlock from "@/components/docs/CodeBlock";
import { VerdictShapeMark } from "@/components/site/VerdictShapeMark";
import { formatVerdictTimestamp, type VerdictCardData } from "@/lib/verdict/card-data";
import { hostBadgeHtml, hostBadgeMarkdown } from "@/lib/verdict/snippets";
import { SITE_URL } from "@/lib/site-url";
import { MonochromeLayerMark } from "./MonochromeLayerMark";
import { VerdictCardCopyPanel } from "./VerdictCardCopyPanel";

const MEASUREMENT_NOTE = "A measurement, not a guarantee.";

export function VerdictCardView({
  data,
  host,
  compact = false,
}: {
  data: VerdictCardData;
  /** Host-level badge snippets when set. */
  host?: string;
  /** Tighter layout for a 390px first screen. */
  compact?: boolean;
}) {
  const rec = data.recommendation;
  const deliveryLine =
    data.paidAttempts !== null && data.delivered !== null && data.windowDays !== null
      ? `${data.delivered}/${data.paidAttempts} delivered (${data.windowDays} days)`
      : null;

  const dlClass = compact ? "mt-2 space-y-1 text-[0.75rem] text-brand" : "mt-3 space-y-2 text-[0.8125rem] text-brand";
  const layerClass = compact
    ? "mt-2 flex justify-center gap-4 border-y border-hair py-2"
    : "mt-3 flex justify-center gap-5 border-y border-hair py-3";

  return (
    <section
      className={`mx-auto w-full max-w-[390px] border border-hair bg-ground ${compact ? "p-3" : "p-4"}`}
      aria-label="Verdict card preview"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          {rec ? (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-lg font-semibold text-brand-deep">
              <span className="flex items-center gap-2">
                <VerdictShapeMark verdict={rec} className="text-brand-deep" />
                <span>{rec}</span>
              </span>
              {host ? <span className="font-mono text-[0.8125rem] font-normal text-brand-lift">{host}</span> : null}
            </p>
          ) : (
            <p className="text-brand-lift">
              No recommendation on record.
              {host ? (
                <>
                  {" "}
                  <span className="font-mono text-[0.8125rem]">{host}</span>
                </>
              ) : null}
            </p>
          )}
          {!compact ? <p className="mt-1 text-[0.8125rem] text-brand-lift">{MEASUREMENT_NOTE}</p> : null}
        </div>
        {!compact && data.asOf ? (
          <p className="shrink-0 text-right text-[0.7rem] leading-snug text-brand-lift">
            Read
            <br />
            <time dateTime={data.asOf}>{formatVerdictTimestamp(data.asOf)}</time>
          </p>
        ) : null}
      </div>

      <dl className={dlClass}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0">
          <dt className="text-brand-lift">Last delivery</dt>
          <dd className="font-mono text-brand-deep">{formatVerdictTimestamp(data.lastDeliveredAt)}</dd>
        </div>
        {deliveryLine ? (
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0">
            <dt className="text-brand-lift">Paid tests</dt>
            <dd className="font-mono text-brand-deep">{deliveryLine}</dd>
          </div>
        ) : null}
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0">
          <dt className="text-brand-lift">Transaction</dt>
          <dd className="font-mono text-brand-deep">
            {data.txHref && data.txLabel ? (
              <a href={data.txHref} className="underline decoration-1 hover:decoration-2">
                {data.txLabel}
              </a>
            ) : (
              "None on record"
            )}
          </dd>
        </div>
      </dl>

      <div className={layerClass}>
        <MonochromeLayerMark verdict={data.layers.l0} label="L0" />
        <MonochromeLayerMark verdict={data.layers.l1} label="L1" />
        <MonochromeLayerMark verdict={data.layers.l2} label="L2" />
      </div>

      <div className={compact ? "mt-2" : "mt-3"}>
        <VerdictCardCopyPanel checkedUrl={data.checkedUrl} />
      </div>

      {host ? (
        <details className={compact ? "mt-2" : "mt-3"}>
          <summary className="cursor-pointer text-[0.75rem] text-brand-lift">Host badge snippets</summary>
          <div className="mt-2 space-y-2">
            <p className="text-[0.75rem] text-brand-lift">
              Badge URL:{" "}
              <span className="font-mono text-brand-deep">
                {SITE_URL}/api/badge/host/{host}.svg
              </span>
            </p>
            <CodeBlock label="Host badge (Markdown)" code={hostBadgeMarkdown(host)} />
            <CodeBlock label="Host badge (HTML)" code={hostBadgeHtml(host)} />
          </div>
        </details>
      ) : null}

      {data.reasonCodes.length > 0 ? (
        <details className={compact ? "mt-2" : "mt-3"}>
          <summary className="cursor-pointer text-[0.75rem] text-brand-lift">
            Reason codes ({data.reasonCodes.length})
          </summary>
          <ul className="mt-2 space-y-2 text-[0.75rem] leading-relaxed text-brand">
            {data.reasonCodes.map((r) => (
              <li key={r.code} className={r.decisive ? "text-brand-deep" : "text-brand-lift"}>
                <code className="font-mono text-[0.7rem]">{r.code}</code>
                {r.decisive ? <span className="ml-1 text-[0.65rem] uppercase text-brand-lift">decisive</span> : null}
                <p className="mt-0.5 max-w-[36ch]">{r.text}</p>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <p className="mt-2 text-[0.7rem] text-brand-lift">
        Source:{" "}
        <a href={data.checkApiUrl} className="font-mono underline decoration-1">
          GET /api/v1/check
        </a>
        {data.rulesVersion ? (
          <>
            {" "}
            · rules <span className="font-mono">{data.rulesVersion}</span>
          </>
        ) : null}
      </p>

      <p className="doc-caption mt-2">
        {compact ? (
          <span className="block text-[0.7rem] text-brand-lift">{MEASUREMENT_NOTE} </span>
        ) : null}
        vet402 read <span className="font-mono text-[0.7rem]">{data.checkedUrl}</span>. Compare with the{" "}
        <Link href="/methodology" className="underline">
          methodology
        </Link>
        .
      </p>
    </section>
  );
}