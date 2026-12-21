import Link from "next/link";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { STATUS_GLOSS } from "@/lib/sellers/fix-modes";
import {
  getSellerRetestSectionCached,
  type RetestPurchaseOutcome,
  type RetestRequestWithOutcomes,
} from "@/lib/observatory/seller-retest-public";

/**
 * 売り手頁の「測り直しの申し込み」（2026-12-06）。申し込みの無い host には何も出さない。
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

export function retestNoPurchaseSentence(r: Pick<RetestRequestWithOutcomes, "expiresOn">, todayUtc: string): string {
  return todayUtc > r.expiresOn
    ? `No public result was recorded before the request closed on ${r.expiresOn}.`
    : `No public result yet. The request is open until ${r.expiresOn}.`;
}

export default async function RetestRequestsSection({ host }: { host: string }) {
  let rows: RetestRequestWithOutcomes[];
  try {
    rows = await getSellerRetestSectionCached(host);
  } catch (error) {
    logServerErrorSafe("sellers.retest-requests-section", error);
    return null;
  }
  if (rows.length === 0) return null;
  const today = new Date().toISOString().slice(0, 10);
  return (
    <section className="mx-auto mt-8 max-w-[70ch]" id="retest-requests">
      <h2 className="doc-h2">Re-measure requests from this seller</h2>
      <p className="doc-p">
        The seller asked vet402 to buy these URLs again. Each request is listed in the public repository, and each purchase
        links to its record.
        {rows.some((r) => r.displayUrl.includes("{payer}")) ? <> In a URL, {"{payer}"} stands for the vet402 wallet that pays.</> : null}
      </p>
      <ul className="mt-3 space-y-4">
        {rows.map((r) => (
          <li key={r.id}>
            <p className="doc-p">
              Requested <time dateTime={r.requestedOn}>{r.requestedOn}</time>: <code>{r.method}</code>{" "}
              <code className="[overflow-wrap:anywhere]">{r.displayUrl}</code>
            </p>
            {r.purchases.length === 0 ? (
              <p className="doc-p text-brand-lift">{retestNoPurchaseSentence(r, today)}</p>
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
    </section>
  );
}
