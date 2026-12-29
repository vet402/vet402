import { KEYLESS_DAILY_CHECK_LIMIT_LABEL } from "@/lib/keyless-daily/config";
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import CodeBlock from "@/components/docs/CodeBlock";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";

const PATH = "/docs/catalogs";
const TITLE = "Show vet402 receipts on an x402 catalog";

export const metadata: Metadata = pageMetadata({
  title: TITLE,
  description:
    "A catalog of x402 sellers can show, next to each listing, what happened when vet402 paid it. One image URL per listing URL, on Base, Celo or Arc.",
  path: PATH,
  markdown: true,
});

const LISTING = "https://seller.example/api/search";
const ENC = encodeURIComponent(LISTING);

const MARKDOWN = `[![vet402 receipt](https://vet402.com/api/badge/listing?url=${ENC})](https://vet402.com/api/badge/listing?url=${ENC}&to=record)`;
const HTML = `<a href="https://vet402.com/api/badge/listing?url=${ENC}&to=record">
  <img src="https://vet402.com/api/badge/listing?url=${ENC}" alt="vet402 receipt" height="20">
</a>`;
const CELO = `https://vet402.com/api/badge/listing?url=${ENC}&network=celo`;
const ARC = `https://vet402.com/api/badge/listing?url=${ENC}&network=arc`;
const JSON_READ = `curl -sL 'https://vet402.com/api/v1/check?url=${ENC}&network=base'`;

export default async function CatalogsPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Docs", path: "/docs" },
    { name: "Catalogs", path: PATH },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet space-y-6 text-[0.8125rem] text-brand">
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />
        <h1 className="page-title mt-8">{TITLE}</h1>
        <p className="doc-p">
          vet402 pays x402 sellers with its own wallets and records whether each payment settled and whether the seller
          answered. A catalog that lists x402 sellers can show that record next to each listing. All it needs is the
          listing URL it already has. The badge and the record link need no API key and have no daily limit.
        </p>

        <h2 className="sec-head">One image per listing</h2>
        <p className="doc-p">
          <code>/api/badge/listing?url=</code> picks the listing the same way <code>/api/v1/check</code> does and sends
          the image of its receipt badge. With <code>to=record</code> it sends the reader to the full record of that
          listing. vet402 never shows the badge of a different listing in its place.
        </p>
        <ul className="doc-ul list-disc pl-5">
          <li>
            <strong>Bought:</strong> a paid receipt, for example &quot;3/5 settled · 3 delivered&quot;, when vet402 has
            recorded paid attempts for that listing.
          </li>
          <li>
            <strong>Offer checked · no paid test shown:</strong> for example &quot;offer checked · no paid test shown · L0 pass&quot;, when
            the listing is in the catalog, vet402 has run a free L0 probe, and the record shows no paid attempts now. The L0
            word is the published probe result (<code>pass</code>, <code>fail</code>, <code>unverified</code>, or{" "}
            <code>withdrawn</code>).
          </li>
          <li>
            <strong>Not yet measured:</strong> when the URL is not in the catalog or vet402 has neither a stored L0 probe
            nor a paid attempt for that listing.
          </li>
        </ul>
        <CodeBlock label="Markdown" code={MARKDOWN} />
        <CodeBlock label="HTML" code={HTML} />

        <h2 className="sec-head">Base first, then Celo and Arc</h2>
        <p className="doc-p">
          Without <code>network</code>, the badge reads the Base listing of the URL first. When the same URL is also
          listed on Celo or Arc, add <code>network=celo</code> or <code>network=arc</code> to show that listing. A CAIP-2
          id such as <code>eip155:42220</code> works too. vet402 buys on Celo and Arc every day, like on Base.
        </p>
        <CodeBlock label="Celo listing" code={CELO} />
        <CodeBlock label="Arc listing" code={ARC} />

        <h2 className="sec-head">Reading the verdict as data</h2>
        <p className="doc-p">
          The same listing as JSON, with the verdict, the delivery counts and a signed receipt, comes from{" "}
          <Link href="/docs/api" className="doc-link">
            GET /api/v1/check
          </Link>
          . Without a key it answers up to {KEYLESS_DAILY_CHECK_LIMIT_LABEL} checks per IP each UTC day.
        </p>
        <CodeBlock label="JSON" code={JSON_READ} />

        <p className="doc-p">
          A seller who disagrees with a record can ask for a free re-measure on its seller page. Paying vet402 does not
          change how a verdict is read.
        </p>
      </article>
    </main>
  );
}
