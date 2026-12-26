import Link from "next/link";
import TrackedLink from "@/components/site/TrackedLink";

/**
 * 「ためらわなくてよい理由」（2026-12-09 オーナー「躊躇う必要がない理由もサイト上でユーザーが把握できるようにしておいて」）。
 * 払う側が怖がる2つ（まともな相手まで止められる／vet402 が消えたら）に、今ある仕組みの事実だけで答える。
 * 言っていること: BLOCK の線は rules.ts の paid_undelivered_seller_side_since_delivery ≥ 2、件数と最後の日付は /api/v1/check の delivery、
 * 検算は /docs/receipts#proof、測り直しは /sellers/plan の seller_retest。中身を変える時はこの4つと合わせる。
 */
export const RELY_FACTS = [
  {
    title: "One failed delivery is not a BLOCK",
    body: "A paid call that returned nothing turns into BLOCK only when it happens twice since the seller's last delivery. Failures on vet402's side are not counted. An answer that lacks keys the seller declared is a BLOCK the first time.",
    href: "/how-verdicts-work",
    linkLabel: "How verdicts work",
  },
  {
    title: "You see what the answer rests on",
    body: "Every check answer names its reason, how many paid calls it rests on, and the date of the last one.",
    href: "/docs/api",
    linkLabel: "Check API",
  },
  {
    title: "Receipts outlive vet402",
    body: "Every purchase since Dec 1, 2026 has a signed receipt. You can check it against a public daily root without trusting vet402. The records are CC BY 4.0.",
    href: "/docs/receipts#proof",
    linkLabel: "Check a receipt yourself",
  },
  {
    title: "Sellers can ask for a re-test",
    body: "A seller who thinks a record is wrong can ask vet402 to buy again, free.",
    href: "/sellers/plan",
    linkLabel: "Ask for a re-test",
  },
] as const;

export function RelyFacts({
  headingId,
  headingClassName,
  listClassName = "mt-6 grid gap-6 sm:grid-cols-2",
  titleClassName = "font-semibold text-brand-deep",
  bodyClassName = "mt-1 text-brand",
  linkClassName = "doc-link mt-2 inline-block",
  heading = "Why you can rely on it",
}: {
  headingId: string;
  headingClassName?: string;
  listClassName?: string;
  titleClassName?: string;
  bodyClassName?: string;
  linkClassName?: string;
  heading?: string;
}) {
  return (
    <>
      <h2 id={headingId} className={headingClassName}>
        {heading}
      </h2>
      <ul className={listClassName}>
        {RELY_FACTS.map((f) => (
          <li key={f.title}>
            <p className={titleClassName}>{f.title}</p>
            <p className={bodyClassName}>{f.body}</p>
            {f.href === "/sellers/plan" ? (
              <TrackedLink href={f.href} event="seller_plan_click" props={{ target: "rely_facts" }} className={linkClassName}>
                {f.linkLabel}
              </TrackedLink>
            ) : (
              <Link href={f.href} className={linkClassName}>
                {f.linkLabel}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
