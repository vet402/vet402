// 2026-12-05 H-WATCH-CTA: the place an integration's BLOCK or WARN line points to ("watch this seller").
// Alerts by URL or seller host do not exist yet (watchlist takes agents and wallets only). This page says so and
// records interest as waitlist rows with interest seller_watch and host=<seller host>, so demand is counted
// before anything is built. ?url= or ?host= fills the host. Failure line: 0 rows in 30 days.
import type { Metadata } from "next";
import Link from "next/link";
import ReservationForm from "@/components/site/ReservationForm";
import { pageMetadata } from "@/lib/seo";
import { reservationHostFromQuery } from "@/lib/waitlist/input";

const PATH = "/watch";
const DESCRIPTION =
  "Ask to be told when a seller's delivery record changes. Seller alerts do not exist yet. This page records interest and takes no payment.";

export const metadata: Metadata = pageMetadata({
  title: "Watch a seller",
  description: DESCRIPTION,
  path: PATH,
  noindex: true,
});

type Props = { searchParams: Promise<{ url?: string | string[]; host?: string | string[] }> };

/** The seller host from ?url= (an absolute http(s) URL) or ?host=. Anything else leaves the field empty. */
export function watchHostFromQuery(query: { url?: string | string[]; host?: string | string[] }): string {
  const raw = Array.isArray(query.url) ? query.url[0] : query.url;
  if (raw) {
    try {
      const u = new URL(raw);
      if (u.protocol === "https:" || u.protocol === "http:") {
        const host = reservationHostFromQuery(u.hostname);
        if (host) return host;
      }
    } catch {
      // not a URL: fall through to ?host=
    }
  }
  return reservationHostFromQuery(query.host);
}

export function WatchArticle({ initialHost = "" }: { initialHost?: string }) {
  return (
    <article className="sheet">
      <h1 className="page-title mt-8">Watch a seller</h1>
      <p className="doc-p mt-8">
        vet402 does not send seller alerts yet. If enough people ask, vet402 will tell you when the delivery record of
        a seller you watch changes, for example when a paid call stops returning content.
      </p>
      <p className="doc-p mt-6">
        Until then, the record of any seller URL is free to read with no key:{" "}
        <Link href="/docs/api" className="doc-link">
          GET /api/v1/check?url=
        </Link>
        .
      </p>
      <h2 className="sec-head mt-10">Ask for alerts on this seller</h2>
      <p className="doc-p">vet402 does not charge a card on this form.</p>
      <ReservationForm interest="seller_watch" initialHost={initialHost} />
    </article>
  );
}

export default async function WatchPage({ searchParams }: Props) {
  const query = await searchParams;
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <WatchArticle initialHost={watchHostFromQuery(query)} />
    </main>
  );
}
