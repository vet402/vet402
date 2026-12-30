import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { getDb } from "@/lib/db/client";
import { getApprovalById, issueApprovalActionToken } from "@/lib/approve/store";
import { APPROVAL_BASE, approvalChainFor } from "@/lib/approve/networks";
import { listedOnBase, loadApprovalVet402Record } from "@/lib/approve/vet402-record";
import { pageMetadata } from "@/lib/seo";
import { RecordsUnreadNotice } from "@/components/site/RecordsUnreadNotice";
import { isRecordsUnread, readDecoration, readRecord } from "@/lib/public/records-read";
import ApproveWallet from "./ApproveWallet";

export const dynamic = "force-dynamic";

/** The title and the page read the same row in one request. */
const loadRow = cache(async (id: string) => {
  const db = getDb();
  return db ? getApprovalById(db, id) : null;
});

const chainLabelOf = (network: string) => approvalChainFor(network)?.label ?? network;

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  // An unreadable row keeps the Base wording. The page itself then says the record could not be read.
  const row = await readDecoration(() => loadRow(id), null);
  return pageMetadata({
    title: "Approve x402 payment",
    description: `Review vet402's recommendation and sign one ${row ? chainLabelOf(row.network) : "Base"} USDC payment in your browser wallet.`,
    path: `/approve/${id}`,
    noindex: true,
  });
}

export default async function ApprovePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loaded = await readRecord(async () => {
    const db = getDb();
    if (!db) return { kind: "no_db" as const };
    const row = await loadRow(id);
    if (!row) return { kind: "not_found" as const };
    const method = row.method === "POST" ? "POST" : "GET";
    const vet402Record = await loadApprovalVet402Record(db, row.listingUrl, method, row.network === APPROVAL_BASE.caip2 ? undefined : row.network);
    return { kind: "ok" as const, db, row, method, vet402Record };
  });
  if (isRecordsUnread(loaded)) {
    return (
      <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
        <article className="sheet max-w-xl">
          <h1 className="page-title mt-8">Approve x402 payment</h1>
          <RecordsUnreadNotice />
        </article>
      </main>
    );
  }
  if (loaded.kind === "not_found") notFound();
  if (loaded.kind === "no_db") {
    return (
      <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
        <article className="sheet max-w-xl">
          <h1 className="page-title mt-8">Approve x402 payment</h1>
          <RecordsUnreadNotice />
        </article>
      </main>
    );
  }
  const { db, row, method, vet402Record } = loaded;
  const vet402RecordUnread = false;

  const actionToken = row.status === "pending" ? await issueApprovalActionToken(db, id) : null;
  const chainLabel = chainLabelOf(row.network);
  // Another chain links to the record page of its own listing.
  const recordHref = row.network === APPROVAL_BASE.caip2 ? `/check?url=${encodeURIComponent(row.listingUrl)}` : (vet402Record?.record_path ?? null);
  // Decoration: one more way out for a stopped account. Unread means it is not offered.
  const baseListed = row.network !== APPROVAL_BASE.caip2 && row.status === "pending" && (await readDecoration(() => listedOnBase(row.listingUrl, row.method === "POST" ? "POST" : "GET"), false));
  const eip3009Nonce = row.eip3009Nonce ?? null;

  const serverNowMs = new Date().getTime();
  const amountUsd = (Number(BigInt(row.amount)) / 1_000_000).toFixed(6).replace(/\.?0+$/, "");

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet max-w-xl">
        <h1 className="page-title mt-8">Approve x402 payment</h1>
        <p className="doc-p">
          An agent asked vet402 to open this approval. vet402 does not hold your keys and does not send money to the
          seller for you.
        </p>
        <dl className="mt-4 grid gap-2 text-sm">
          <div>
            <dt className="font-medium">Listing</dt>
            <dd className="break-all">{row.listingUrl}</dd>
          </div>
          <div>
            <dt className="font-medium">Method</dt>
            <dd>{row.method}</dd>
          </div>
          <div>
            <dt className="font-medium">vet402 recommendation</dt>
            <dd>{row.recommendation ?? "—"}</dd>
          </div>
          {row.agentPurpose ? (
            <div>
              <dt className="font-medium">Agent note</dt>
              <dd className="whitespace-pre-wrap break-words">{row.agentPurpose}</dd>
            </div>
          ) : null}
          {vet402RecordUnread ? (
            <div>
              <dt className="font-medium">vet402 purchases of this listing</dt>
              <dd>
                <RecordsUnreadNotice className="text-sm text-brand-lift" />
              </dd>
            </div>
          ) : vet402Record ? (
            <div>
              <dt className="font-medium">vet402 purchases of this listing</dt>
              <dd>
                Delivered: {vet402Record.delivered} across networks
                {vet402Record.last_delivered_at ? (
                  <>
                    {" "}
                    · Last delivered: {vet402Record.last_delivered_at}
                    {vet402Record.last_delivered_on ? ` on ${vet402Record.last_delivered_on}` : null}
                  </>
                ) : null}
                {vet402Record.receipts.length > 0 ? (
                  <ul className="mt-1 list-disc pl-5">
                    {vet402Record.receipts.map((r) => (
                      <li key={r.receipt_sha256} className="break-all">
                        <Link href={r.href} className="link">
                          Purchase receipt {r.purchase_id}
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="mt-1 block text-sm">No signed purchase receipts on file for this URL yet.</span>
                )}
              </dd>
            </div>
          ) : null}
          <div>
            <dt className="font-medium">Pay to</dt>
            <dd className="break-all">{row.payTo}</dd>
          </div>
          <div>
            <dt className="font-medium">{`Amount (USDC on ${chainLabel})`}</dt>
            <dd>
              {amountUsd} USDC ({row.amount} base units)
            </dd>
          </div>
          <div>
            <dt className="font-medium">Expires</dt>
            <dd>{row.expiresAt.toISOString()}</dd>
          </div>
        </dl>
        {recordHref ? (
          <p className="doc-p mt-4">
            <Link href={recordHref} className="link">
              Open the vet402 check result
            </Link>{" "}
            for delivery history and verified terms.
          </p>
        ) : null}
        <ApproveWallet
          id={row.id}
          network={row.network}
          baseListed={baseListed}
          payTo={row.payTo}
          amount={row.amount}
          status={row.status}
          eip3009Nonce={eip3009Nonce}
          actionToken={actionToken}
          expiresAtMs={row.expiresAt.getTime()}
          serverNowMs={serverNowMs}
        />
      </article>
    </main>
  );
}