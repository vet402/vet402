import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { AnswerBody } from "@/components/blog/AnswerBody";
import { readAnswerArticle } from "@/lib/answers/body";
import { DeliveryShareNote } from "@/components/site/DeliveryShareNote";
import { getAllPosts, getPostBySlug } from "@/lib/blog";
import { SITE_URL } from "@/lib/site-url";
import { safeJsonLd } from "@/lib/util/json-ld";
import { faqPageJsonLd } from "@/lib/x402/aeo-faqs";
import { buildMonth } from "@/lib/build-month";
import { pageMetadata, breadcrumbJsonLd, publisherOrg } from "@/lib/seo";

/** 届いた率を書いた記事。分母の説明の 1 文を本文の後に置く。 */
const SHARE_NOTE_PATH = "/blog/do-x402-sellers-deliver-after-payment-2026-11";

export function generateStaticParams() {
  return getAllPosts().map((post) => ({ slug: post.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const post = getPostBySlug(slug);
  if (!post) return {};
  const article = post.hasBlocks ? await readAnswerArticle(post.slug) : null;

  return pageMetadata({
    title: post.seoTitle ?? post.title,
    description: article?.description ?? post.seoDescription ?? post.description,
    path: `/blog/${post.slug}`,
    ogType: "article",
    publishedTime: post.publishedAt,
    modifiedTime: post.updatedAt,
    perRouteOgImage: true,
    markdown: post.hasBlocks,
  });
}

export default async function BlogPostPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const post = getPostBySlug(slug);
  if (!post) notFound();
  const article = post.hasBlocks ? await readAnswerArticle(post.slug) : null;
  if (post.hasBlocks && !article) notFound();

  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const data = post.dataset ?? post.liveDataset;
  const opening = article?.blocks[0];
  const abstract = post.answer ?? (opening?.kind === "p" ? opening.text.replaceAll("`", "") : undefined);
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.description,
    datePublished: post.publishedAt,
    dateModified: post.updatedAt,
    // 2026-08-14: author/image は BlogPosting の推奨フィールド。author は
    // 擬名運用なので発行主体の Organization を充てる（新しい主張は足さない）。
    // image はファイル規約の og 画像（RFC 第1頁の組版）をそのまま指す。
    author: publisherOrg(),
    image: `${SITE_URL}/opengraph-image.png`,
    mainEntityOfPage: { "@type": "WebPage", "@id": `${SITE_URL}/blog/${post.slug}` },
    publisher: publisherOrg(),
    url: `${SITE_URL}/blog/${post.slug}`,
    ...(abstract ? { abstract } : {}),
    ...(data
      ? {
          isBasedOn: {
            "@type": "Dataset",
            name: data.name,
            url: data.url,
            license: "https://creativecommons.org/licenses/by/4.0/",
            creator: publisherOrg(),
          },
        }
      : {}),
  };
  const faqJsonLd = post.faq && post.faq.length > 0 ? faqPageJsonLd(post.faq) : null;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Blog", path: "/blog" },
    { name: post.title, path: `/blog/${post.slug}` },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />
        <script
          type="application/ld+json"
          nonce={nonce}
          // Browsers blank the reflected `nonce` attribute right after the
          // element is inserted (a CSP anti-exfiltration measure), which
          // otherwise trips a harmless React hydration-mismatch warning here.
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }}
        />
        {faqJsonLd ? (
          <script
            type="application/ld+json"
            nonce={nonce}
            suppressHydrationWarning
            dangerouslySetInnerHTML={{ __html: safeJsonLd(faqJsonLd) }}
          />
        ) : null}

        <div className="page-meta">
          <div className="page-meta-col">
            <span>Note</span>
            <span>
              Published <span className="text-signal">{post.publishedAt}</span>
            </span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>
              {post.updatedAt !== post.publishedAt ? `Updated ${post.updatedAt}` : buildMonth()}
            </span>
          </div>
        </div>

        <h1 className="page-title mt-8">{post.title}</h1>
        {post.editorsNote ? (
          <p className="doc-note mt-8">{post.editorsNote}</p>
        ) : null}
        {post.answer ? (
          <p className="doc-p mt-8">
            <strong>Short answer:</strong> {post.answer}
          </p>
        ) : null}

        {post.leadLink ? (
          <p className="doc-p mt-8">
            {post.leadLink.text}
            <Link href={post.leadLink.href} className="doc-link">
              {post.leadLink.label}
            </Link>
            {post.leadLink.after}
          </p>
        ) : null}

        {article ? (
          <AnswerBody blocks={article.blocks} />
        ) : (
          <div className="mt-8 space-y-4 text-brand">
            {post.body.map((paragraph, i) => (
              <p key={i} className="doc-p">
                {paragraph}
              </p>
            ))}
          </div>
        )}

        {post.faq && post.faq.length > 0 ? (
          <section className="mt-8 space-y-4 text-brand">
            <h2 className="sec-head">Questions</h2>
            {post.faq.map((f) => (
              <div key={f.question}>
                <h3 className="doc-p font-semibold">{f.question}</h3>
                <p className="doc-p">{f.answer}</p>
              </div>
            ))}
          </section>
        ) : null}

        {SHARE_NOTE_PATH.endsWith(`/${post.slug}`) ? <DeliveryShareNote self={SHARE_NOTE_PATH} /> : null}

        {post.dataset ? (
          <p className="doc-p mt-8">
            Data:{" "}
            <a href={post.dataset.url} className="doc-link">
              {post.dataset.name}
            </a>{" "}
            (retrieved {post.dataset.retrievedAt}, CC BY 4.0).
          </p>
        ) : null}

        {post.sources ? (
          <section className="mt-8 text-brand">
            <h2 className="sec-head">Sources</h2>
            <ul className="doc-p mt-4 list-disc pl-5">
              {post.sources.map((s) => (
                <li key={s.url}>
                  <a href={s.url} className="doc-link inline-flex min-h-11 items-center">
                    {s.label}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {post.related ? (
          <p className="doc-p mt-8">
            Related reading:{" "}
            {post.related.map((r, i, all) => (
              <span key={r.href}>
                {i === 0 ? null : i === all.length - 1 ? ", and " : ", "}
                <Link href={r.href} className="doc-link">
                  {r.label}
                </Link>
              </span>
            ))}
            .
          </p>
        ) : (
          <p className="doc-p mt-8">
            Related reading:{" "}
            <Link href="/faq" className="doc-link">
              questions about x402 payments
            </Link>
            ,{" "}
            <Link href="/x402/stablecoin-payments" className="doc-link">
              how AI agents pay with stablecoins
            </Link>
            ,{" "}
            <Link href="/x402/check-a-seller" className="doc-link">
              how to check an x402 seller before paying
            </Link>
            , and{" "}
            <Link href="/x402/chains" className="doc-link">
              x402 and MPP payments by chain
            </Link>
            .
          </p>
        )}

        <p className="mt-10 text-[0.8125rem]">
          <Link href="/blog" className="doc-link">
            All posts
          </Link>
          <span aria-hidden="true" className="mx-2 text-brand-lift">
            ·
          </span>
          <Link href="/docs/api" className="doc-link">
            API reference
          </Link>
          <span aria-hidden="true" className="mx-2 text-brand-lift">
            ·
          </span>
          <Link href="/signup" className="doc-link">
            Get API key
          </Link>
        </p>
      </article>
    </main>
  );
}
