import type { Metadata } from "next";
import Link from "next/link";
import TrackView from "@/components/site/TrackView";
import { getDb } from "@/lib/db/client";
import { pageMetadata } from "@/lib/seo";
import {
  readPublicWallets,
  WALLETS_API_PATH,
  WALLETS_DESCRIPTION,
  WALLETS_NOTES,
  WALLETS_PATH,
  WALLETS_TITLE,
  type PublicWalletsBody,
} from "@/lib/wallets/public-wallets";

export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata({
  title: WALLETS_TITLE,
  description: WALLETS_DESCRIPTION,
  path: WALLETS_PATH,
});

async function readBody(): Promise<PublicWalletsBody | null> {
  const db = getDb();
  if (!db) return null;
  try {
    return await readPublicWallets(db);
  } catch {
    return null;
  }
}

const n = (v: number) => v.toLocaleString("en-US");
const day = (iso: string) => iso.slice(0, 10);

export default async function WalletsPage() {
  const body = await readBody();

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <TrackView event="wallets_view" />
      <article className="sheet space-y-6 text-[0.84375rem] text-brand">
        <header className="space-y-3 border-b border-hair pb-6">
          <h1 className="page-title">{WALLETS_TITLE}</h1>
          <p className="max-w-[62ch]">
            vet402 buys from x402 sellers to see what they deliver. This page lists the wallets that signed those
            purchases. Open a wallet in its block explorer to see the payments, and match each one to a row of the{" "}
            <a href="/api/v1/observatory/export.csv?days=366" className="doc-link">
              ledger export
            </a>{" "}
            by its <code>tx_hash</code>.
          </p>
          <p className="max-w-[62ch]">
            The list is counted from the ledger on each read, not written by hand. The same data is served as signed
            JSON at{" "}
            <a href={WALLETS_API_PATH} className="doc-link">
              {WALLETS_API_PATH}
            </a>
            . Balances are not shown here. Each address can be read in its explorer.
          </p>
        </header>

        {body === null ? <p>The ledger could not be read just now. The JSON route answers 503 at the same time.</p> : null}

        {body !== null ? (
          <section className="space-y-3" aria-labelledby="wallets-list">
            <h2 id="wallets-list" className="font-[family-name:var(--font-display)] text-[1.0625rem] font-semibold text-brand-deep">
              Wallets ({n(body.wallets.length)})
            </h2>
            <p>Read at {body.as_of}.</p>
            <div className="overflow-x-auto">
              <table className="fact-table">
                <thead>
                  <tr>
                    <th scope="col">Chain</th>
                    <th scope="col">Address</th>
                    <th scope="col">First used</th>
                    <th scope="col">Last used</th>
                    <th scope="col">Ledger rows</th>
                    <th scope="col">Settled transactions</th>
                  </tr>
                </thead>
                <tbody>
                  {body.wallets.map((w) => (
                    <tr key={`${w.network}|${w.address}`}>
                      <td>
                        <span title={w.network}>{w.chain}</span>
                      </td>
                      <td className="break-all">
                        {w.explorer_url ? (
                          <a href={w.explorer_url} className="doc-link" rel="noopener noreferrer">
                            <code>{w.address}</code>
                          </a>
                        ) : (
                          <code>{w.address}</code>
                        )}
                      </td>
                      <td>{day(w.first_used_at)}</td>
                      <td>{day(w.last_used_at)}</td>
                      <td>{n(w.rows)}</td>
                      <td>{n(w.settled_transactions)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              Ledger rows: {n(body.totals.rows)}. Rows signed by a listed wallet: {n(body.totals.rows_with_wallet)}. Rows
              with no wallet on them: {n(body.totals.rows_without_wallet)}. Settled transactions with no listed wallet:{" "}
              {n(body.totals.settled_transactions_without_wallet)}.
            </p>
          </section>
        ) : null}

        <section className="space-y-2 border-t border-hair pt-6" aria-labelledby="wallets-how">
          <h2 id="wallets-how" className="font-[family-name:var(--font-display)] text-[1.0625rem] font-semibold text-brand-deep">
            How the list is counted
          </h2>
          <ul className="list-disc space-y-2 pl-5">
            {(body?.notes ?? WALLETS_NOTES).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p>
            A chain without an explorer link here shows the address without a link. The rules for which rows count for or
            against a seller are on the{" "}
            <Link href="/integrity" className="doc-link">
              Integrity Terms
            </Link>{" "}
            page.
          </p>
        </section>
      </article>
    </main>
  );
}
