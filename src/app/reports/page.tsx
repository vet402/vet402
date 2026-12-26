import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/lib/db/client";
import { listFrozenMonthlyLedger } from "@/lib/observatory/monthly-freeze";
import { pageMetadata } from "@/lib/seo";
import { isRecordsUnread, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";

export const dynamic = "force-dynamic";

// 2026-11-29: indexable once at least one month is frozen (an empty index stays noindex).
export async function generateMetadata(): Promise<Metadata> {
  const monthsRead = await readRecord(() => readFrozenMonthsOrThrow());
  const months = isRecordsUnread(monthsRead) ? [] : monthsRead;
  return pageMetadata({
    title: "Monthly ledger freezes",
    description:
      "An index of UTC months vet402 has frozen in the purchase ledger. Figures and hashes come from the stored freeze when one exists.",
    path: "/reports",
    noindex: !(months && months.length > 0),
  });
}

async function readFrozenMonthsOrThrow(): Promise<
  { month: string; rowCount: number; contentSha256: string }[]
> {
  const db = getDb();
  if (!db) throw new Error("db missing");
  const frozen = await listFrozenMonthlyLedger(db);
  return frozen.map((r) => ({ month: r.month, rowCount: r.summary.rowCount, contentSha256: r.contentSha256 }));
}

export default async function ReportsIndexPage() {
  const monthsRead = await readRecord(() => readFrozenMonthsOrThrow());
  if (isRecordsUnread(monthsRead)) {
    return <PublicRecordsFailedPage title="Monthly ledger freezes" />;
  }
  const months = monthsRead;

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <h1 className="page-title">Monthly ledger freezes</h1>
        <p className="doc-p">
          vet402 stores one frozen purchase-ledger snapshot per closed UTC month. Each snapshot keeps the CSV body and a
          SHA-256 over that body. It uses the same columns as the default export, with rows sorted by{" "}
          <code>attempted_at</code> as a second-precision ISO string, then <code>purchase_id</code>.
        </p>

        {months.length === 0 ? <p className="doc-p">No frozen months are stored yet.</p> : null}

        {months.length > 0 ? (
          <ul className="doc-p list-disc pl-6">
            {months.map((m) => (
              <li key={m.month}>
                <Link href={`/reports/${m.month}`} className="underline">
                  {m.month}
                </Link>
                : {m.rowCount.toLocaleString("en-US")} rows,{" "}
                <code>{m.contentSha256.slice(0, 12)}…</code>
              </li>
            ))}
          </ul>
        ) : null}

        <p className="doc-p">
          The written monthly report:{" "}
          <Link href="/x402/report/2026-11" className="underline">
            State of x402: November 2026
          </Link>
          .
        </p>
      </article>
    </main>
  );
}