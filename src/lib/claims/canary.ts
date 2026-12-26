// ============================================================
// 登録簿の check を本番へ当てる本体。取得は注入する（テストで実 API を叩かないため）。
// 読み取り専用 — GET だけ。鍵は fetch-json.ts が https://vet402.com/api/v1/ にだけ付ける。
// ============================================================
import { evaluateAssertion } from "./evaluate";
import { mapWithConcurrency } from "@/lib/util/concurrency";
import type { Claim } from "./yaml";

export type FailedClaim = { id: string; quote: string; expected: string; actual: unknown };
/** retried: 1 回目が読めず、読み直しで読めた URL（主張は評価できたが、面が遅い・不安定な印）。 */
export type CanaryReport = { ok: boolean; checked: number; failed: FailedClaim[]; retried: string[] };

/** 同時に読む本数。全部を一度に読むと、冷えた重い面が互いを遅らせて時間切れになる（2026-12-26 実測）。 */
export const CANARY_CONCURRENCY = 4;

export type FetchJson = (url: string) => Promise<unknown>;

/**
 * check を持つ主張だけを評価する。URL は 1 本につき 1 回だけ読み、読めなかった時だけもう 1 回読む。
 * 主張が偽の時は読み直さない。
 * 取得に失敗した主張は「落ちた主張」として数える（黙って緑にしない）。
 */
export async function runClaimChecks(claims: Claim[], fetchJson: FetchJson): Promise<CanaryReport> {
  const withCheck = claims.filter((c): c is Claim & { check: NonNullable<Claim["check"]> } => c.check !== null);

  const urls = [...new Set(withCheck.map((c) => c.check.url))];
  const bodies = new Map<string, { data?: unknown; error?: string }>();
  const retried: string[] = [];
  await mapWithConcurrency(urls, CANARY_CONCURRENCY, async (url) => {
    try {
      bodies.set(url, { data: await fetchJson(url) });
    } catch {
      try {
        bodies.set(url, { data: await fetchJson(url) });
        retried.push(url);
      } catch (e) {
        bodies.set(url, { error: e instanceof Error ? e.message : String(e) });
      }
    }
  });

  const failed: FailedClaim[] = [];
  for (const c of withCheck) {
    const body = bodies.get(c.check.url)!;
    if (body.error !== undefined) {
      failed.push({ id: c.id, quote: c.quote, expected: c.check.assert, actual: `fetch failed: ${body.error}` });
      continue;
    }
    let result;
    try {
      result = evaluateAssertion(c.check.assert, body.data);
    } catch (e) {
      failed.push({
        id: c.id,
        quote: c.quote,
        expected: c.check.assert,
        actual: `unreadable assertion: ${e instanceof Error ? e.message : String(e)}`,
      });
      continue;
    }
    if (!result.ok) {
      failed.push({ id: c.id, quote: c.quote, expected: c.check.assert, actual: result.actual });
    }
  }

  return { ok: failed.length === 0, checked: withCheck.length, failed, retried };
}
