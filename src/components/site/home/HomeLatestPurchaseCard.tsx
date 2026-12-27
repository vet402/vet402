import Link from "next/link";
import { isPublicExplorerTxUrl } from "@/lib/observatory/chains";
import { cardDeliveredLabel, fmt, sellerRecordParts, utc, type HomeExample } from "@/lib/observatory/home-example";
import { purchaseEvidenceLine } from "@/lib/verdict/purchase-evidence";
import type homeStyles from "@/app/home.module.css";

type HomeModule = typeof homeStyles;

export function HomeLatestPurchaseCard({
  example,
  readAt,
  s,
}: {
  example: HomeExample;
  readAt: string;
  s: HomeModule;
}) {
  const receipt = example.receipt;
  const decision = example.decision;
  const sellerLine = decision
    ? sellerRecordParts(decision.l1.delivered, decision.l1.attempts, decision.l1.windowDays)
    : null;
  return (
    <div className={s.tryResultCard}>
      <p className={s.tryCardKicker}>
        Latest delivered purchase,{" "}
        <time dateTime={readAt}>{utc(readAt, false)} UTC</time>
      </p>
      <div className={s.tryFlowFig} aria-hidden="true">
        <span>Your agent</span>
        <span className={s.tryFlowArrow} />
        <span>vet402</span>
        <span className={s.tryFlowArrow} />
        <span className={s.mono}>{receipt.host}</span>
      </div>
      <p className={s.tryMoneyNote}>Money goes from your wallet to the seller. vet402 does not hold it.</p>
      {decision ? (
        <div className={s.tryVerdictRow}>
          <span className={s.mono}>
            {purchaseEvidenceLine({
              purchaseCount: decision.l1.attempts,
              daysSinceLastPurchase: null,
              windowDays: decision.l1.windowDays,
            })}
          </span>
        </div>
      ) : null}
      <p className={s.tryConclusion}>{cardDeliveredLabel(receipt)}</p>
      <p className={s.body}>
        <span className={s.mono}>{receipt.host}</span> · {receipt.amount} {receipt.asset} · {receipt.chain}
        {isPublicExplorerTxUrl(receipt.txUrl) ? (
          <>
            {" "}
            ·{" "}
            <a href={receipt.txUrl} className={s.inlineLink} rel="noopener" target="_blank">
              {receipt.txShort}
            </a>
          </>
        ) : (
          <> · {receipt.txShort}</>
        )}
      </p>
      {sellerLine ? (
        <p className={s.readAt}>
          {sellerLine.lead}
          <span className={s.nowrap}>{sellerLine.days}</span>
          {sellerLine.tail}
        </p>
      ) : null}
    </div>
  );
}

export function HomeHeroStats({
  settled,
  delivered,
  endpoints,
  chains,
  readAt,
  s,
}: {
  settled: number;
  delivered: number;
  endpoints: number | null;
  chains: number;
  readAt: string;
  s: HomeModule;
}) {
  return (
  <div className={s.heroMetrics}>
    <div>
      <p className={s.heroMetricN}>{fmt(settled)}</p>
      <p className={s.heroMetricL}>purchases paid</p>
    </div>
    <div>
      <p className={s.heroMetricN}>{fmt(delivered)}</p>
      <p className={s.heroMetricL}>came back with content</p>
    </div>
    <div>
      <p className={s.heroMetricN}>{endpoints != null ? fmt(endpoints) : "—"}</p>
      <p className={s.heroMetricL}>APIs delivered</p>
    </div>
    <div>
      <p className={s.heroMetricN}>{fmt(chains)}</p>
      <p className={s.heroMetricL}>chains</p>
    </div>
    <p className={s.heroProvenance}>
      vet402&apos;s own purchases since Aug 14, 2026. Read{" "}
      <time dateTime={readAt}>
        {readAt.replace(/\.\d{3}Z$/, "Z")}
      </time>{" "}
      UTC.{" "}
      <Link href="/observatory/state" className={s.inlineLink}>
        Public state
      </Link>
    </p>
  </div>
  );
}