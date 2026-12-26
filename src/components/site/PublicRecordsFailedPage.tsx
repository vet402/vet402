import Link from "next/link";
import { PUBLIC_RECORDS_UNREAD_COPY } from "@/lib/public/records-read-copy";

/** 主な読みが recordsUnread のとき、ページ全体をこの1画面にする（条件2）。 */
export function PublicRecordsFailedPage({ title }: { title?: string }) {
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet max-w-xl">
        {title ? <h1 className="page-title mt-8">{title}</h1> : null}
        <p className="doc-p text-brand-lift mt-4" role="status">
          {PUBLIC_RECORDS_UNREAD_COPY}
        </p>
        <p className="mt-5 flex flex-wrap gap-4 text-[0.8125rem]">
          <Link href="/" className="font-semibold uppercase tracking-wide underline underline-offset-2">
            Home
          </Link>
        </p>
      </article>
    </main>
  );
}