import Link from "next/link";
import {
  AGGREGATOR_CONTRACT_CONTACT_EMAIL,
  AGGREGATOR_CONTRACT_ITEMS,
  AGGREGATOR_CONTRACT_LEAD,
  AGGREGATOR_CONTRACT_MAILTO,
  AGGREGATOR_CONTRACT_PRICE_LABEL,
  AGGREGATOR_CONTRACT_TERMS,
  AGGREGATOR_CONTRACT_TITLE,
} from "@/lib/pricing/aggregator-contract";

/**
 * /pricing の「Aggregator data contract（Contact us）」の枠（2026-11-30・A-Y・紙のみ）。
 * 申込も課金も無い。問い合わせのメールだけ。項目は今ある物と準備中の物を分けて出す。
 */
export function AggregatorContract() {
  return (
    <section className="mt-10 space-y-3 border border-ink p-4 text-[0.84375rem] text-brand sm:p-6" aria-labelledby="pricing-aggregator">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="pricing-aggregator" className="sec-head" style={{ marginTop: 0 }}>
          {AGGREGATOR_CONTRACT_TITLE}
        </h2>
        <p className="font-semibold text-brand-deep">{AGGREGATOR_CONTRACT_PRICE_LABEL}</p>
      </div>
      <p className="doc-p">{AGGREGATOR_CONTRACT_LEAD}</p>
      <h3 className="font-semibold text-brand-deep">What the contract covers</h3>
      <ul className="space-y-3">
        {AGGREGATOR_CONTRACT_ITEMS.map((item) => (
          <li key={item.id} className="border-t border-hair pt-3">
            <p className="font-semibold text-brand-deep">{item.title}</p>
            <p className="doc-p">{item.detail}</p>
            <p className="doc-note">
              {item.status === "available" && item.href ? (
                <>
                  Available now:{" "}
                  {/* 2026-12-08 監査 r2 E: 360/390 幅で高さ 16〜38px だった。当たり判定を 44px に。 */}
                  <a href={item.href} className="doc-link inline-flex min-h-11 items-center">
                    <code>{item.hrefLabel}</code>
                  </a>
                </>
              ) : (
                "Being built"
              )}
            </p>
          </li>
        ))}
      </ul>
      <ul className="list-disc space-y-1 pl-5">
        {AGGREGATOR_CONTRACT_TERMS.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="doc-p">
        To talk about a contract, write to{" "}
        <a href={AGGREGATOR_CONTRACT_MAILTO} className="doc-link">
          {AGGREGATOR_CONTRACT_CONTACT_EMAIL}
        </a>
        . The rules for what vet402 measures are in the{" "}
        <Link href="/integrity" className="doc-link">
          Integrity Terms
        </Link>
        .
      </p>
    </section>
  );
}
