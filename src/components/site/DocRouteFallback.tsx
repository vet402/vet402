"use client";

import Link from "next/link";
import { PUBLIC_RECORDS_UNREAD_COPY } from "@/lib/public/records-read-copy";

/**
 * RFC-world error panel. error.tsx must be a client component; loading
 * skeletons are in DocLoadingSkeleton.tsx so they stay server-only.
 */
export function DocErrorPanel({
  error,
  reset,
  title,
  recordsUnread,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  title: string;
  /** 台帳読みの失敗（ISR 初回など）。条件2の1文だけ出す。 */
  recordsUnread?: boolean;
}) {
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <div className="sheet">
        <div className="doc-error-panel" role="alert">
          {recordsUnread ? (
            <p className="page-title !text-[1.0625rem]">{PUBLIC_RECORDS_UNREAD_COPY}</p>
          ) : (
            <>
          <p className="page-title !text-[1.0625rem]">Could not load {title}</p>
          <p className="mt-3 text-[0.8125rem]">
            This is a fault on vet402&apos;s side, not with your input or connection.
          </p>
            </>
          )}
          {error.digest ? (
            <p className="mt-2 font-mono text-xs text-brand-lift">Ref: {error.digest}</p>
          ) : null}
          <p className="mt-5 flex flex-wrap gap-4 text-[0.8125rem]">
            {recordsUnread ? (
              <>
                <button
                  type="button"
                  onClick={reset}
                  className="font-semibold uppercase tracking-wide underline underline-offset-2"
                >
                  Reload
                </button>
                <Link href="/" prefetch={false} className="font-semibold uppercase tracking-wide underline underline-offset-2">
                  Home
                </Link>
              </>
            ) : (
              <button
                type="button"
                onClick={reset}
                className="border border-current px-4 py-2 font-semibold uppercase tracking-wide hover:bg-white"
              >
                Try again
              </button>
            )}
          </p>
        </div>
      </div>
    </main>
  );
}
