// 「届いた率」の分母の説明 1 文と、ほかの 3 つの頁へのリンク。文は src/lib/observatory/delivery-share-note.ts。
import Link from "next/link";
import { DELIVERY_SHARE_NOTE, DELIVERY_SHARE_PAGES } from "@/lib/observatory/delivery-share-note";

export function DeliveryShareNote({ self }: { self: (typeof DELIVERY_SHARE_PAGES)[number]["href"] }) {
  return (
    <div className="mt-8">
      <p className="doc-p">{DELIVERY_SHARE_NOTE}</p>
      <p className="doc-p">
        {DELIVERY_SHARE_PAGES.filter((p) => p.href !== self).map((p, i) => (
          <span key={p.href}>
            {i > 0 ? " · " : null}
            <Link href={p.href} className="doc-link relative py-4">
              {p.label}
            </Link>
          </span>
        ))}
      </p>
    </div>
  );
}
