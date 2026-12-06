import Link from "next/link";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { DISPUTES_PATH } from "@/lib/observatory/seller-disputes";
import {
  disputeReceiptSentence,
  disputeSinceSentence,
  getSellerDisputesForHostCached,
  type SellerDisputesRead,
} from "@/lib/observatory/seller-disputes-public";

/**
 * 売り手頁の「申し立てと判定」（2026-12-06）。host が申し立ての hostSuffix に当たるときだけ出す。
 * 出すのは日付・理由コード・vet402 の判定・測った数だけ。売り手のメールの文面・異議の中身・メールアドレス・人名は出さない
 * （RetestRequestsSection と同じ方針・正典は src/lib/observatory/seller-disputes.ts）。
 */
export default async function DisputesSection({ host }: { host: string }) {
  let read: SellerDisputesRead | null;
  try {
    read = await getSellerDisputesForHostCached(host);
  } catch (error) {
    logServerErrorSafe("sellers.disputes-section", error);
    return null;
  }
  if (!read || read.disputes.length === 0) return null;
  return (
    <section className="mx-auto mt-8 max-w-[70ch]" id="disputes">
      <h2 className="doc-h2">Disputes from this seller and vet402&apos;s decisions</h2>
      <ul className="mt-3 space-y-4">
        {read.disputes.map((d) => (
          <li key={d.id}>
            <p className="doc-p">
              {disputeReceiptSentence(d)} vet402&apos;s decision, sent on <time dateTime={d.repliedOn}>{d.repliedOn}</time>:{" "}
              {d.decision}{" "}
              <Link href={d.decisionHref} className="underline">
                Methodology
              </Link>
            </p>
            <p className="doc-p">{disputeSinceSentence(d, d.now ? read.readAt : null)}</p>
          </li>
        ))}
      </ul>
      <p className="doc-p text-brand-lift">
        The counts cover <code>{read.disputes.map((d) => d.hostSuffix).join(", ")}</code> and its subdomains, or only the
        listing a dispute named. The list of
        disputes vet402 has decided is at{" "}
        <Link href={DISPUTES_PATH} className="underline">
          x402 seller disputes
        </Link>
        .
      </p>
    </section>
  );
}
