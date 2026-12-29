// 記録の無いホストの 404（ブラウザ）。道具への文字（SELLER_HOST_NOT_FOUND_TEXT）と同じ事を言い、似た名前のホストは推測して出さない。
import Link from "next/link";

export default function SellerHostNotFound() {
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <h1 className="page-title mt-8">No record for this host</h1>
        <p className="mx-auto mt-3 max-w-[56ch] text-center text-brand-lift">
          vet402 has no listing or purchase for this host. A record is kept under the exact host that answers the paid URL, so if your API runs on another host, open that one.
        </p>
        <p className="mt-8 flex flex-wrap justify-center gap-x-6">
          <Link href="/sellers" className="doc-link inline-flex min-h-11 items-center">
            Find a host
          </Link>
          <Link href="/check" className="doc-link inline-flex min-h-11 items-center">
            Check one URL
          </Link>
        </p>
      </article>
    </main>
  );
}
