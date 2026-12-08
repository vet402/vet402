"use client";

import { useEffect, useState } from "react";
import { VerdictCardView } from "@/components/site/verdict/VerdictCardView";
import { verdictCardDataFromCheck, type VerdictCardData } from "@/lib/verdict/card-data";
import { checkApiUrl, type CheckJson } from "@/lib/verdict/fetch-check";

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
  initial = null,
}: {
  host: string;
  listingUrl: string;
  /**
   * 2026-12-08 監査 N-4: 記録ページはサーバーで読んだ check をそのまま渡す。HTML に判定が入り、
   * 検索・AI・JS 無しでも結論が読める。渡されたらブラウザからは読み直さない。/sellers は渡さない（支払いのコードを読み込まない縛り）。
   */
  initial?: CheckJson | null;
}) {
  const [state, setState] = useState<{ kind: "loading" } | { kind: "ok"; data: VerdictCardData } | { kind: "error" }>(
    initial ? { kind: "ok", data: verdictCardDataFromCheck(initial, listingUrl, checkApiUrl(listingUrl)) } : { kind: "loading" },
  );

  useEffect(() => {
    if (initial) return;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 10_000);
    fetch(`/api/v1/check?url=${encodeURIComponent(listingUrl)}`, { signal: ac.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as CheckJson;
        setState({ kind: "ok", data: verdictCardDataFromCheck(body, listingUrl, checkApiUrl(listingUrl)) });
      })
      .catch(() => {
        setState({ kind: "error" });
      })
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [listingUrl, initial]);

  if (state.kind === "ok") return <VerdictCardView data={state.data} host={host} showListing />;
  return (
    <section
      className="flex min-h-[22rem] w-full items-center justify-center border border-hair bg-ground p-4 text-[0.8125rem] text-brand-lift"
      aria-label="Verdict card"
      aria-busy={state.kind === "loading" ? true : undefined}
      data-testid="verdict-card-placeholder"
    >
      {state.kind === "loading" ? (
        <p>Reading the verdict for this listing…</p>
      ) : (
        <p>
          The verdict could not be read just now. The purchase record below is complete. The same answer is at{" "}
          <a className="font-mono underline" href={checkApiUrl(listingUrl)}>
            GET /api/v1/check
          </a>
          .
        </p>
      )}
    </section>
  );
}
