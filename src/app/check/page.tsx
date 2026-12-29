import { keylessDailyNote } from "@/lib/api/keyless-limits";
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { pageMetadata } from "@/lib/seo";
import { SellerVerdictCard } from "@/components/site/verdict/SellerVerdictCard";
import { readCheckPageOtherMethods, readRecordPageCheck } from "@/lib/verdict/record-page-check";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { completeHttpsUrl } from "@/lib/ids/url-text";
import { RelatedListings } from "@/components/site/verdict/RelatedListings";
import { isPathTemplate } from "@/lib/observatory/path-template";
import { consumeIpRateLimit, getClientIp } from "@/lib/api/ip-rate-limit";
import { RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS } from "@/lib/api/keyless-limits";
import { checkApiUrl } from "@/lib/verdict/fetch-check";
import { otherMethodAnswer } from "@/lib/answer-summary/other-methods";
import { NO_RECORD_NEXT } from "@/lib/decision/verdict-next-step";
import { checkPageHeading, checkPageSubject } from "@/lib/verdict/check-page";
import { keylessDailyCheckPageGate } from "@/lib/keyless-daily/gate";
import { keylessDailyCheckPageSharedPoolNote } from "@/lib/keyless-daily/limit-body";
import { URL_PREFIX_DROPPED_NOTE, URL_PREFIX_FULL_URL_NEXT, URL_PREFIX_NO_RECORD_DROPPED } from "@/lib/url-prefix/answer-refusal";
import { recordRestHostLookup } from "@/lib/api/host-lookup";

/**
 * /check?url=<x402 URL>[&method=] — the seller check as a page whose verdict is in the server HTML
 * (2026-12-08 audit r2 B/C: "the verdict only appears after JS"). Same server read as the record page
 * (readRecordPageCheck: the cached GET /api/v1/check document, 2.5 s cap, null falls back to the browser read)
 * and the same card. Without `url`, next.config.ts still sends /check to the home paste field.
 *
 * noindex,follow: the URL space is whatever anyone types, so it is not for search. The record pages
 * (/observatory/e/{id}) are the indexable form of the same verdict. The server read draws from the same
 * per-IP bucket size as GET /api/v1/check under its own key; past it the page falls back to the browser read.
 * 2026-12-14: the server read also counts toward the key-less daily limit shared with GET /api/v1/check
 * (src/lib/keyless-daily/). Past it the page draws no verdict and shows the reason and the key link instead.
 */
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** GET /api/v1/check と同じく、https:// の無い住所を https として読む。 */
function urlOf(v: string | string[] | undefined): string | null {
  const raw = one(v);
  return raw ? completeHttpsUrl(raw) : raw;
}

function one(v: string | string[] | undefined): string | null {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "string" ? x.trim() : null;
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const url = urlOf((await searchParams).url);
  const subject = url && isHttpsAbsoluteUrl(url) ? checkPageSubject(url) : null;
  return pageMetadata({
    title: subject && url ? checkPageHeading(url) : "Check an x402 seller",
    description: "What vet402 recorded when it paid this x402 URL: the verdict, paid tests and the last delivery.",
    path: "/check",
    noindex: true,
  });
}

