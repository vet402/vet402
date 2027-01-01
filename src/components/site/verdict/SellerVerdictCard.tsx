"use client";

import { useEffect, useState } from "react";
import { VerdictCardView } from "@/components/site/verdict/VerdictCardView";
import { verdictCardDataFromCheck, type VerdictCardData } from "@/lib/verdict/card-data";
import { protectTermsT1 } from "@/lib/protect-terms/copy";
import { checkApiPath, checkApiUrl, type CheckJson } from "@/lib/verdict/fetch-check";

function protectLineOf(check: CheckJson | null | undefined): string | null {
  const pt = check && "protect_terms" in check ? (check as CheckJson & { protect_terms?: { order_min_usdc: string; order_max_usdc: string; required_keys: string[]; payer_can_reclaim_after_seconds_max: number; as_of: string; network: string } }).protect_terms : undefined;
  if (!pt) return null;
  const asOfMs = Date.parse(pt.as_of);
  if (!Number.isFinite(asOfMs)) return null;
  return protectTermsT1({
    network: pt.network,
    orderMinUsdc: pt.order_min_usdc,
    orderMaxUsdc: pt.order_max_usdc,
    requiredKeys: [...pt.required_keys],
    payerCanReclaimAfterSecondsMax: pt.payer_can_reclaim_after_seconds_max,
    asOfMs,
  });
}

/**
 * U6 (2026-11-29, owner D5 approved): the verdict card at the top of /sellers/<host>.
 * The page does not import the check pipeline (it reaches payment modules, see
 * tests/sellers-no-payment-imports.test.ts), so the card reads GET /api/v1/check from the browser,
 * the same request the home paste box makes. Same-origin calls are labelled as the site and are not
 * counted as outside callers. The box keeps its height while it reads, so the page does not jump.
 */
export function SellerVerdictCard({
  host,
  listingUrl,
  method = null,
  endpointId = null,
  initial = null,
  showPurchaseTableBelow = true,
}: {
  host: string;
  listingUrl: string;
  /** The method the card was asked about (the /check page and the record page). Sent with every read. */
  method?: string | null;
  /**
   * 2026-12-10 re-audit N4: the record page passes its listing's id. The browser read then asks for that listing
   * (GET /api/v1/check?endpoint=), and the card never draws the verdict of another listing of the same URL.
   * When that read fails the card says the verdict could not be read.
   */
  endpointId?: string | null;
  /**
   * 2026-12-08 監査 N-4: 記録ページはサーバーで読んだ check をそのまま渡す。HTML に判定が入り、
   * 検索・AI・JS 無しでも結論が読める。渡されたらブラウザからは読み直さない。/sellers は渡さない（支払いのコードを読み込まない縛り）。
   */
  initial?: CheckJson | null;
  /** When false, the unreadable verdict line does not claim a purchase table sits below (/check). */
  showPurchaseTableBelow?: boolean;
}) {
  const source = { method, endpoint: endpointId };
  const [state, setState] = useState<
    | { kind: "loading" }
    | { kind: "ok"; data: VerdictCardData; protectLine: string | null }
    | { kind: "error" }
    | { kind: "limit"; limit: number; getKeyUrl: string }
  >(
    initial ? { kind: "ok", data: verdictCardDataFromCheck(initial, listingUrl, checkApiUrl(listingUrl, source)), protectLine: protectLineOf(initial) } : { kind: "loading" },
  );

  useEffect(() => {
    if (initial) return;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 10_000);
    const pin = { method, endpoint: endpointId };
    fetch(checkApiPath(listingUrl, pin), { signal: ac.signal })
      .then(async (res) => {
        // 2026-12-14: 鍵なしの日の無料枠（/api/v1/check にも掛かる）。402（払える）か 429 で error が keyless_daily_limit。
        if (res.status === 402 || res.status === 429) {
          const b = (await res.json().catch(() => null)) as { error?: unknown; limit?: unknown; get_key_url?: unknown } | null;
          if (b?.error === "keyless_daily_limit" && typeof b.get_key_url === "string" && typeof b.limit === "number") {
            setState({ kind: "limit", limit: b.limit, getKeyUrl: b.get_key_url });
            return;
          }
        }
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as CheckJson;
        setState({
          kind: "ok",
          data: verdictCardDataFromCheck(body, listingUrl, checkApiUrl(listingUrl, pin)),
          protectLine: protectLineOf(body),
        });
      })
      .catch(() => {
        setState({ kind: "error" });
      })
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [listingUrl, initial, method, endpointId]);

  if (state.kind === "ok") {
    return (
      <>
        <VerdictCardView data={state.data} host={host} showListing />
        {state.protectLine ? (
          <p className="mt-3 text-[0.8125rem] leading-relaxed text-brand-lift" data-testid="protect-terms-line">
            {state.protectLine}
          </p>
        ) : null}
      </>
    );
  }
  return (
    <section
      className="flex min-h-[22rem] w-full items-center justify-center border border-hair bg-ground p-4 text-[0.8125rem] text-brand-lift"
      aria-label="Verdict card"
      aria-busy={state.kind === "loading" ? true : undefined}
      data-testid="verdict-card-placeholder"
    >
      {state.kind === "loading" ? (
        <p>Reading the verdict for this listing…</p>
      ) : state.kind === "limit" ? (
        <p data-testid="verdict-card-daily-limit">
          This network has used today&apos;s {state.limit} free checks without a key, so the verdict was not read. The count
          starts again at 00:00 UTC.{" "}
          <a className="underline" href={state.getKeyUrl}>
            Get a free API key
          </a>
          .
        </p>
      ) : showPurchaseTableBelow ? (
        <p>
          The verdict could not be read just now. The purchase record below is complete. The same answer is at{" "}
          <a className="font-mono underline" href={checkApiUrl(listingUrl, source)}>
            GET /api/v1/check
          </a>
          .
        </p>
      ) : (
        <p>
          The verdict could not be read just now. Reload this page, or open the same answer at{" "}
          <a className="font-mono underline" href={checkApiUrl(listingUrl, source)}>
            GET /api/v1/check
          </a>
          .
        </p>
      )}
    </section>
  );
}
