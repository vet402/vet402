import type { CatalogUsability } from "@/lib/observatory/catalog-usability";
import { MetricGlossaryLink } from "@/components/observatory/MetricGlossaryLink";

const fmt = (n: number) => n.toLocaleString("en-US");

/**
 * 掲載総数の内訳を 1 段落で出す。数は state 読み取りの catalogUsability からだけ。
 */
export function CatalogUsabilityLine({
  u,
  readDate,
  className = "doc-p text-brand-lift",
}: {
  u: CatalogUsability;
  /** YYYY-MM-DD UTC */
  readDate: string;
  className?: string;
}) {
  return (
    <p className={className}>
      As of {readDate} UTC, the public catalog has {fmt(u.totalOnRecord)}{" "}
      <MetricGlossaryLink id="totalEndpoints" className="underline" /> on record
      {u.onTemporaryHost != null ? (
        <>
          , including {fmt(u.onTemporaryHost)}{" "}
          <MetricGlossaryLink id="catalog-onTemporaryHost" className="underline" />
        </>
      ) : (
        <> (onTemporaryHost unread in this cached generation)</>
      )}
      , {fmt(u.l0PassActive)}{" "}
      <MetricGlossaryLink id="publishedPassActive" className="underline" /> (latest L0 probe passed on an active listing), and{" "}
      {fmt(u.endpointsDelivered)}{" "}
      <MetricGlossaryLink id="l1-endpointsDelivered" className="underline" /> where vet402 bought and received a delivered purchase.
    </p>
  );
}