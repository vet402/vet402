// ============================================================
// UTC 週 1 枚: client ごとの「鍵なし → 鍵つき → その週に初めて使われた鍵 → 有料」（2026-12-07）。
// GET /api/v1/usage/weekly?week=YYYY-MM-DD（月曜。省略は今の週）。
//
// 元の表:
//   鍵なし          client_usage_daily（client-usage.ts）
//   鍵つき          client_usage_keyed_daily（client-usage-keyed.ts）
//   初めて使われた鍵 api_keys.first_used_at がその週の鍵を、api_key_entry の入口の client に寄せる。
//                   入口の記録が無い鍵（記録を始める前の口だけで使われた鍵など）は client "unattributed"
//   有料            client_usage_paid_daily。突き合わせ用に x402_overage_payments の週の合計も返す（client は無い）
// 除く client: self-monitor・crawler・site・rate_limited と、公開の数から除く自社の名前（isExcludedPublicClient）。
// 返すのは client の決まった名前と件数・額だけ。鍵の id・持ち主・UA・IP は返さない。
// 新しい表（scripts/sql/2026-12-07-client-usage-keyed-paid.sql）が無い DB では not_applied を返す。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { rowsOf } from "@/lib/settlements/upsert";
import { addUtcWeeks, utcWeekStart } from "@/lib/api/keyless-week";
import {
  CRAWLER_CLIENT,
  RATE_LIMITED_CLIENT,
  SELF_MONITOR_CLIENT,
  SITE_CLIENT,
} from "@/lib/api/client-usage";
import { isExcludedPublicClient } from "@/lib/api/client-usage-public-aggregate";

export const WEEKLY_USAGE_TABLES = ["client_usage_keyed_daily", "api_key_entry", "client_usage_paid_daily"] as const;
export const UNATTRIBUTED_CLIENT = "unattributed";
export const WEEKLY_EXCLUDED_CLIENTS = [SELF_MONITOR_CLIENT, CRAWLER_CLIENT, SITE_CLIENT, RATE_LIMITED_CLIENT] as const;

/** 公開の文。we/our/us・セミコロン・ダッシュを置かない。 */
export const WEEKLY_USAGE_NOTE =
  "Counts per client for one UTC week starting Monday. keyless_calls comes from client_usage_daily and keyed_calls from client_usage_keyed_daily, both counting only calls that got a 200 answer. new_keys counts API keys whose first authenticated call fell in the week, under the client of the first keyed call recorded for that key (unattributed when none was recorded). paid_calls and paid_amount_atomic count calls paid over x402 or MPP that got an answer, in USDC base units with 6 decimals. Clients self-monitor, crawler, site and rate_limited and vet402's own monitors are left out. Client names are what callers send in their User-Agent, so they can be spoofed. No key id, owner, User-Agent or IP is returned.";
export const WEEKLY_USAGE_NOT_APPLIED_MESSAGE =
  "The weekly usage tables are not in this database yet. Figures start after scripts/sql/2026-12-07-client-usage-keyed-paid.sql is applied.";
export const WEEKLY_USAGE_WEEK_INVALID_MESSAGE = "week must be a Monday written as YYYY-MM-DD, from 2026 through 2100.";
export const WEEKLY_USAGE_WEEK_FUTURE_MESSAGE = "week has not started yet.";
export const WEEKLY_USAGE_UNAVAILABLE_MESSAGE = "The usage tables could not be read.";

const WEEK_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export type WeeklyUsageQuery =
  | { ok: true; weekStart: string; weekEnd: string }
  | { ok: false; error: "week_invalid" | "week_not_started" };

export function parseWeeklyUsageQuery(raw: string | null, now: Date = new Date()): WeeklyUsageQuery {
  const text = (raw ?? "").trim();
  const current = utcWeekStart(now);
  if (text === "") return { ok: true, weekStart: current, weekEnd: addUtcWeeks(current, 1) };
  const m = WEEK_RE.exec(text);
  if (!m) return { ok: false, error: "week_invalid" };
  const year = Number(m[1]);
  if (year < 2026 || year > 2100) return { ok: false, error: "week_invalid" };
  const d = new Date(`${text}T00:00:00.000Z`);
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== text) return { ok: false, error: "week_invalid" };
  if (d.getUTCDay() !== 1) return { ok: false, error: "week_invalid" };
  if (text > current) return { ok: false, error: "week_not_started" };
  return { ok: true, weekStart: text, weekEnd: addUtcWeeks(text, 1) };
}

