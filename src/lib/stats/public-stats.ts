// ============================================================
// 正直な利用統計 /stats と /api/v1/stats/public（2026-11-30・正典 TEN_OUT_OF_TEN_SPEC A-L6）。
//
// 数字は全部、読んだ時点の表から数える。手で書かない。0 の項目も消さない。
// 表（どれも IP・Cookie・UA の生の値を持たない）:
//   client_usage_daily   (UTC 日, client, route, 件数)  鍵なしの呼び出し。client は決まった名前だけ（client-usage.ts）
//   site_events_daily    (UTC 日, event, path, source, 件数)  頁の閲覧の beacon。Cookie も識別子も使わない
//   decision_usage_daily (UTC 日, api_key_id, chain, 件数)  鍵ありの判定の呼び出し
//   api_keys / accounts / prepaid_purchases  鍵の数と有料の契約の数
// 数えないもの: vet402 自身の監視と観測所（isExcludedPublicClient）、vet402 自身の頁からの呼び出し（client=site）、
// vet402 自身の鍵（owner_relation=self）。巡回（client=crawler か、bot・crawl・spider・slurp を含む）は別に数える。
// 鍵ありの呼び出しの件数は、持ち主が 3 人未満のとき出さない（/api/v1/usage/monthly と同じ PUBLIC_USAGE_MIN_OWNERS）。
// 売り手の名前は出さない（C2）。並べるのは道具の名前と、決まった名前の client だけ。
// ============================================================
import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { isKeylessLimitCounterClient } from "@/lib/api/client-usage";
import { isExcludedPublicClient } from "@/lib/api/client-usage-public-aggregate";
import { PUBLIC_USAGE_MIN_OWNERS } from "@/lib/api/decision-usage";
import type { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";

type AppDb = NonNullable<ReturnType<typeof getDb>>;

export const STATS_PATH = "/stats";
export const STATS_API_PATH = "/api/v1/stats/public";
export const STATS_TITLE = "Usage stats";
export const STATS_DESCRIPTION =
  "How much vet402 is used, counted from its own tables on each read: page views, keyless checks, MCP connections and tool calls, API keys, npm downloads and paid plans. Zero counts stay on the page.";
export const STATS_WINDOWS = [7, 30] as const;
export type StatsWindowDays = (typeof STATS_WINDOWS)[number];

/** 巡回として別に数える client の名前（client-usage-public-aggregate.ts の CRAWLER_RE と同じ語）。 */
const BOT_CLIENT_RE = /bot|crawl|spider|slurp/i;
/** 呼び手が名乗る MCP の実行環境のうち、名前が bot を含むもの。巡回ではなく MCP の利用者として数える。 */
const NOT_BOT_CLIENTS = new Set(["grok-bot"]);

export const NPM_PACKAGES = [
  "vet402",
  "@vet402/sdk",
  "@vet402/mcp-server",
  "@vet402/middleware",
  "@vet402/ai-sdk",
  "@vet402/langchain",
  "@vet402/agentkit",
] as const;

export const STATS_BOT_RULE =
  "A call counts as a bot when the client name vet402 stored for it is crawler, or contains bot, crawl, spider or slurp. For MCP connections the name also becomes crawler when the client or User-Agent says it is a probe, indexer, registry, directory, monitor, uptime or health check. grok-bot is the name of an MCP client and is counted as a client, not a bot. Bot calls are shown on their own line and are not in the other counts.";

export const STATS_NOTES: readonly string[] = [
  "The figures are counted from vet402's own tables when the page or the JSON is read. They are not typed in by hand, and a figure that is zero is still shown.",
  "No cookie is set and no IP address is stored for these counts. Page views come from a beacon that sends only the event name, the path and a coarse source. Keyless calls are stored as a count per UTC day, client name and route.",
  "Calls from vet402's own monitors, its observatory and its own pages are left out. Keys that belong to vet402 itself are left out.",
  "Windows are the last 7 and 30 UTC days, including today so far.",
  `Keyed call counts are withheld when fewer than ${PUBLIC_USAGE_MIN_OWNERS} key owners made them, so that one customer's usage cannot be read off the page.`,
  "Client names are what the caller says it is. They are grouped into a fixed list and can be wrong.",
];

export type ClientUsageRow = { day: string; client: string; route: string; count: number | string };
export type KeyedUsageRow = { day: string; api_key_id: string; owner: string; count: number | string };

export type WindowCounts = {
  days: StatsWindowDays;
  from: string;
  to: string;
  page_views: number | null;
  keyless_calls: { check_calls: number; decision_calls: number; other_calls: number } | null;
  mcp: {
    connections: number;
    tool_calls: number;
    tool_calls_by_tool: Record<string, number>;
    tool_calls_by_client: Record<string, number>;
    connections_by_client: Record<string, number>;
  } | null;
  bots: { calls: number; mcp_connections: number } | null;
  keyed: {
    /** null のとき持ち主が PUBLIC_USAGE_MIN_OWNERS 人未満で、件数を出さない。 */
    calls: number | null;
    calls_withheld: boolean;
    keys_used: number;
    keys_used_on_2_or_more_days: number;
  } | null;
};

export type NpmDownloads = {
  package: string;
  last_week: number | null;
  last_month: number | null;
};

export type PublicStatsBody = {
  as_of: string;
  windows: WindowCounts[];
  keys: { issued: number; active: number } | null;
  paid: { subscriptions: number; prepaid_purchases_30d: number } | null;
  npm: { read_at: string | null; source: string; packages: NpmDownloads[] };
  counting_since: { client_usage: string | null; page_views: string | null; keyed_usage: string | null };
  sources: Record<string, string>;
  bot_rule: string;
  notes: string[];
  license: string;
};

export const STATS_SOURCES: Record<string, string> = {
  page_views: "site_events_daily, event page_view",
  keyless_calls: "client_usage_daily, routes rest:check, decision and rest:decision, other routes",
  mcp: "client_usage_daily, route mcp:initialize for connections and mcp:<tool> for tool calls",
  bots: "client_usage_daily, rows whose client is a bot by bot_rule",
  keyed: "decision_usage_daily joined to api_keys, keys with owner_relation self left out",
  keys: "api_keys, owner_relation self left out",
  paid: "accounts with a Stripe subscription on a paid plan, and prepaid_purchases, vet402's own accounts left out",
  npm: "https://api.npmjs.org/downloads/point/{last-week,last-month}/{package}",
};

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

export function utcDayOf(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** 窓の最初の UTC 日（今日を含めて days 日）。 */
export function windowFrom(now: Date, days: number): string {
  return utcDayOf(new Date(now.getTime() - (days - 1) * 86_400_000));
}

export function isBotClient(client: string): boolean {
  if (NOT_BOT_CLIENTS.has(client)) return false;
  return client === "crawler" || BOT_CLIENT_RE.test(client);
}

/** `vet402-mcp/1.2.3` を `vet402-mcp` に寄せる（版ごとに行を分けない）。 */
export function clientGroup(client: string): string {
  const i = client.indexOf("/");
  return i > 0 ? client.slice(0, i) : client;
}

function bump(map: Record<string, number>, key: string, n: number): void {
  map[key] = (map[key] ?? 0) + n;
}

function sortedRecord(map: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(map).sort(([a, x], [b, y]) => y - x || a.localeCompare(b)));
}

/** 鍵なしの行を 1 つの窓で数える。純関数。 */
export function countClientUsage(rows: readonly ClientUsageRow[], from: string, to: string) {
  const keyless = { check_calls: 0, decision_calls: 0, other_calls: 0 };
  const mcp = {
    connections: 0,
    tool_calls: 0,
    tool_calls_by_tool: {} as Record<string, number>,
    tool_calls_by_client: {} as Record<string, number>,
    connections_by_client: {} as Record<string, number>,
  };
  const bots = { calls: 0, mcp_connections: 0 };
  for (const r of rows) {
    const day = String(r.day);
    if (day < from || day > to) continue;
    const client = String(r.client);
    const route = String(r.route);
    const n = num(r.count);
    if (n === 0) continue;
    // keyless_daily_limit は日の枠を超えた応答（402 または 429）で、200 の decision_calls には入れない。
    // 2026-12-13 の keyless_limit_ref_key・keyless_limit_paid_same_day も呼び出しではないので入れない。
    if (isExcludedPublicClient(client) || client === "site" || isKeylessLimitCounterClient(client)) continue;
    if (isBotClient(client)) {
      bots.calls += n;
      if (route === "mcp:initialize") bots.mcp_connections += n;
      continue;
    }
    if (route === "mcp:initialize") {
      mcp.connections += n;
      bump(mcp.connections_by_client, clientGroup(client), n);
    } else if (route.startsWith("mcp:")) {
      mcp.tool_calls += n;
      bump(mcp.tool_calls_by_tool, route.slice(4), n);
      bump(mcp.tool_calls_by_client, clientGroup(client), n);
    } else if (route === "rest:check") keyless.check_calls += n;
    else if (route === "decision" || route === "rest:decision") keyless.decision_calls += n;
    else keyless.other_calls += n;
  }
  mcp.tool_calls_by_tool = sortedRecord(mcp.tool_calls_by_tool);
  mcp.tool_calls_by_client = sortedRecord(mcp.tool_calls_by_client);
  mcp.connections_by_client = sortedRecord(mcp.connections_by_client);
  return { keyless, mcp, bots };
}

/** 鍵ありの行を 1 つの窓で数える。持ち主が PUBLIC_USAGE_MIN_OWNERS 人未満なら件数を出さない。純関数。 */
export function countKeyedUsage(rows: readonly KeyedUsageRow[], from: string, to: string) {
  let calls = 0;
  const owners = new Set<string>();
  const daysByKey = new Map<string, Set<string>>();
  for (const r of rows) {
    const day = String(r.day);
    if (day < from || day > to) continue;
    const n = num(r.count);
    if (n === 0) continue;
    calls += n;
    owners.add(String(r.owner));
    const set = daysByKey.get(String(r.api_key_id)) ?? new Set<string>();
    set.add(day);
    daysByKey.set(String(r.api_key_id), set);
  }
  const withheld = owners.size > 0 && owners.size < PUBLIC_USAGE_MIN_OWNERS;
  return {
    calls: withheld ? null : calls,
    calls_withheld: withheld,
    keys_used: daysByKey.size,
    keys_used_on_2_or_more_days: [...daysByKey.values()].filter((s) => s.size >= 2).length,
  };
}

/** 頁の閲覧（日ごとの合計）を 1 つの窓で足す。純関数。 */
export function sumDaily(rows: readonly { day: string; count: number | string }[], from: string, to: string): number {
  let total = 0;
  for (const r of rows) {
    const day = String(r.day);
    if (day >= from && day <= to) total += num(r.count);
  }
  return total;
}

export type StatsInputs = {
  clientRows: ClientUsageRow[] | null;
  pageViewRows: { day: string; count: number | string }[] | null;
  keyedRows: KeyedUsageRow[] | null;
  keys: { issued: number; active: number } | null;
  paid: { subscriptions: number; prepaid_purchases_30d: number } | null;
  countingSince: PublicStatsBody["counting_since"];
  npm: { readAt: string | null; packages: NpmDownloads[] };
};

/** 読んだ表から公開の本文を作る。読めなかった表の項目は null（0 と混ぜない）。純関数。 */
export function buildPublicStats(input: StatsInputs, now: Date): PublicStatsBody {
  const to = utcDayOf(now);
  const windows = STATS_WINDOWS.map((days): WindowCounts => {
    const from = windowFrom(now, days);
    const usage = input.clientRows ? countClientUsage(input.clientRows, from, to) : null;
    return {
      days,
      from,
      to,
      page_views: input.pageViewRows ? sumDaily(input.pageViewRows, from, to) : null,
      keyless_calls: usage?.keyless ?? null,
      mcp: usage?.mcp ?? null,
      bots: usage?.bots ?? null,
      keyed: input.keyedRows ? countKeyedUsage(input.keyedRows, from, to) : null,
    };
  });
  return {
    as_of: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    windows,
    keys: input.keys,
    paid: input.paid,
    npm: { read_at: input.npm.readAt, source: STATS_SOURCES.npm, packages: input.npm.packages },
    counting_since: input.countingSince,
    sources: { ...STATS_SOURCES },
    bot_rule: STATS_BOT_RULE,
    notes: [...STATS_NOTES],
    license: "CC-BY-4.0",
  };
}

/** 表が無い DB（SQL を当てる前）でも 500 にしない。読めなかった部分は null。 */
async function tryRows<T>(run: () => Promise<unknown>): Promise<T[] | null> {
  try {
    return rowsOf<T>(await run());
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
}

export async function readStatsInputsFromDb(db: Pick<AppDb, "execute">, now: Date): Promise<Omit<StatsInputs, "npm">> {
  const from = windowFrom(now, 30);
  const from30ts = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const [clientRows, pageViewRows, keyedRows, keyRows, paidRows, sinceRows] = await Promise.all([
    tryRows<ClientUsageRow>(() =>
      db.execute(sql`SELECT day::text AS day, client, route, sum(count)::bigint AS count
                     FROM client_usage_daily WHERE day >= ${from}::date GROUP BY 1, 2, 3`),
    ),
    tryRows<{ day: string; count: number }>(() =>
      db.execute(sql`SELECT day::text AS day, sum(count)::bigint AS count
                     FROM site_events_daily WHERE event = 'page_view' AND day >= ${from}::date GROUP BY 1`),
    ),
    tryRows<KeyedUsageRow>(() =>
      db.execute(sql`SELECT du.day::text AS day, du.api_key_id::text AS api_key_id,
                            COALESCE(ak.user_id, du.owner_snapshot, du.api_key_id)::text AS owner,
                            sum(du.count)::bigint AS count
                     FROM decision_usage_daily du
                     LEFT JOIN api_keys ak ON ak.id = du.api_key_id
                     WHERE du.day >= ${from}::date
                       AND du.count > 0
                       AND COALESCE(ak.owner_relation, du.relation_snapshot) IS DISTINCT FROM 'self'
                     GROUP BY 1, 2, 3`),
    ),
    tryRows<{ issued: number; active: number }>(() =>
      db.execute(sql`SELECT count(*)::int AS issued, (count(*) FILTER (WHERE revoked_at IS NULL))::int AS active
                     FROM api_keys WHERE owner_relation IS DISTINCT FROM 'self'`),
    ),
    tryRows<{ subscriptions: number; prepaid_purchases_30d: number }>(() =>
      db.execute(sql`SELECT
                       (SELECT count(*)::int FROM accounts a
                         WHERE a.plan IN ('pro', 'scale') AND coalesce(a.stripe_subscription_id, '') <> ''
                           AND NOT EXISTS (SELECT 1 FROM api_keys k WHERE k.user_id = a.id AND k.owner_relation = 'self'))
                         AS subscriptions,
                       (SELECT count(*)::int FROM prepaid_purchases p
                         WHERE p.is_own_account = false AND p.created_at >= ${from30ts}::timestamptz)
                         AS prepaid_purchases_30d`),
    ),
    tryRows<{ client_usage: string | null; page_views: string | null; keyed_usage: string | null }>(() =>
      db.execute(sql`SELECT (SELECT min(day)::text FROM client_usage_daily) AS client_usage,
                            (SELECT min(day)::text FROM site_events_daily WHERE event = 'page_view') AS page_views,
                            (SELECT min(day)::text FROM decision_usage_daily WHERE count > 0) AS keyed_usage`),
    ),
  ]);
  const k = keyRows?.[0];
  const p = paidRows?.[0];
  const s = sinceRows?.[0];
  return {
    clientRows,
    pageViewRows,
    keyedRows,
    keys: k ? { issued: num(k.issued), active: num(k.active) } : null,
    paid: p ? { subscriptions: num(p.subscriptions), prepaid_purchases_30d: num(p.prepaid_purchases_30d) } : null,
    countingSince: { client_usage: s?.client_usage ?? null, page_views: s?.page_views ?? null, keyed_usage: s?.keyed_usage ?? null },
  };
}

/** npm の応答を確かめて件数だけ取る。名前が違う・形が違うときは null。純関数。 */
export function parseNpmPoint(body: unknown, pkg: string): number | null {
  if (!body || typeof body !== "object") return null;
  const row = body as Record<string, unknown>;
  if (row.package !== pkg) return null;
  const d = row.downloads;
  return typeof d === "number" && Number.isFinite(d) && d >= 0 ? d : null;
}

async function fetchNpmPoint(period: "last-week" | "last-month", pkg: string): Promise<number | null> {
  try {
    const res = await fetch(`https://api.npmjs.org/downloads/point/${period}/${pkg}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    return parseNpmPoint(await res.json(), pkg);
  } catch {
    return null;
  }
}

async function readNpmUncached(): Promise<{ readAt: string | null; packages: NpmDownloads[] }> {
  const readAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const packages = await Promise.all(
    NPM_PACKAGES.map(async (pkg) => ({
      package: pkg,
      last_week: await fetchNpmPoint("last-week", pkg),
      last_month: await fetchNpmPoint("last-month", pkg),
    })),
  );
  const anyRead = packages.some((p) => p.last_week !== null || p.last_month !== null);
  return { readAt: anyRead ? readAt : null, packages };
}

/** npm は 1 時間だけ預ける。read_at は npm を実際に読んだ時刻（預けた本文と一緒に持つ）。 */
const readNpmCached = unstable_cache(readNpmUncached, ["stats:npm-downloads:v1"], { revalidate: 3600 });

export function readNpmDownloads(): Promise<{ readAt: string | null; packages: NpmDownloads[] }> {
  return readNpmCached().catch(() => ({
    readAt: null,
    packages: NPM_PACKAGES.map((pkg) => ({ package: pkg, last_week: null, last_month: null })),
  }));
}

export async function readPublicStats(db: Pick<AppDb, "execute">, now: Date = new Date()): Promise<PublicStatsBody> {
  const [fromDb, npm] = await Promise.all([readStatsInputsFromDb(db, now), readNpmDownloads()]);
  return buildPublicStats({ ...fromDb, npm }, now);
}
