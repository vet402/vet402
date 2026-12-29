// 2026-12-05 H-WATCH-CTA: the place an integration's BLOCK or WARN line points to ("watch this seller").
// 2026-12-25: with PAID_CHANGE_NOTIFY=1 seller watches exist (POST /api/v1/watchlist, targetType seller), so the page
// shows how to add one. With the flag off it says alerts do not exist yet and records interest as waitlist rows with
// interest seller_watch and host=<seller host>. ?url= or ?host= fills the host.
import { keylessDailyNote } from "@/lib/api/keyless-limits";
import type { Metadata } from "next";
import Link from "next/link";
import MonoCode from "@/components/connect/MonoCode";
import ReservationForm from "@/components/site/ReservationForm";
import { FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT } from "@/lib/billing/seller-watch-limits";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";
import { pageMetadata } from "@/lib/seo";
import { reservationHostFromQuery } from "@/lib/waitlist/input";

const PATH = "/watch";
const DESCRIPTION_OFF =
  "Ask to be told when a seller's delivery record changes. Seller alerts do not exist yet. This page records interest and takes no payment.";
const DESCRIPTION_ON = "Get an email when a seller you watch changes its payTo or its delivery verdict.";

export function generateMetadata(): Metadata {
  return pageMetadata({
    title: "Watch a seller",
    description: paidChangeNotifyEnabled() ? DESCRIPTION_ON : DESCRIPTION_OFF,
    path: PATH,
    noindex: true,
  });
}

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

/** Only plain host characters reach the heading and the shell line. */
function plainHost(host: string): string {
  return /^[a-z0-9.-]+$/i.test(host) ? host : "";
}

/** The add call with the host filled in. A host outside plain host characters falls back to the example. */
export function watchAddCurl(host: string): string {
  const target = plainHost(host) || "api.example.org";
  return [
    `curl -sL -X POST -H "Authorization: Bearer $VET402_API_KEY" -H 'Content-Type: application/json' \\`,
    `  'https://vet402.com/api/v1/watchlist' -d '{"targetType":"seller","target":"${target}"}'`,
  ].join("\n");
}

function WatchHowTo({ host }: { host: string }) {
  return (
    <article className="sheet">
      <h1 className="page-title mt-8">Watch a seller</h1>
      <p className="doc-p mt-8">
        When a seller you watch changes its payTo or its delivery verdict in the vet402 record, vet402 sends you an
        email. A free API key watches up to {FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT} seller hosts.
      </p>
      <h2 className="sec-head mt-10">Add {plainHost(host) || "a seller"}</h2>
      <ol className="doc-p list-decimal space-y-3 pl-5">
        <li>
          <Link href="/signup" className="doc-link">
            Get a free API key
          </Link>
          . The alerts go to the email of that account.
        </li>
        <li>Put the key in VET402_API_KEY and run this once.</li>
      </ol>
      <MonoCode code={watchAddCurl(host)} label="curl: watch this seller" />
      <p className="doc-p mt-6">
        To see or remove what you watch, read the{" "}
        <Link href="/docs/api#get-api-v1-watchlist" className="doc-link">
          watchlist API
        </Link>
        .
      </p>
    </article>
  );
}

export function WatchArticle({ initialHost = "", alertsOpen = false }: { initialHost?: string; alertsOpen?: boolean }) {
  if (alertsOpen) return <WatchHowTo host={initialHost} />;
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
        .{keylessDailyNote()}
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
      <WatchArticle initialHost={watchHostFromQuery(query)} alertsOpen={paidChangeNotifyEnabled()} />
    </main>
  );
}
