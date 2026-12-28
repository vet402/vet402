import type { RelatedListing } from "@/lib/resolve/related-listings";

/** /check の頁: 近い出品の記録。聞かれた URL の判定の下に、別の物と明記して置く。 */
export function RelatedListings({ rows }: { rows: readonly RelatedListing[] }) {
  if (rows.length === 0) return null;
  return (
    <section className="mt-6 w-full max-w-[34rem]" data-testid="check-page-related">
      <h2 className="sub-head">Records of different listings</h2>
      <ul className="m-0 list-none p-0">
        {rows.map((r) => (
          <li key={r.record_url} className="mt-3 border-t border-hair pt-3">
            <p className="doc-p m-0">{r.about}</p>
            <p className="m-0 mt-1 text-[0.8125rem] break-words [overflow-wrap:anywhere]">
              {r.method} {r.url}
            </p>
            <a href={r.record_url} className="inline-flex min-h-11 items-center underline">
              Open that record
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
