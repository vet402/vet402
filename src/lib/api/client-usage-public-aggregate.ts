// ============================================================
// PublicApiUsageDay、isExcludedPublicClient、routeBucket、emptyPublicUsageDay、addPublicClientUsageRow、PublicApiUsageWeek、isExternalUsageRow、utcWeekStart、ほか 4 個 を export する。
// 入口: PublicApiUsageDay、isExcludedPublicClient、routeBucket、emptyPublicUsageDay、addPublicClientUsageRow、PublicApiUsageWeek、isExternalUsageRow、utcWeekStart、weeklyExternalFromRows、PublicApiCallerWeek、top1ShareOf、callerWeek。
// ============================================================
import { KEYLESS_DAILY_LIMIT_CLIENT, SELF_MONITOR_CLIENT } from "@/lib/api/client-usage";

export type PublicApiUsageDay = {
  day: string;
  /** GET /api/v1/resources/{id}/decision の鍵なしの 200。 */
  decision: number;
  /** GET /api/v1/check（MCP の check_x402_seller と同じ判定の REST 版）。decision とは別の入口なので別に数える。 */
  check: number;
  resolve: number;
  /** MCP の道具の呼び出し（route が mcp: で始まり mcp:initialize でない行・client を問わない）。 */
  mcp: number;
  /** 道具を呼ばない MCP の接続（mcp:initialize）。mcp が 0 のとき、数え漏れか利用が無いかを分けるため（WO-1）。 */
  mcpHandshakes: number;
  sdk: number;
  otherRoutes: number;
};

export function isExcludedPublicClient(client: string): boolean {
  if (client === SELF_MONITOR_CLIENT) return true;
  if (client.startsWith("vet402-observatory-")) return true;
  if (client.startsWith("kizuna-")) return true;
  return false;
}

const MCP_CLIENT_PREFIX = "vet402-mcp/";
const SDK_CLIENT_PREFIX = "vet402-sdk/";

export function routeBucket(
  route: string,
): keyof Pick<PublicApiUsageDay, "decision" | "check" | "resolve" | "mcp" | "otherRoutes"> {
  if (route === "decision") return "decision";
  if (route === "rest:check") return "check";
  if (route === "resolve") return "resolve";
  if (route.startsWith("mcp:")) return "mcp";
  return "otherRoutes";
}

export function emptyPublicUsageDay(day: string): PublicApiUsageDay {
  return { day, decision: 0, check: 0, resolve: 0, mcp: 0, mcpHandshakes: 0, sdk: 0, otherRoutes: 0 };
}

/**
 * 1 行を日次スロットへ足す。
 * WO-1（2026-11-29）: 以前は MCP を vet402-mcp/<版> の client 行だけで数え、実際の道具の呼び出し（client が
 * other・cursor・claude など）は otherRoutes に入って mcp が 0 に見えていた。いまは route で数える。
 */
export function addPublicClientUsageRow(
  slot: PublicApiUsageDay,
  client: string,
  route: string,
  count: number,
): PublicApiUsageDay {
  if (isExcludedPublicClient(client) || client === KEYLESS_DAILY_LIMIT_CLIENT) return slot;
  const n = Number(count) || 0;
  if (n <= 0) return slot;
  const next = { ...slot };
  if (client.startsWith(SDK_CLIENT_PREFIX)) {
    next.sdk += n;
    return next;
  }
  if (route === "mcp:initialize") {
    next.mcpHandshakes += n;
    return next;
  }
  if (client.startsWith(MCP_CLIENT_PREFIX)) {
    next.mcp += n;
    return next;
  }
  const bucket = routeBucket(route);
  next[bucket] += n;
  return next;
}

/**
 * 週ごとの外からの呼び出し（2026-11-27・申請文の基準を公開の口で再現できるように）。
 * 数えないもの: vet402 自身の監視と観測所（isExcludedPublicClient）、自サイト（client=site）、
 * crawler（client=crawler か、client に bot・crawl・spider・slurp を含む）、道具を呼ばない MCP の接続（route=mcp:initialize）。
 * 週は UTC の月曜始まり。
 */
export type PublicApiUsageWeek = { weekStart: string; externalCalls: number };

const CRAWLER_RE = /bot|crawl|spider|slurp/i;

export function isExternalUsageRow(client: string, route: string): boolean {
  if (isExcludedPublicClient(client) || client === KEYLESS_DAILY_LIMIT_CLIENT) return false;
  if (client === "site" || client === "crawler" || CRAWLER_RE.test(client)) return false;
  if (route === "mcp:initialize") return false;
  return true;
}

export function utcWeekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 86_400_000).toISOString().slice(0, 10);
}

/**
 * 行から週ごとの外からの呼び出しを足し上げる。windowStart より前に始まる週は途中からの合計になるので出さない。
 */
export function weeklyExternalFromRows(
  rows: readonly { day: string; client: string; route: string; count: number }[],
  windowStart: string,
): PublicApiUsageWeek[] {
  const byWeek = new Map<string, number>();
  for (const r of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.day)) continue;
    if (!isExternalUsageRow(r.client, r.route)) continue;
    const w = utcWeekStart(r.day);
    if (w < windowStart) continue;
    byWeek.set(w, (byWeek.get(w) ?? 0) + (Number(r.count) || 0));
  }
  return [...byWeek.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([weekStart, externalCalls]) => ({ weekStart, externalCalls }));
}

/**
 * 週の呼び手（WO-1・2026-11-29）。keyless は IP と User-Agent を週ごとのソルトで sha256 にした値の数
 * （生の値は保存しない・週を閉じるとソルトと行を消す）。keyed は vet402 自身の鍵を除いた API キーの数。
 * top1Share は鍵なしの呼び手のうち最も多く呼んだ1者の回数 ÷ 鍵なしの合計回数。回数が取れない週は null。
 */
export type PublicApiCallerWeek = {
  weekStart: string;
  keylessCallers: number;
  keyedCallers: number;
  callers: number;
  top1Share: number | null;
  inProgress?: true;
};

export function top1ShareOf(totalCalls: number | null | undefined, top1Calls: number | null | undefined): number | null {
  const total = Number(totalCalls);
  const top = Number(top1Calls);
  if (!Number.isFinite(total) || !Number.isFinite(top) || total <= 0 || top < 0 || top > total) return null;
  return Math.round((top / total) * 1000) / 1000;
}

export function callerWeek(input: {
  weekStart: string;
  keylessCallers: number;
  keyedCallers: number;
  totalCalls?: number | null;
  top1Calls?: number | null;
  inProgress?: boolean;
}): PublicApiCallerWeek {
  const keyless = Math.max(0, Number(input.keylessCallers) || 0);
  const keyed = Math.max(0, Number(input.keyedCallers) || 0);
  const week: PublicApiCallerWeek = {
    weekStart: input.weekStart,
    keylessCallers: keyless,
    keyedCallers: keyed,
    callers: keyless + keyed,
    top1Share: top1ShareOf(input.totalCalls, input.top1Calls),
  };
  if (input.inProgress) week.inProgress = true;
  return week;
}
