import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { GUIDE_UPDATED } from "@/components/site/x402-answers";
import { GUIDE_CHAINS, guideChainBySlug } from "@/components/site/x402-guides";
import { articleJsonLd, breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { publicChainLabel } from "@/lib/observatory/chains";
import { chainHeldLines } from "@/lib/observatory/chain-page-words";
import { SELLER_INDEX_DELIVERY_WINDOW_DAYS } from "@/lib/sellers/seller-index";
import { chainSellersPath, getChainSellerRosterForSlug } from "@/lib/sellers/chain-roster";
import { AeoFaqBlock } from "@/components/site/AeoFaqBlock";
import { X402LedgerReadLabel } from "@/components/site/X402LedgerReadLabel";
import { chainSlugFaq, faqPageJsonLd } from "@/lib/x402/aeo-faqs";
import { readDecoration } from "@/lib/public/records-read";

export function generateStaticParams() {
  return GUIDE_CHAINS.map((c) => ({ slug: c.slug }));
}

export const dynamicParams = false;
export const revalidate = 300;

type Params = { slug: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const chain = guideChainBySlug((await params).slug);
  if (!chain) return {};
  return pageMetadata({
    title: chain.title,
    description: chain.description,
    path: `/x402/chains/${chain.slug}`,
  });
}

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

export default async function ChainGuidePage({ params }: { params: Promise<Params> }) {
  const chain = guideChainBySlug((await params).slug);
  if (!chain) notFound();
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  // 件数は飾り。読めなくても説明は出す（その時は数を書かない）。
  const stats = await readDecoration(() => getObservatoryStatsCached(), null);
  const rows = stats?.l1.byChain ?? [];
  const readable = rows.length > 0;
  const row = readable
    ? rows.find(
        (r) =>
          r.chain === chain.chain ||
          r.label === chain.chain ||
          r.label === chain.publicName ||
          publicChainLabel(r.chain) === chain.publicName,
      )
    : undefined;
  const path = `/x402/chains/${chain.slug}`;
  const guidePublished = chain.guidePublished ?? GUIDE_UPDATED;
  // 読めなかった時は「売り手がいない」と書かない。
  const rosterRead = await readDecoration<Awaited<ReturnType<typeof getChainSellerRosterForSlug>> | "unread">(() => getChainSellerRosterForSlug(chain.slug), "unread");
  const rosterRows = rosterRead === "unread" ? [] : (rosterRead?.rows ?? []);
  const article = articleJsonLd({
    headline: chain.headline,
    description: chain.description,
    path,
    datePublished: guidePublished,
    dateModified: stats?.readAt?.slice(0, 10) ?? guidePublished,
  });
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "By chain", path: "/x402/chains" },
    { name: chain.publicName, path },
  ]);
  const readAt = stats?.readAt ?? null;
  const faq = chainSlugFaq(chain, row, readable, readAt);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(article) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }} />
        <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: safeJsonLd(faqPageJsonLd(faq)) }} />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>{chain.asset}</span>
            {readable && stats ? (
              <X402LedgerReadLabel readAt={stats.readAt} />
            ) : (
              <span>Ledger unread</span>
            )}
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>
              <Link href="/x402/chains" className="underline">
                Measured chains
              </Link>
            </span>
            <span>
              Guide published <time dateTime={guidePublished}>{guidePublished}</time>
            </span>
          </div>
        </div>

        <h1 className="page-title mt-8">{chain.headline}</h1>
        <p className="doc-p">{chain.lead[0]}</p>
        <p className="doc-p">{chain.lead[1]}</p>
        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>This read</span>
        </h2>
        {!chain.l1Lane ? (
          <p className="doc-p">
            vet402 does not purchase on {chain.publicName} in the public ledger. GET /api/v1/diagnose can still read an
            unpaid 402 on this chain when the challenge names a pinned asset vet402 recognizes.
          </p>
        ) : !readable ? (
          <p className="doc-p">The ledger could not be read for this rendering, so no counts are shown.</p>
        ) : !row ? (
          <p className="doc-p">This read has no L1 row for {chain.publicName}.</p>
        ) : (
          <>
            <p className="doc-p">
              Delivered counts settled purchases whose paid request answered HTTP 2xx other than 202 Accepted, with a
              non-empty body, or answered 202 Accepted and vet402 later fetched the result URL in its body and found the job complete with a result beyond status words (since rules 2026-12-08.2, the result part since 2026-12-09.1). Each count is vet402&apos;s own L1 purchase on {chain.publicName}, not ecosystem-wide
              settlement volume. The row is <code>l1.byChain</code> for {chain.publicName}. CAIP-2 {chain.caip2}.
            </p>
            <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="border-t border-brand-deep pt-3">
                <dt className="doc-caption">Paid attempts (vet402)</dt>
                <dd className="mt-1 text-[1.75rem] tabular-nums text-brand-deep">{fmt(row.attempts)}</dd>
              </div>
              <div className="border-t border-brand-deep pt-3">
                <dt className="doc-caption">Settled (vet402)</dt>
                <dd className="mt-1 text-[1.75rem] tabular-nums text-brand-deep">{fmt(row.settled)}</dd>
              </div>
              <div className="border-t border-brand-deep pt-3">
                <dt className="doc-caption">Delivered (vet402)</dt>
                <dd className="mt-1 text-[1.75rem] tabular-nums text-brand-deep">{fmt(row.delivered)}</dd>
              </div>
              <div className="border-t border-brand-deep pt-3">
                <dt className="doc-caption">Held, settled then 4xx (vet402)</dt>
                <dd className="mt-1 text-[1.75rem] tabular-nums text-brand-deep">{fmt(row.inconclusiveSettled)}</dd>
              </div>
            </dl>
            {chainHeldLines({
              settled: row.settled,
              delivered: row.delivered,
              inconclusiveSettled: row.inconclusiveSettled,
              settledResultUnseen: row.settledResultUnseen ?? 0,
            }).map((line) => (
              <p key={line} className="doc-note mt-4">
                {line}
              </p>
            ))}
          </>
        )}

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>Sellers with a delivered vet402 purchase on {chain.publicName}</span>
        </h2>
        {rosterRows.length > 0 ? (
          <p className="doc-p">
            This read lists {rosterRows.length.toLocaleString("en-US")} host{rosterRows.length === 1 ? "" : "s"} with a delivered
            vet402 purchase on {chain.publicName} in the last {SELLER_INDEX_DELIVERY_WINDOW_DAYS} days and the same index gate as{" "}
            <Link href="/sellers" className="doc-link">
              /sellers
            </Link>
            . vet402 does not name hosts that failed to deliver or that do not pass that gate. The full table is on{" "}
            <Link href={chainSellersPath(chain.slug)} className="doc-link">
              x402 sellers on {chain.publicName}
            </Link>
            .
          </p>
        ) : rosterRead === "unread" ? (
          <p className="doc-p">The seller list could not be read for this rendering, so no sellers are shown.</p>
        ) : (
          <p className="doc-p">
            This read lists no sellers on {chain.publicName} that both delivered to vet402 in the last {SELLER_INDEX_DELIVERY_WINDOW_DAYS}{" "}
            days and pass the index gate.
          </p>
        )}

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>How a purchase is tied to its settlement</span>
        </h2>
        <p className="doc-p">
          CAIP-2 <code>{chain.caip2}</code>. {chain.tie} {chain.reread}
        </p>

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>Where to read on</span>
        </h2>
        <p className="doc-p">
          {/* API route, not a page: a plain anchor avoids an RSC prefetch that answers 400. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/api/v1/observatory/state" className="doc-link">
            /api/v1/observatory/state
          </a>{" "}
          (CC BY 4.0) is the source. Definitions are in the{" "}
          <Link href="/observatory/methodology" className="doc-link">
            methodology
          </Link>
          . How an agent pays, including {chain.asset}, is{" "}
          <Link href="/x402/stablecoin-payments" className="doc-link">
            How AI agents pay with stablecoins
          </Link>
          . How to check a seller before paying is{" "}
          <Link href="/x402/check-a-seller" className="doc-link">
            on its own page
          </Link>
          . A longer note on the protocol is{" "}
          <Link href="/blog/what-is-x402" className="doc-link">
            What is x402
          </Link>
          .
        </p>

        <AeoFaqBlock faq={faq} sectionNo={5} />
      </article>
    </main>
  );
}