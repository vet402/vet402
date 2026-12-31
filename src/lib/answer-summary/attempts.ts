// ============================================================
// 届かなかった試しの、分かっている事実（支払いが確定したか・応答の HTTP）。入口: notDeliveredOf、notDeliveredText。
// 誰のせいかは言わない。判定の数（delivery）と食い違う時は何も出さず、呼び手は今までの文に戻る。
// ============================================================
import { PAID_ATTEMPT_STATUSES } from "@/lib/observatory/l1-public-aggregate";

/** 同じ結果の試しを 1 行にまとめた物。 */
export type NotDelivered = { status: string; http_status: number | null; count: number };
/** 購入の行。http_status と delivered は、台帳を読んだ時だけある。 */
export type AttemptRow = { attempted_at: string; status: string; http_status?: number | null; delivered?: boolean };
type Counts = { paid_attempts: number; delivered: number; settled_not_delivered: number; window_days: number };

const DAY_MS = 86_400_000;

/**
 * 窓の中の、署名した試しの行の数と届いた数が、判定の数とぴったり合う時だけ返す。
 * 判定は同じ URL の別の掲載の試しも数えるので、合わない事がある。
 */
export function notDeliveredOf(rows: readonly AttemptRow[], counts: Counts, now: Date): NotDelivered[] | null {
  const from = now.getTime() - counts.window_days * DAY_MS;
  const paid = rows.filter((r) => (PAID_ATTEMPT_STATUSES as readonly string[]).includes(r.status) && Date.parse(r.attempted_at) >= from);
  if (paid.length !== counts.paid_attempts || paid.some((r) => r.http_status === undefined || r.delivered === undefined)) return null;
  const rest = paid.filter((r) => !r.delivered);
  if (rest.length === 0 || paid.length - rest.length !== counts.delivered) return null;
  const groups = new Map<string, NotDelivered>();
  for (const r of rest) {
    const key = `${r.status} ${r.http_status}`;
    const g = groups.get(key) ?? { status: r.status, http_status: r.http_status ?? null, count: 0 };
    groups.set(key, { ...g, count: g.count + 1 });
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.count - a.count ||
      a.status.localeCompare(b.status) ||
      String(a.http_status).localeCompare(String(b.http_status)),
  );
}

const resultText = (g: NotDelivered): string =>
  `${g.status === "settled" ? "payment settled" : `payment not confirmed (${g.status})`}, ${g.http_status === null ? "no HTTP answer on record" : `HTTP ${g.http_status}`}`;

/** 1 件だけの時は数を付けない。 */
export function notDeliveredText(groups: readonly NotDelivered[], onlyAttempt: boolean): string {
  return `${groups.map((g) => (onlyAttempt ? resultText(g) : `${g.count === 1 ? "Once" : `${g.count} times`}: ${resultText(g)}`)).join(". ")}. This does not say who caused it.`;
}