export function isWeeklyExcludedClient(client: string): boolean {
  return (WEEKLY_EXCLUDED_CLIENTS as readonly string[]).includes(client) || isExcludedPublicClient(client);
}

export type WeeklyClientRow = {
  client: string;
  keyless_calls: number;
  keyed_calls: number;
  new_keys: number;
  paid_calls: number;
  paid_amount_atomic: string;
};

export type WeeklyUsage = {
  week_start: string;
  week_end: string;
  closed: boolean;
  as_of: string;
  clients: WeeklyClientRow[];
  totals: Omit<WeeklyClientRow, "client">;
  /** x402_overage_payments の週の合計（client は無い。自社の財布からの支払いは own_wallet_calls）。表が無ければ null。 */
  paid_ledger: { calls: number; own_wallet_calls: number; amount_atomic: string } | null;
  excluded_clients: string[];
  note: string;
};

type CountRow = { client: string; n: number | string };
type PaidRow = { client: string; n: number | string; amount: number | string | null };

function intOf(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/** numeric の文字列を整数の文字列に（BigInt で足す）。 */
function atomicOf(v: unknown): bigint {
  if (v === null || v === undefined) return BigInt(0);
  const s = String(v).split(".")[0] ?? "0";
  return /^-?\d+$/.test(s) ? BigInt(s) : BigInt(0);
}

/** 4 種の行を client ごとに 1 行へ。除く client を落とし、件数の多い順（同数は名前順）。純粋関数。 */
export function buildWeeklyClients(input: {
  keyless: CountRow[];
  keyed: CountRow[];
  newKeys: CountRow[];
  paid: PaidRow[];
}): { clients: WeeklyClientRow[]; totals: Omit<WeeklyClientRow, "client"> } {
  const map = new Map<string, { keyless: number; keyed: number; newKeys: number; paid: number; amount: bigint }>();
  const at = (client: string) => {
    let row = map.get(client);
    if (!row) {
      row = { keyless: 0, keyed: 0, newKeys: 0, paid: 0, amount: BigInt(0) };
      map.set(client, row);
    }
    return row;
  };
  for (const r of input.keyless) if (!isWeeklyExcludedClient(r.client)) at(r.client).keyless += intOf(r.n);
  for (const r of input.keyed) if (!isWeeklyExcludedClient(r.client)) at(r.client).keyed += intOf(r.n);
  for (const r of input.newKeys) if (!isWeeklyExcludedClient(r.client)) at(r.client).newKeys += intOf(r.n);
  for (const r of input.paid) {
    if (isWeeklyExcludedClient(r.client)) continue;
    const row = at(r.client);
    row.paid += intOf(r.n);
    row.amount += atomicOf(r.amount);
  }
  const clients: WeeklyClientRow[] = [...map.entries()]
    .filter(([, r]) => r.keyless + r.keyed + r.newKeys + r.paid > 0)
    .map(([client, r]) => ({
      client,
      keyless_calls: r.keyless,
      keyed_calls: r.keyed,
      new_keys: r.newKeys,
      paid_calls: r.paid,
      paid_amount_atomic: r.amount.toString(),
    }))
    .sort(
      (a, b) =>
        b.paid_calls - a.paid_calls ||
        b.new_keys - a.new_keys ||
        b.keyed_calls - a.keyed_calls ||
        b.keyless_calls - a.keyless_calls ||
        a.client.localeCompare(b.client),
    );
  let amount = BigInt(0);
  const totals = { keyless_calls: 0, keyed_calls: 0, new_keys: 0, paid_calls: 0, paid_amount_atomic: "0" };
  for (const c of clients) {
    totals.keyless_calls += c.keyless_calls;
    totals.keyed_calls += c.keyed_calls;
    totals.new_keys += c.new_keys;
    totals.paid_calls += c.paid_calls;
    amount += BigInt(c.paid_amount_atomic);
  }
  totals.paid_amount_atomic = amount.toString();
  return { clients, totals };
}

export class WeeklyUsageNotApplied extends Error {
  readonly missing: string[];
  constructor(missing: string[]) {
    super("weekly_usage_not_applied");
    this.name = "WeeklyUsageNotApplied";
    this.missing = missing;
  }
}

type AppDb = NonNullable<ReturnType<typeof getDb>>;

async function missingTables(db: AppDb, names: readonly string[]): Promise<string[]> {
  const rows = rowsOf<{ name: string; present: string | null }>(
    await db.execute(sql`
      SELECT t.name, to_regclass(t.name)::text AS present
      FROM unnest(${`{${names.join(",")}}`}::text[]) AS t(name)
    `),
  );
  return rows.filter((r) => !r.present).map((r) => r.name);
}

export async function loadWeeklyClientUsage(
  query: Extract<WeeklyUsageQuery, { ok: true }>,
  now: Date = new Date(),
): Promise<WeeklyUsage> {
  const db = getDb();
  if (!db) throw new Error("database_unconfigured");
  const missing = await missingTables(db, WEEKLY_USAGE_TABLES);
  if (missing.length > 0) throw new WeeklyUsageNotApplied(missing);
  const { weekStart: start, weekEnd: end } = query;

  const keyless = rowsOf<CountRow>(
    await db.execute(sql`
      SELECT client, sum(count)::bigint AS n FROM client_usage_daily
      WHERE day >= ${start}::date AND day < ${end}::date GROUP BY client
    `),
  );
  const keyed = rowsOf<CountRow>(
    await db.execute(sql`
      SELECT client, sum(count)::bigint AS n FROM client_usage_keyed_daily
      WHERE day >= ${start}::date AND day < ${end}::date GROUP BY client
    `),
  );
  // 週は api_keys.first_used_at（認証が初めて通った時刻）の UTC 日。消した鍵は入口の first_day で数える。
  const newKeys = rowsOf<CountRow>(
    await db.execute(sql`
      SELECT client, count(*)::bigint AS n FROM (
        SELECT e.client,
               COALESCE((k.first_used_at AT TIME ZONE 'UTC')::date, e.first_day) AS first_day
        FROM api_key_entry e
        LEFT JOIN api_keys k ON k.id = e.api_key_id
        UNION ALL
        SELECT ${UNATTRIBUTED_CLIENT}::text AS client, (k.first_used_at AT TIME ZONE 'UTC')::date AS first_day
        FROM api_keys k
        WHERE k.first_used_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM api_key_entry e WHERE e.api_key_id = k.id)
      ) AS firsts
      WHERE first_day >= ${start}::date AND first_day < ${end}::date
      GROUP BY client
    `),
  );
  const paid = rowsOf<PaidRow>(
    await db.execute(sql`
      SELECT client, sum(count)::bigint AS n, sum(amount_atomic)::text AS amount FROM client_usage_paid_daily
      WHERE day >= ${start}::date AND day < ${end}::date GROUP BY client
    `),
  );

  let paidLedger: WeeklyUsage["paid_ledger"] = null;
  if ((await missingTables(db, ["x402_overage_payments"])).length === 0) {
    const row = rowsOf<{ calls: number | string; own: number | string; amount: string | null }>(
      await db.execute(sql`
        SELECT count(*)::bigint AS calls,
               count(*) FILTER (WHERE is_own_wallet)::bigint AS own,
               COALESCE(sum(amount_atomic::numeric), 0)::text AS amount
        FROM x402_overage_payments
        WHERE settled_at >= (${start}::date::timestamp AT TIME ZONE 'UTC') AND settled_at < (${end}::date::timestamp AT TIME ZONE 'UTC')
      `),
    )[0];
    paidLedger = {
      calls: intOf(row?.calls),
      own_wallet_calls: intOf(row?.own),
      amount_atomic: atomicOf(row?.amount).toString(),
    };
  }

  const { clients, totals } = buildWeeklyClients({ keyless, keyed, newKeys, paid });
  return {
    week_start: start,
    week_end: end,
    closed: now.toISOString().slice(0, 10) >= end,
    as_of: now.toISOString(),
    clients,
    totals,
    paid_ledger: paidLedger,
    excluded_clients: [...WEEKLY_EXCLUDED_CLIENTS],
    note: WEEKLY_USAGE_NOTE,
  };
}
