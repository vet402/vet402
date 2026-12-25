import Link from "next/link";
import { STATUS_GLOSS } from "@/lib/sellers/fix-modes";
import {
  getExchangeRetestSectionCached,
  getSellerRetestSectionCached,
  RETEST_OUTCOMES_UNREADABLE_SENTENCE,
  SELLER_RETEST_EXCHANGE_SECTION_INTRO,
  type RetestPurchaseOutcome,
  type RetestRequestWithOutcomes,
} from "@/lib/observatory/seller-retest-public";

/**
 * 売り手頁の「測り直しの申し込み」と交換の申し出（2026-12-06・2026-12-26 exchange-label）。
 * メールの文面・異議の中身は出さない。tx は記録頁が盲検の規則で出すので、ここはリンクだけ。
 */

function utcMinute(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

function sentenceCase(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}

export function retestOutcomeSentence(p: RetestPurchaseOutcome): string {
  const http = p.httpStatusPaid === null ? "no HTTP status" : `HTTP ${p.httpStatusPaid}`;
  if (p.delivered && p.httpStatusPaid === 202)
    return "Delivered. The payment settled on-chain, the paid request answered HTTP 202, and vet402 fetched the result and found it complete.";
  if (p.delivered) return `Delivered. The payment settled on-chain and the paid request answered ${http} with a body.`;
  if (p.status === "settled" && (p.httpStatusPaid === null || p.httpStatusPaid === 202))
    return `The payment settled on-chain. The paid request answered ${http} and vet402 did not see the result, so it is counted neither as delivered nor as not delivered.`;
  if (p.status === "settled") return `The payment settled on-chain. The paid request answered ${http}, which vet402 does not count as delivered.`;
  const gloss = STATUS_GLOSS[p.status];
  return gloss ? `${sentenceCase(gloss)}.` : `Recorded as ${p.status}.`;
}

export function retestNoPurchaseSentence(
  r: Pick<RetestRequestWithOutcomes, "expiresOn">,
  todayUtc: string,
  kind: "seller" | "exchange" = "seller",
): string {
  if (kind === "exchange") {
    return todayUtc > r.expiresOn
      ? `No public result was recorded before the offer closed on ${r.expiresOn}.`
      : `No public result yet. The offer is open until ${r.expiresOn}.`;
  }
  return todayUtc > r.expiresOn
    ? `No public result was recorded before the request closed on ${r.expiresOn}.`
    : `No public result yet. The request is open until ${r.expiresOn}.`;
}

/** 結果を読めなかった時は行に記録へのリンクが無いので、「各購入は記録へリンクする」を言わない。 */
export function retestSellerIntro(rows: Pick<RetestRequestWithOutcomes, "outcomesUnreadable">[]): string {
  return rows.some((r) => r.outcomesUnreadable)
    ? "The seller asked vet402 to buy these URLs again. Each request is listed in the public repository."
    : "The seller asked vet402 to buy these URLs again. Each request is listed in the public repository, and each purchase links to its record.";
}

function RetestRequestList({
  rows,
  today,
  kind,
}: {
  rows: RetestRequestWithOutcomes[];
  today: string;
  kind: "seller" | "exchange";
}) {
  const dateLead = kind === "exchange" ? "Offered" : "Requested";
  return (
    <ul className="mt-3 space-y-4">
      {rows.map((r) => (
        <li key={r.id}>
          <p className="doc-p">
            {dateLead} <time dateTime={r.requestedOn}>{r.requestedOn}</time>: <code>{r.method}</code>{" "}
            <code className="[overflow-wrap:anywhere]">{r.displayUrl}</code>
          </p>
          {r.purchases.length === 0 ? (
            <p className="doc-p text-brand-lift">
              {r.outcomesUnreadable ? RETEST_OUTCOMES_UNREADABLE_SENTENCE : retestNoPurchaseSentence(r, today, kind)}
            </p>
          ) : (
            <ul className="mt-1 list-disc pl-6">
              {r.purchases.map((p) => (
                <li key={`${p.endpointId}:${p.attemptedAt}`} className="doc-p">
                  <time dateTime={p.attemptedAt}>{utcMinute(p.attemptedAt)}</time>: {retestOutcomeSentence(p)}{" "}
                  <Link prefetch={false} href={`/observatory/e/${p.endpointId}`} className="underline">
                    Record
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

export default async function RetestRequestsSection({ host }: { host: string }) {
  const sellerRows = await getSellerRetestSectionCached(host);
  const exchangeRows = await getExchangeRetestSectionCached(host);
  if (sellerRows.length === 0 && exchangeRows.length === 0) return null;
  const today = new Date().toISOString().slice(0, 10);
  return (
    <>
      {sellerRows.length > 0 ? (
        <section className="mx-auto mt-8 max-w-[70ch]" id="retest-requests">
          <h2 className="doc-h2">Re-measure requests from this seller</h2>
          <p className="doc-p">
            {retestSellerIntro(sellerRows)}
            {sellerRows.some((r) => r.displayUrl.includes("{payer}")) ? <> In a URL, {"{payer}"} stands for the vet402 wallet that pays.</> : null}
          </p>
          <RetestRequestList rows={sellerRows} today={today} kind="seller" />
        </section>
      ) : null}
      {exchangeRows.length > 0 ? (
        <section className="mx-auto mt-8 max-w-[70ch]" id="exchange-retest-requests">
          <h2 className="doc-h2">Purchases vet402 offered this seller</h2>
          <p className="doc-p">
            {SELLER_RETEST_EXCHANGE_SECTION_INTRO}
            {exchangeRows.some((r) => r.displayUrl.includes("{payer}")) ? (
              <> In a URL, {"{payer}"} stands for the vet402 wallet that pays.</>
            ) : null}
          </p>
          <RetestRequestList rows={exchangeRows} today={today} kind="exchange" />
        </section>
      ) : null}
    </>
  );
}
