// ============================================================
// 「届いた率」が頁ごとに違う理由の 1 文。4 つの頁（11月の報告・11月の記事・/track-record・/x402/statistics）が同じ文を出す。
// 入口: DELIVERY_SHARE_NOTE、DELIVERY_SHARE_PAGES、deliveryShareNoteMarkdown。数は書かない（各頁の数は変えない）。
//
// 分母の出どころ:
//   報告 = l1Rates.denominators.finalOutcome（delivered-rates.ts。held と読み直し待ちを引く）
//   記事 = settled から held_reason settled_4xx を引いた数（blog.ts の本文の数え方）
//   記録 = 窓の中で送った支払い（track-record.ts の kind = 'sent'。着金を確かめられない物も入る）
//   統計 = 率は出していない。delivered / settled を割ると 4xx と「見ていない結果」が分母に残る（statistics-sections.ts）
// ============================================================
import { SITE_URL } from "@/lib/site-url";

export const DELIVERY_SHARE_NOTE =
  "vet402's delivery shares differ from page to page because each one divides by a different total: the November report by paid calls with a final outcome, the November article by settled payments without the 4xx answers, the track record by payments sent in its window, and delivered divided by settled on the statistics page by settled payments with the 4xx answers and the results vet402 did not see.";

export const DELIVERY_SHARE_PAGES = [
  { href: "/x402/report/2026-11", label: "November report" },
  { href: "/blog/do-x402-sellers-deliver-after-payment-2026-11", label: "November article" },
  { href: "/track-record", label: "Track record" },
  { href: "/x402/statistics", label: "Statistics" },
] as const;

export function deliveryShareNoteMarkdown(self: string): string {
  const links = DELIVERY_SHARE_PAGES.filter((p) => p.href !== self).map((p) => `[${p.label}](${SITE_URL}${p.href})`);
  return `${DELIVERY_SHARE_NOTE} ${links.join(", ")}`;
}
