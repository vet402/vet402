// ============================================================
// 公開の state 文書から l1.settled を読む。homeDescription は homeBodyForSettledCount に渡す。
// 入口: PUBLIC_SETTLED_STATE_URL, settledFromPublicState, readProductionSettledPurchases, homeDescription。
// 注意: readProductionSettledPurchases のコメントは No database connection。
// ============================================================
import { cache } from "react";
import { homeBodyForSettledCount } from "@/lib/og/home-copy";

/** The public state document. Same field the production homepage publishes as Settled purchases. */
export const PUBLIC_SETTLED_STATE_URL = "https://vet402.com/api/v1/observatory/state";

export function settledFromPublicState(body: unknown): number | null {
  if (!body || typeof body !== "object") return null;
  const l1 = (body as { l1?: { settled?: unknown } }).l1;
  const n = l1?.settled;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** Read l1.settled from the public production state document. No database connection. */
export const readProductionSettledPurchases = cache(async (): Promise<number | null> => {
  try {
    const res = await fetch(PUBLIC_SETTLED_STATE_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    return settledFromPublicState(await res.json());
  } catch {
    return null;
  }
});

export async function homeDescription(): Promise<string> {
  return homeBodyForSettledCount(await readProductionSettledPurchases());
}