export default async function CheckPage({ searchParams }: Props) {
  const sp = await searchParams;
  const url = urlOf(sp.url);
  if (!url) redirect("/#lp-paste-url");
  const methodRaw = one(sp.method);
  const method = methodRaw && /^[A-Za-z]{1,10}$/.test(methodRaw) ? methodRaw.toUpperCase() : undefined;

  if (!isHttpsAbsoluteUrl(url) || url.length > 2048) {
    return (
      <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
        <article className="sheet">
          <h1 className="page-title">Check an x402 seller</h1>
          <p className="doc-p" role="alert">
            Paste the full https URL your agent would pay, for example https://api.example.com/v1/search.
          </p>
          <p className="doc-p">
            <Link href="/#lp-paste-url" className="underline">
              Back to the check box
            </Link>
          </p>
        </article>
      </main>
    );
  }

  const subject = checkPageSubject(url);
  // proxy が付ける時、url にはクエリも # も残っていない。残っていれば、その印は proxy の物ではない。
  const dropped = one(sp.dropped) === "1" && !/[?#]/.test(url);
  const reqHeaders = await headers();
  const ip = getClientIp(new Request("http://internal", { headers: reqHeaders }));
  const limited = await consumeIpRateLimit(`check_page:${ip}`, RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS).catch(
    () => ({ allowed: false }),
  );
  const reads = limited.allowed && !isPathTemplate(url);
  const daily = reads ? await keylessDailyCheckPageGate(new Request("http://internal", { headers: reqHeaders })) : { kind: "off" as const };
  const initial = reads && daily.kind !== "exceeded" ? await readRecordPageCheck(url, { method }) : null;
  // 記録が無いだけに見せない: 同じ URL の別の method の判定（BLOCK も）を言う。
  const others = await readCheckPageOtherMethods(initial, url, method ?? null);
  // 2026-12-14: サーバーで判定を読めたときだけ、調べられた host を数える（読めずにブラウザが /api/v1/check を呼んだ分はそちらで数える）。
  if (initial) recordRestHostLookup(reqHeaders, url, false);
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return subject;
    }
  })();
  const apiUrl = method ? `${checkApiUrl(url)}&method=${method}` : checkApiUrl(url);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <div className="page-meta">
          <div className="page-meta-col">
            <span>Seller check{method ? ` (${method})` : ""}</span>
          </div>
          <div className="page-meta-col">
            <span>
              <Link href="/#lp-paste-url" className="underline">
                Check another URL
              </Link>
            </span>
          </div>
        </div>
        <h1 className="page-title mt-8 break-words [overflow-wrap:anywhere]">{checkPageHeading(url)}</h1>
        {dropped ? (
          <p className="doc-p mt-4 break-words [overflow-wrap:anywhere]" data-testid="check-page-dropped">
            {URL_PREFIX_DROPPED_NOTE} {URL_PREFIX_FULL_URL_NEXT}
          </p>
        ) : null}
        {daily.kind === "exceeded" ? (
          <div className="mt-6 w-full max-w-[34rem]" data-testid="check-page-daily-limit" role="status">
            <p className="doc-p">
              <strong>Today&apos;s free checks from this network are used up.</strong> This network has used today&apos;s{" "}
              {daily.fields.limit} free checks without a key. {keylessDailyCheckPageSharedPoolNote()}
            </p>
            <p className="doc-p">
              The count starts again at 00:00 UTC.{" "}
              <a href={daily.fields.get_key_url} className="underline">
                Get a free API key
              </a>
              .
            </p>
          </div>
        ) : initial?.not_in_catalog ? (
          <div className="mt-6 w-full max-w-[34rem]" data-testid="check-page-no-record">
            <p className="doc-p">
              <strong>No record.</strong> {dropped ? URL_PREFIX_NO_RECORD_DROPPED : others.length > 0 ? null : NO_RECORD_NEXT}
              {others.length > 0 ? ` ${otherMethodAnswer(others, "", method ?? null).trim()}` : null}
            </p>
            <p className="doc-p">
              <Link href={`/watch?host=${encodeURIComponent(host)}`} className="underline">
                Watch {host}
              </Link>
            </p>
          </div>
        ) : (
          <div className="mt-6 w-full max-w-[34rem]" data-testid="check-page-verdict-card">
            <SellerVerdictCard
              key={`${method ?? ""} ${url}`}
              host={host}
              listingUrl={url}
              initial={initial}
              showPurchaseTableBelow={false}
            />
          </div>
        )}
        {daily.kind === "exceeded" ? null : <RelatedListings rows={initial?.related_listings ?? []} />}
        <p className="doc-p mt-6 text-[0.8125rem]">
          The same document as JSON:{" "}
          <a href={apiUrl} className="underline break-all" rel="nofollow">
            GET /api/v1/check
          </a>
          . No key needed.{keylessDailyNote()}
        </p>
      </article>
    </main>
  );
}
