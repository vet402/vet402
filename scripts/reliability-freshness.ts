// ============================================================
// A-L8 の監視（2026-11-30）: /api/v1/reliability の computedAt が 6 時間（RELIABILITY_REFRESH_SECONDS）を超えて古くないか。
// unstable_cache は古い値を1回返してから裏で作り直す。CDN も1回目の応答を s-maxage（600 秒）持つので、古ければ
// CDN の持ちより長く（660 秒）待って読み直し、さらに 30 秒後にもう1回読む。それでも古ければ赤（exit 1）。
// 読めない・status が ok でない・時刻が読めないも赤（黙って緑にしない）。読み取りのみ・鍵なし。
//   npx tsx scripts/reliability-freshness.ts [--origin https://vet402.com]
// ============================================================
import { RELIABILITY_REFRESH_SECONDS } from "@/lib/reliability/report";

/** 作り直しの1回分（読み直しの待ち・CDN の s-maxage 600 秒）を足した許容。 */
export const FRESHNESS_SLACK_SECONDS = 900;

/** 読み直しの待ち。1 回目は CDN の s-maxage（600 秒）より長く待つ。 */
export const REREAD_WAITS_MS = [660_000, 30_000] as const;

export type FreshnessResult = { ok: boolean; line: string };

export function judgeFreshness(body: unknown, nowMs: number): FreshnessResult {
  if (typeof body !== "object" || body === null) return { ok: false, line: "body is not an object" };
  const b = body as { status?: unknown; computedAt?: unknown };
  if (b.status !== "ok") return { ok: false, line: `status is ${JSON.stringify(b.status)}` };
  const t = typeof b.computedAt === "string" ? Date.parse(b.computedAt) : NaN;
  if (Number.isNaN(t)) return { ok: false, line: "computedAt is missing or not a time" };
  const ageS = Math.round((nowMs - t) / 1000);
  const limit = RELIABILITY_REFRESH_SECONDS + FRESHNESS_SLACK_SECONDS;
  return ageS <= limit
    ? { ok: true, line: `computedAt ${b.computedAt} age ${ageS}s within ${limit}s` }
    : { ok: false, line: `computedAt ${b.computedAt} age ${ageS}s over ${limit}s` };
}

async function readOnce(origin: string): Promise<FreshnessResult> {
  try {
    const res = await fetch(`${origin}/api/v1/reliability`, { headers: { accept: "application/json" } });
    if (!res.ok) return { ok: false, line: `HTTP ${res.status}` };
    return judgeFreshness(await res.json(), Date.now());
  } catch (e) {
    return { ok: false, line: `fetch failed: ${(e as Error).message}` };
  }
}

async function main() {
  const i = process.argv.indexOf("--origin");
  const origin = i > 0 ? process.argv[i + 1]! : "https://vet402.com";
  let r = await readOnce(origin);
  for (const waitMs of REREAD_WAITS_MS) {
    if (r.ok) break;
    await new Promise((ok) => setTimeout(ok, waitMs));
    r = await readOnce(origin);
  }
  console.log(`${r.ok ? "✔" : "✖"} reliability-freshness: ${r.line}`);
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1]?.endsWith("reliability-freshness.ts")) void main();
