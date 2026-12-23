import Link from "next/link";
import { boardAsOfDay, RESULT_UNSEEN_GROUP, type SellerBoard, type FixGroup } from "@/lib/sellers/board";
import { AttributionReviewNote, fixFirstHeading, sellerPath } from "@/components/site/sellers/SellersViews";

const PREVIEW_LINES_PER_SECTION = 6;

function previewSellers(groups: readonly FixGroup[], max: number) {
  const out: { host: string; listings: number; group: string; side: FixGroup["side"] }[] = [];
  for (const g of groups) {
    for (const s of g.sellers) {
      out.push({ host: s.host, listings: s.listings, group: g.title, side: g.side });
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** JS 前の骨組み: 読み込み後と同じ側の見出しと帰属の注記（/sellers/fix-first・persona G3-001）。 */
export function FixFirstPreview({ board }: { board: SellerBoard }) {
  const sellerGroups = board.groups.filter((g) => g.side === "seller");
  const vet402Groups = board.groups.filter((g) => g.side === "vet402");
  // 2026-12-08.1: 最新の行が結果を見届けていない（202・HTTP なし）出品は「did not deliver」と N of M から外す（全量の板と同じ）。
  const resultUnseen = board.totals.resultUnseen ?? 0;
  const failed = Math.max(0, board.totals.seller + board.totals.vet402 + board.totals.unsorted - resultUnseen);
  const paid = failed + board.totals.delivered + board.totals.pending;
  const sellerLines = previewSellers(sellerGroups, PREVIEW_LINES_PER_SECTION);
  const vet402Lines = previewSellers(vet402Groups, PREVIEW_LINES_PER_SECTION);
  const unseenLines = previewSellers(
    board.groups.filter((g) => g.key === RESULT_UNSEEN_GROUP.key),
    PREVIEW_LINES_PER_SECTION,
  );
  return (
    <article id="fix-first-ssr" className="sheet sheet-wide" aria-busy="true">
      <h1 className="page-title mt-8">{fixFirstHeading(boardAsOfDay(board))}</h1>
      <p className="doc-p">
        The Base listings whose latest purchase did not deliver, grouped by what went wrong. vet402 reads the ledger on
        this page; the full board loads next.
      </p>
      <h2 className="sec-head mt-8">
        <span className="sec-no">1.</span>
        <span>On the seller&apos;s side</span>
      </h2>
      <AttributionReviewNote />
      {sellerLines.length === 0 ? (
        <p className="doc-p text-brand-lift">None.</p>
      ) : (
        <ol className="list-decimal pl-6 text-[0.8125rem] text-brand">
          {sellerLines.map((row) => (
            <li key={`seller-${row.host}-${row.group}`} className="mt-1">
              <Link href={sellerPath(row.host)} className="underline">
                {row.host}
              </Link>
              <span className="text-brand-lift">
                {" "}
                · {row.listings} {row.listings === 1 ? "listing" : "listings"} · {row.group}
              </span>
            </li>
          ))}
        </ol>
      )}
      <h2 className="sec-head mt-8">
        <span className="sec-no">2.</span>
        <span>On vet402&apos;s side: nothing for sellers to fix</span>
      </h2>
      {vet402Lines.length === 0 ? (
        <p className="doc-p text-brand-lift">None.</p>
      ) : (
        <ol className="list-decimal pl-6 text-[0.8125rem] text-brand">
          {vet402Lines.map((row) => (
            <li key={`vet402-${row.host}-${row.group}`} className="mt-1">
              <Link href={sellerPath(row.host)} className="underline">
                {row.host}
              </Link>
              <span className="text-brand-lift">
                {" "}
                · {row.listings} {row.listings === 1 ? "listing" : "listings"} · {row.group}
              </span>
            </li>
          ))}
        </ol>
      )}
      {unseenLines.length > 0 ? (
        <>
          <h2 className="sec-head mt-8">
            <span className="sec-no">3.</span>
            <span>Result not seen yet: not counted as did not deliver</span>
          </h2>
          <ol className="list-decimal pl-6 text-[0.8125rem] text-brand">
            {unseenLines.map((row) => (
              <li key={`unseen-${row.host}`} className="mt-1">
                <Link href={sellerPath(row.host)} className="underline">
                  {row.host}
                </Link>
                <span className="text-brand-lift">
                  {" "}
                  · {row.listings} {row.listings === 1 ? "listing" : "listings"} · 202 Accepted or no answer before vet402
                  stopped waiting
                </span>
              </li>
            ))}
          </ol>
        </>
      ) : null}
      {failed > 0 && paid > 0 ? (
        <p className="doc-p mt-4 text-xs text-brand-lift">
          {failed} of {paid} paid listings did not deliver in the latest attempt (full counts load with the board).
        </p>
      ) : null}
      <h2 className="sec-head mt-8">
        <span className="sec-no">·</span>
        <span>Check your integration before deploy</span>
      </h2>
      <p className="doc-p text-sm text-brand-lift">
        Run{" "}
        <code className="text-brand">npx vet402 audit ./path-to-your-x402-code</code> on the machine that holds your
        seller source. vet402 reads those files locally and points each finding at the same failure modes this page
        groups from real purchases. Add <code className="text-brand">--live https://your-staging-url</code> to fold in
        the unpaid lint probe from{" "}
        <a href="https://github.com/vet402/vet402/blob/main/docs/seller-ci.md" className="underline">
          seller CI
        </a>
        .
      </p>
    </article>
  );
}