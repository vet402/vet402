import type { ReactNode } from "react";
import { PAY_TO_FLAG_STEP } from "@/lib/decision/verdict-next-step";
import { VerdictShapeMark } from "@/components/site/VerdictShapeMark";
import { deliveredCallsLabel, evidenceLine, lastDeliveredLabel, type VerdictCardData } from "@/lib/verdict/card-data";
import { purchaseEvidenceLine } from "@/lib/verdict/purchase-evidence";
import type { BeforePaySnippet } from "@/lib/find/snippets";
import { MonochromeLayerMark } from "./MonochromeLayerMark";
import { VerdictCardCopyPanel } from "./VerdictCardCopyPanel";

/** Host, path and query of the listing the verdict is for. */
function listingName(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

const MEASUREMENT_NOTE = "This is a measurement. It is not a guarantee.";

/**
 * U6 (2026-11-29, owner D5 approved): one verdict card for the home check result and the top of
 * /sellers/<host>. The first screen at width 390 holds the verdict, the delivered count, the
 * transaction link and the copy field, in that order. Verdicts differ by shape and word, never by
 * colour alone. Long reason text and badge snippets sit below, folded.
 */
export function VerdictCardView({
  data,
  host,
  recordHref,
  nextStep,
  onCopy,
  onTab,
  afterRows,
  showListing = false,
}: {
  data: VerdictCardData;
  /** Host-level badge snippets when set (seller page). */
  host?: string;
  /** Link to the full seller record (home result). */
  recordHref?: string | null;
  /** One line under the verdict: what to do next. */
  nextStep?: string | null;
  onCopy?: (tab: BeforePaySnippet["id"]) => void;
  onTab?: (tab: BeforePaySnippet["id"]) => void;
  /** Extra content under the facts (home: the record link note). */
  afterRows?: ReactNode;
  /** Name the listing beside the verdict instead of the host (seller page, where the host has several listings). */
  showListing?: boolean;
}) {
  const rec = data.recommendation;
  // 受取先の印は判定の語を変えないので、「払ってよい」の一手より先に出す（ホームと /check と記録の頁が同じここを通る）。
  const step = data.payToFlagged ? PAY_TO_FLAG_STEP : nextStep;
  const deliveredLine = deliveredCallsLabel(data);

  return (
    <section className="w-full border border-hair bg-ground p-3 sm:p-4" aria-label="Verdict card" data-testid="verdict-card">
      <dl className="space-y-1.5 text-[0.8125rem] text-brand">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <dt className="text-brand-lift">Verdict</dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-x-2 text-lg font-semibold text-brand-deep">
            {rec ? (
              <span className="flex items-center gap-2">
                <VerdictShapeMark verdict={rec} className="text-brand-deep" />
                <span>{rec}</span>
              </span>
            ) : (
              <span className="text-[0.8125rem] font-normal text-brand-lift">No recommendation on record</span>
            )}
            {/* 2026-12-25: a host with several listings has one verdict per listing, so the listing is named, not the host. */}
            {host ? (
              <span className="min-w-0 font-mono text-[0.8125rem] font-normal text-brand-lift break-all">
                {showListing ? listingName(data.checkedUrl) : host}
              </span>
            ) : null}
          </dd>
          <dd className="basis-full font-mono text-[0.8125rem] text-brand-lift" data-testid="verdict-purchase-evidence">
            {purchaseEvidenceLine({
              purchaseCount: data.paidAttempts,
              daysSinceLastPurchase: data.daysSinceLastPurchase,
              daysSinceLastDelivery: data.daysSinceLastDelivery,
              windowDays: data.windowDays,
            })}
          </dd>
          {rec ? (
            <dd className="basis-full font-mono text-[0.8125rem] text-brand-lift" data-testid="verdict-evidence">
              {evidenceLine(data)}
            </dd>
          ) : null}
          {step ? (
            <dd className="basis-full text-[0.8125rem] text-brand" data-testid="verdict-next-step">
              {step}
            </dd>
          ) : null}
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0">
          <dt className="text-brand-lift">Delivered</dt>
          <dd className="min-w-0 text-right font-mono text-[0.8125rem] text-brand-deep">{deliveredLine}</dd>
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0">
          <dt className="text-brand-lift">Last delivered paid test</dt>
          <dd className="min-w-0 text-right font-mono text-[0.8125rem] text-brand-deep">{lastDeliveredLabel(data)}</dd>
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0">
          <dt className="text-brand-lift">Transaction</dt>
          <dd className="min-w-0 text-right font-mono text-[0.8125rem] text-brand-deep">
            {data.txHref && data.txLabel ? (
              <a
                href={data.txHref}
                className="underline decoration-1 hover:decoration-2"
                rel="noopener noreferrer"
                target="_blank"
              >
                {data.txLabel}
              </a>
            ) : data.hasDeliveredTx && data.txLabel ? (
              data.txLabel
            ) : data.lastDeliveredAt && recordHref ? (
              <a href={recordHref} className="underline decoration-1 hover:decoration-2">
                In the full record
              </a>
            ) : data.lastDeliveredAt ? (
              <span className="font-sans">In the purchase record below</span>
            ) : data.awaitingConfirmation > 0 ? (
              "Awaiting confirmation"
            ) : (
              "None"
            )}
            {data.txChain && data.txLabel ? (
              <span className="font-sans text-brand-lift" data-testid="verdict-tx-chain">
                {" "}
                on {data.txChain}
              </span>
            ) : null}
          </dd>
        </div>
        {!data.terms && data.lastDeliveredElsewhere ? (
          <p className="text-[0.75rem] text-brand-lift" data-testid="verdict-other-network">
            {`vet402 shows no purchase terms${data.askedNetwork ? ` for ${data.askedNetwork}` : ""} here. Its newest delivery was on ${data.lastDeliveredElsewhere}.`}
          </p>
        ) : null}
        {data.terms ? (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0" data-testid="verdict-terms">
              <dt className="text-brand-lift">Recipient</dt>
              <dd className="min-w-0 text-right font-mono text-[0.8125rem] text-brand-deep" title={data.terms.payTo}>
                {data.terms.payToShort}
              </dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0">
              <dt className="text-brand-lift">Network</dt>
              <dd className="min-w-0 text-right text-[0.8125rem] text-brand-deep">{data.terms.network}</dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0">
              <dt className="text-brand-lift">Amount</dt>
              <dd className="min-w-0 text-right font-mono text-[0.8125rem] text-brand-deep">{data.terms.amount}</dd>
              <dd className="basis-full text-[0.7rem] text-brand-lift">
                Recipient, network, and amount of the last delivered purchase{data.lastDeliveredElsewhere ? ` on ${data.terms.network}` : ""}.
              </dd>
            </div>
          </>
        ) : null}
      </dl>

      <div className="mt-3">
        <VerdictCardCopyPanel checkedUrl={data.checkedUrl} onCopy={onCopy} onTab={onTab} />
      </div>

      <div className="mt-3 flex justify-center gap-5 border-y border-hair py-2" aria-label="Layers">
        <MonochromeLayerMark verdict={data.layers.l0} label="L0" />
        <MonochromeLayerMark verdict={data.layers.l1} label="L1" />
        <MonochromeLayerMark verdict={data.layers.l2} label="L2" />
      </div>
      <p className="mt-1 text-center text-[0.7rem] text-brand-lift">
        L0 reads the 402 offer without paying. L1 pays and checks delivery. L2 checks the paid response against the listing.
      </p>

      {recordHref ? (
        <p className="mt-3 text-[0.8125rem]">
          <a href={recordHref} className="underline decoration-1 hover:decoration-2" data-testid="verdict-card-record">
            Full record
          </a>
        </p>
      ) : null}
      {afterRows}

      {data.reasonCodes.length > 0 ? (
        <details className="mt-3" open={rec !== null && rec !== "ALLOW"}>
          <summary className="cursor-pointer text-[0.8125rem] text-brand-lift">
            Reasons ({data.reasonCodes.length})
          </summary>
          <ul className="mt-2 space-y-2 text-[0.8125rem] leading-relaxed text-brand">
            {data.reasonCodes.map((r) => (
              <li key={r.code} className={r.decisive ? "text-brand-deep" : "text-brand-lift"}>
                {r.text} <code className="font-mono text-[0.7rem]">{r.code}</code>
                {r.decisive ? <span className="ml-1 text-[0.65rem] uppercase text-brand-lift">decisive</span> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {host ? (
        <p className="mt-3 text-[0.8125rem]">
          <a href={`/sellers/${encodeURIComponent(host)}#badge`} className="underline decoration-1 hover:decoration-2">
            Badge for your docs
          </a>
        </p>
      ) : null}

      <p className="mt-3 text-[0.7rem] text-brand-lift">
        {MEASUREMENT_NOTE} Source:{" "}
        <a href={data.checkApiUrl} className="font-mono underline decoration-1">
          GET /api/v1/check
        </a>
        {data.rulesVersion ? (
          <>
            {" "}
            · rules <span className="font-mono">{data.rulesVersion}</span>
          </>
        ) : null}
        {" "}·{" "}
        <a href="/observatory/methodology" className="underline decoration-1">
          Methodology
        </a>
      </p>
    </section>
  );
}
