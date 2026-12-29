// 週の口の Pro と、鍵なし呼び手の UTC 日ごとの分布（2026-12-12）。
// 呼び手は日ごとの塩 + IP の sha256。IP も UA も保存しない。
// 塩はその UTC 日が終わると消す。日をまたいだ集計は回数の行だけで行う。
import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { addUtcWeeks, utcDay, utcWeekStart } from "@/lib/api/keyless-week";
import { PRO_KEYLESS_ROUTE } from "@/lib/billing/pro-keyless-plan";
import { PRO_USDC_ROUTE } from "@/lib/billing/pro-usdc-plan";
import { SELLER_PLAN_ROUTE } from "@/lib/billing/seller-plan-terms";
import { loadSellerPlanWeek } from "@/lib/billing/seller-plan-weekly";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import { logAndSwallowSafe } from "@/lib/util/log-safe";
import { SaltMemo } from "@/lib/api/salt-memo";

export const CALLER_DAILY_FULL_WEEK_DAYS = 7;
export const CALLER_DAILY_TABLES = ["keyless_decision_caller_days", "keyless_decision_day_salts"] as const;
export const NOT_APPLIED = "not_applied" as const;
/** pro_usdc_30d と同じく、財布が 1 か 2 のときは数も額も出さない。0 とも not_applied とも違う。 */
export const SUPPRESSED_LT3 = "suppressed_lt3" as const;
/** client-usage-weekly の WEEKLY_PAID_MIN_WALLETS と同じ数。循環参照を避けるためこちらに置く。 */
export const PRO_PUBLIC_MIN_WALLETS = 3;

export type NotApplied = typeof NOT_APPLIED;
export type SuppressedLt3 = typeof SUPPRESSED_LT3;
export type RailCount = number | NotApplied | SuppressedLt3;
export type AtomicPublic = string | NotApplied | SuppressedLt3;

export type UsdcProPayment = {
  isOwnWallet: boolean;
  ownKey: boolean;
  amountAtomic: string;
  payer?: string | null;
};

export type WeeklyPro = {
  external_new: { usdc: RailCount; stripe: NotApplied };
  external_active: { usdc: RailCount; stripe: NotApplied };
  own_new: { usdc: RailCount; stripe: NotApplied };
  own_active: { usdc: RailCount; stripe: NotApplied };
  revenue_atomic: {
    usdc_external: AtomicPublic;
    usdc_own: AtomicPublic;
    stripe_external: NotApplied;
    stripe_own: NotApplied;
  };
  /** 直近4週の利用料（Pro 購入を除く、自社の財布を除く）の合計。4週を1か月分として足す。 */
  revenue_4w_atomic: AtomicPublic;
  revenue_4w_own_atomic: AtomicPublic;
  /** カードの Pro を始めた時刻の表が無い。0 と区別するため文字列のまま。 */
  stripe: NotApplied;
  /** 自社の鍵（owner_relation=self）を支払いへ結び付けられたか。 */
  own_key: "ok" | NotApplied;
  /** 売り手枠。表が無いときは not_applied。0 とは違う。 */
  seller_plan: SellerPlanWeekPublic;
};

export type SellerPlanWeekPublic = {
  external_new: RailCount;
  own_new: RailCount;
  external_active: RailCount;
  own_active: RailCount;
  revenue_atomic: { external: AtomicPublic; own: AtomicPublic };
};

const SELLER_PLAN_NOT_APPLIED: SellerPlanWeekPublic = {
  external_new: NOT_APPLIED,
  own_new: NOT_APPLIED,
  external_active: NOT_APPLIED,
  own_active: NOT_APPLIED,
  revenue_atomic: { external: NOT_APPLIED, own: NOT_APPLIED },
};

/** 通知から Pro の購入までを数える窓（日）。 */
export const QUOTA_NOTICE_PRO_WINDOW_DAYS = 30;

export type QuotaNoticeLevelCount = { notified: number; pro_within_30d: number };
export type QuotaNoticeFunnelRaw = { quota80: QuotaNoticeLevelCount; quota100: QuotaNoticeLevelCount };
export type CallerDailySummary = {
  top10: { n: number; p50: number | null; p90: number | null; max: number | null };
  rank: { "1": number | null; "5": number | null; "10": number | null };
  callers_at_least: { "100": number; "50": number; "30": number; "20": number };
};

export type CallerDailyWindow = {
  status: "collecting" | "partial" | "ready";
  observed_from: string | null;
  days_elapsed: number;
  days_observed: number;
  first_full_week_start: string | null;
  days_until_full_week: number | null;
};

export type KeylessCallerDailyPublic =
  | { status: NotApplied; missing: string[] }
  | (CallerDailyWindow & {
      full_week_needs_utc_days: typeof CALLER_DAILY_FULL_WEEK_DAYS;
      top10: CallerDailySummary["top10"] | null;
      rank: CallerDailySummary["rank"] | null;
      callers_at_least: CallerDailySummary["callers_at_least"] | null;
      note: string;
    });

export const KEYLESS_CALLER_DAILY_NOTE =
  "Caller-days of key-less calls that got a 200 answer on check, decision, resource decision and MCP tools. vet402 monitors, the site and crawlers are left out. The caller is sha256 of a salt plus the IP address. The salt is deleted when the UTC day changes. Count rows older than 90 days are deleted. The IP address is not stored and the same caller cannot be tied across days. top10 is the p50, p90 and max of the ten highest caller-day counts in the observed days. rank is the 1st, 5th and 10th of those counts. callers_at_least counts caller-days at or above 100, 50, 30 and 20. A count above 100 does not by itself show a gap in the free daily caps, because the cap on check and the decision routes is 1,000 and the distribution also counts the MCP tool check_x402_seller, which is outside both caps. collecting means no day has been recorded yet, so the counts are null. partial means the week started before recording, so the counts cover only the recorded days. ready means each elapsed day of the week is inside the recording. A full week needs 7 UTC days from a Monday on or after the first recorded day.";

type AppDb = NonNullable<ReturnType<typeof getDb>>;

export function keylessDecisionCallerHash(saltHex: string, ip: string): string {
  return createHash("sha256").update(Buffer.from(saltHex, "hex")).update(ip).update("\n").digest("hex");
}

/** 昇順の配列に対する nearest-rank。p は 0 より大きく 100 以下。 */
export function percentileNearestRank(sortedAsc: readonly number[], p: number): number | null {
  const n = sortedAsc.length;
  if (n === 0) return null;
  const rank = Math.ceil((p / 100) * n);
  const idx = Math.min(n, Math.max(1, rank)) - 1;
  return sortedAsc[idx] ?? null;
}

export function summarizeCallerDailyCounts(counts: readonly number[]): CallerDailySummary {
  const desc = counts.filter((n) => Number.isFinite(n)).map((n) => Math.trunc(n)).sort((a, b) => b - a);
  const top = desc.slice(0, 10);
  const asc = [...top].sort((a, b) => a - b);
  const at = (min: number) => desc.filter((c) => c >= min).length;
  const rankAt = (index: number) => (index < desc.length ? desc[index]! : null);
  return {
    top10: { n: top.length, p50: percentileNearestRank(asc, 50), p90: percentileNearestRank(asc, 90), max: top[0] ?? null },
    rank: { "1": rankAt(0), "5": rankAt(4), "10": rankAt(9) },
    callers_at_least: { "100": at(100), "50": at(50), "30": at(30), "20": at(20) },
  };
}

function atomicOf(v: unknown): bigint {
  const s = String(v ?? "0").split(".")[0] ?? "0";
  return /^-?\d+$/.test(s) ? BigInt(s) : BigInt(0);
}

function intOf(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function payerKey(payer: string | null | undefined): string | null {
  const text = (payer ?? "").trim().toLowerCase();
  return text.length > 0 ? text : null;
}

function walletsOf(rows: readonly UsdcProPayment[], pred: (row: UsdcProPayment) => boolean): number {
  const keys = new Set<string>();
  for (const row of rows) {
    if (!pred(row)) continue;
    const key = payerKey(row.payer);
    if (key) keys.add(key);
  }
  return keys.size;
}

/** 件数が 0 のときは 0。1 件以上で財布が 3 未満のときは suppressed_lt3。 */
function gateCount(count: number, wallets: number): number | SuppressedLt3 {
  return count > 0 && wallets < PRO_PUBLIC_MIN_WALLETS ? SUPPRESSED_LT3 : count;
}

function gateAmount(amount: bigint, wallets: number): string | SuppressedLt3 {
  return amount > BigInt(0) && wallets < PRO_PUBLIC_MIN_WALLETS ? SUPPRESSED_LT3 : amount.toString();
}

export function splitUsdcProNew(rows: readonly UsdcProPayment[]): {
  external_new: number;
  own_new: number;
  external_revenue_atomic: string;
  own_revenue_atomic: string;
} {
  let external = 0;
  let own = 0;
  let externalRevenue = BigInt(0);
  let ownRevenue = BigInt(0);
  for (const row of rows) {
    const amount = atomicOf(row.amountAtomic);
    if (row.isOwnWallet || row.ownKey) {
      own += 1;
      ownRevenue += amount;
    } else {
      external += 1;
      externalRevenue += amount;
    }
  }
  return {
    external_new: external,
    own_new: own,
    external_revenue_atomic: externalRevenue.toString(),
    own_revenue_atomic: ownRevenue.toString(),
  };
}

/** 週末の瞬間（翌月曜 00:00 UTC）を、付与の開始より後かつ終わりより前がまたぐ。 */
export function grantCoversWeekEnd(grantedAt: Date, periodEnd: Date, weekEnd: Date): boolean {
  return grantedAt.getTime() < weekEnd.getTime() && periodEnd.getTime() > weekEnd.getTime();
}

/** 売り手枠の公開。null は表が無い（not_applied）。空の配列は 0。 */
export function buildSellerPlanPublic(
  input: { payments: readonly UsdcProPayment[]; active: readonly { own: boolean }[] } | null,
): SellerPlanWeekPublic {
  if (!input) return SELLER_PLAN_NOT_APPLIED;
  const split = splitUsdcProNew(input.payments);
  const externalWallets = walletsOf(input.payments, (row) => !row.isOwnWallet && !row.ownKey);
  const ownWallets = walletsOf(input.payments, (row) => row.isOwnWallet || row.ownKey);
  let externalActive = 0;
  let ownActive = 0;
  for (const row of input.active) {
    if (row.own) ownActive += 1;
    else externalActive += 1;
  }
  return {
    external_new: gateCount(split.external_new, externalWallets),
    own_new: gateCount(split.own_new, ownWallets),
    external_active: gateCount(externalActive, externalActive),
    own_active: gateCount(ownActive, ownActive),
    revenue_atomic: {
      external: gateAmount(atomicOf(split.external_revenue_atomic), externalWallets),
      own: gateAmount(atomicOf(split.own_revenue_atomic), ownWallets),
    },
  };
}

export function buildWeeklyPro(input: {
  payments: readonly UsdcProPayment[] | null;
  active: readonly { own: boolean }[] | null;
  usage4w: { external: string; own: string; externalWallets?: number; ownWallets?: number } | null;
  ownKey?: "ok" | NotApplied;
  sellerPlan?: { payments: readonly UsdcProPayment[]; active: readonly { own: boolean }[] } | null;
}): WeeklyPro {
  const stripe = NOT_APPLIED;
  const ownKey = input.payments === null ? NOT_APPLIED : (input.ownKey ?? "ok");
  if (input.payments === null) {
    return {
      external_new: { usdc: NOT_APPLIED, stripe },
      external_active: { usdc: NOT_APPLIED, stripe },
      own_new: { usdc: NOT_APPLIED, stripe },
      own_active: { usdc: NOT_APPLIED, stripe },
      revenue_atomic: {
        usdc_external: NOT_APPLIED,
        usdc_own: NOT_APPLIED,
        stripe_external: stripe,
        stripe_own: stripe,
      },
      revenue_4w_atomic: NOT_APPLIED,
      revenue_4w_own_atomic: NOT_APPLIED,
      stripe,
      own_key: NOT_APPLIED,
      seller_plan: SELLER_PLAN_NOT_APPLIED,
    };
  }
  const split = splitUsdcProNew(input.payments);
  const externalWallets = walletsOf(input.payments, (row) => !row.isOwnWallet && !row.ownKey);
  const ownWallets = walletsOf(input.payments, (row) => row.isOwnWallet || row.ownKey);
  let externalActive: RailCount = NOT_APPLIED;
  let ownActive: RailCount = NOT_APPLIED;
  if (input.active) {
    let externalN = 0;
    let ownN = 0;
    for (const row of input.active) {
      if (row.own) ownN += 1;
      else externalN += 1;
    }
    externalActive = gateCount(externalN, externalN);
    ownActive = gateCount(ownN, ownN);
  }
  const usageExternalWallets = input.usage4w?.externalWallets ?? 0;
  const usageOwnWallets = input.usage4w?.ownWallets ?? 0;
  return {
    external_new: { usdc: gateCount(split.external_new, externalWallets), stripe },
    external_active: { usdc: externalActive, stripe },
    own_new: { usdc: gateCount(split.own_new, ownWallets), stripe },
    own_active: { usdc: ownActive, stripe },
    revenue_atomic: {
      usdc_external: gateAmount(atomicOf(split.external_revenue_atomic), externalWallets),
      usdc_own: gateAmount(atomicOf(split.own_revenue_atomic), ownWallets),
      stripe_external: stripe,
      stripe_own: stripe,
    },
    revenue_4w_atomic: input.usage4w ? gateAmount(atomicOf(input.usage4w.external), usageExternalWallets) : NOT_APPLIED,
    revenue_4w_own_atomic: input.usage4w ? gateAmount(atomicOf(input.usage4w.own), usageOwnWallets) : NOT_APPLIED,
    stripe,
    own_key: ownKey,
    seller_plan: buildSellerPlanPublic(input.sellerPlan === undefined ? null : input.sellerPlan),
  };
}

export type ProPathCount = {
  purchases: number | null;
  amount_atomic: string | null;
  withheld: boolean;
};

/** 鍵つき経路と鍵なし経路。自社の財布と self の鍵は、合算の外部と同じく除く。 */
export type ProPathsPublic = ProPathCount & { from_keyless: ProPathCount };

function externalOnRoute(rows: readonly (UsdcProPayment & { route: string })[], route: string): UsdcProPayment[] {
  return rows.filter((row) => row.route === route && !row.isOwnWallet && !row.ownKey);
}

function pathCount(rows: readonly UsdcProPayment[]): ProPathCount {
  const purchases = rows.length;
  const wallets = walletsOf(rows, () => true);
  let amount = BigInt(0);
  for (const row of rows) amount += atomicOf(row.amountAtomic);
  const withheld = purchases > 0 && wallets < PRO_PUBLIC_MIN_WALLETS;
  return {
    purchases: withheld ? null : purchases,
    amount_atomic: withheld ? null : amount.toString(),
    withheld,
  };
}

function suppressCount(value: RailCount): RailCount {
  if (value === NOT_APPLIED || value === 0) return value;
  return SUPPRESSED_LT3;
}

function suppressAmount(value: AtomicPublic): AtomicPublic {
  if (value === NOT_APPLIED || value === "0") return value;
  return SUPPRESSED_LT3;
}

/**
 * 経路の片方が withheld のとき、合算の外部（新規・有効・額）も suppressed_lt3 にする。
 * 有効数を残すと、その週の付与が口座ごとに 1 行のとき、公開された経路との差で伏せた件数が戻る。
 * 0 と not_applied はそのまま（0 は少人数の隠蔽ではない）。
 */
export function withholdCombinedUsdcWhenEitherPathWithheld(
  pro: WeeklyPro,
  paths: { withheld: boolean; from_keyless: { withheld: boolean } } | null,
): WeeklyPro {
  if (!paths || (!paths.withheld && !paths.from_keyless.withheld)) return pro;
  return {
    ...pro,
    external_new: { ...pro.external_new, usdc: suppressCount(pro.external_new.usdc) },
    external_active: { ...pro.external_active, usdc: suppressCount(pro.external_active.usdc) },
    revenue_atomic: { ...pro.revenue_atomic, usdc_external: suppressAmount(pro.revenue_atomic.usdc_external) },
  };
}

/** 経路別と合算を同じ支払い行から作る。SQL の loadProUsdcWeek と同じ除外（自社財布と self）。 */
export function assembleWeeklyProPublic(input: {
  payments: readonly (UsdcProPayment & { route: string })[];
  active: readonly { own: boolean }[] | null;
  usage4w?: { external: string; own: string; externalWallets?: number; ownWallets?: number } | null;
}): { paths: ProPathsPublic; pro: WeeklyPro } {
  const paths: ProPathsPublic = {
    ...pathCount(externalOnRoute(input.payments, PRO_USDC_ROUTE)),
    from_keyless: pathCount(externalOnRoute(input.payments, PRO_KEYLESS_ROUTE)),
  };
  const pro = withholdCombinedUsdcWhenEitherPathWithheld(
    buildWeeklyPro({
      payments: input.payments,
      active: input.active,
      usage4w: input.usage4w === undefined ? { external: "0", own: "0", externalWallets: 0, ownWallets: 0 } : input.usage4w,
      ownKey: "ok",
    }),
    paths,
  );
  return { paths, pro };
}

export function addUtcDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function enumerateUtcDays(startInclusive: string, endExclusive: string): string[] {
  const out: string[] = [];
  for (let day = startInclusive; day < endExclusive; day = addUtcDays(day, 1)) out.push(day);
  return out;
}

function daysBetween(fromDay: string, toDay: string): number {
  const from = Date.parse(`${fromDay}T00:00:00.000Z`);
  const to = Date.parse(`${toDay}T00:00:00.000Z`);
  return Math.round((to - from) / 86_400_000);
}

export function firstFullWeekStart(observedFrom: string): string {
  const monday = utcWeekStart(new Date(`${observedFrom}T00:00:00.000Z`));
  return monday === observedFrom ? monday : addUtcWeeks(monday, 1);
}

export function callerDailyWindow(input: {
  weekStart: string;
  weekEnd: string;
  now: Date;
  observedFrom: string | null;
}): CallerDailyWindow {
  const today = utcDay(input.now);
  const elapsedEnd = today < input.weekEnd ? addUtcDays(today, 1) : input.weekEnd;
  const elapsed = enumerateUtcDays(input.weekStart, elapsedEnd > input.weekStart ? elapsedEnd : input.weekStart);
  if (!input.observedFrom) {
    return {
      status: "collecting",
      observed_from: null,
      days_elapsed: elapsed.length,
      days_observed: 0,
      first_full_week_start: null,
      days_until_full_week: CALLER_DAILY_FULL_WEEK_DAYS,
    };
  }
  const observed = elapsed.filter((day) => day >= input.observedFrom!);
  const ready = elapsed.length > 0 && observed.length === elapsed.length;
  const first = firstFullWeekStart(input.observedFrom);
  const usableOn = addUtcDays(first, CALLER_DAILY_FULL_WEEK_DAYS);
  return {
    status: ready ? "ready" : "partial",
    observed_from: input.observedFrom,
    days_elapsed: elapsed.length,
    days_observed: observed.length,
    first_full_week_start: first,
    days_until_full_week: Math.max(0, daysBetween(today, usableOn)),
  };
}

function isTrue(v: unknown): boolean {
  return v === true || v === "t" || v === "true";
}

async function presentTables(db: AppDb, names: readonly string[]): Promise<Set<string>> {
  const rows = rowsOf<{ name: string; present: string | null }>(
    await db.execute(sql`
      SELECT t.name, to_regclass(t.name)::text AS present
      FROM unnest(${`{${names.join(",")}}`}::text[]) AS t(name)
    `),
  );
  return new Set(rows.filter((r) => r.present).map((r) => r.name));
}

async function columnPresent(db: AppDb, table: string, column: string): Promise<boolean> {
  const rows = rowsOf<{ n: number }>(
    await db.execute(sql`
      SELECT 1::int AS n FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}
      LIMIT 1
    `),
  );
  return rows.length > 0;
}

/**
 * 社内向け（特命の集計）。公開の /api/v1/usage/weekly には出さない。読むのは scripts/quota-notice-weekly.ts だけ。
 * 週（notified_at が [weekStart, weekEnd)）に通知を受けた口座と、そのうち通知の後 30 日以内（granted_at が
 * notified_at より後で notified_at + 30 日以下）に Pro の付与（pro_usdc_grants）があった口座を段ごとに数える。
 * self の鍵を持つ口座は数えない。quota_notices か pro_usdc_grants が無ければ null（0 と混ぜない）。
 */
export async function loadQuotaNoticeFunnel(db: AppDb, weekStart: string, weekEnd: string): Promise<QuotaNoticeFunnelRaw | null> {
  const present = await presentTables(db, ["quota_notices", "pro_usdc_grants", "api_keys"]);
  if (!present.has("quota_notices") || !present.has("pro_usdc_grants") || !present.has("api_keys")) return null;
  try {
    const rows = rowsOf<{ level: string; notified: number | string; bought: number | string }>(
      await db.execute(sql`
        SELECT n.level,
               count(DISTINCT n.account_id)::bigint AS notified,
               count(DISTINCT n.account_id) FILTER (WHERE EXISTS (
                 SELECT 1 FROM pro_usdc_grants g
                 WHERE g.account_id = n.account_id
                   AND g.granted_at > n.notified_at
                   AND g.granted_at <= n.notified_at + make_interval(days => ${QUOTA_NOTICE_PRO_WINDOW_DAYS})
               ))::bigint AS bought
        FROM quota_notices n
        WHERE n.notified_at >= (${weekStart}::date::timestamp AT TIME ZONE 'UTC')
          AND n.notified_at < (${weekEnd}::date::timestamp AT TIME ZONE 'UTC')
          AND NOT EXISTS (
            SELECT 1 FROM api_keys k WHERE k.user_id = n.account_id AND k.owner_relation = 'self'
          )
        GROUP BY n.level
      `),
    );
    const out: QuotaNoticeFunnelRaw = {
      quota80: { notified: 0, pro_within_30d: 0 },
      quota100: { notified: 0, pro_within_30d: 0 },
    };
    for (const r of rows) {
      if (r.level !== "quota80" && r.level !== "quota100") continue;
      out[r.level] = { notified: intOf(r.notified), pro_within_30d: intOf(r.bought) };
    }
    return out;
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    return null;
  }
}

export async function loadWeeklyPro(db: AppDb, weekStart: string, weekEnd: string): Promise<WeeklyPro> {
  const present = await presentTables(db, ["x402_overage_payments", "pro_usdc_grants", "api_keys"]);
  if (!present.has("x402_overage_payments")) {
    return buildWeeklyPro({ payments: null, active: null, usage4w: null });
  }
  const hasPaymentKey = await columnPresent(db, "x402_overage_payments", "payment_key");
  const payments = rowsOf<{ is_own_wallet: boolean; amount_atomic: string; payment_key: string | null; payer: string | null }>(
    await db.execute(
      hasPaymentKey
        ? sql`
            SELECT is_own_wallet, amount_atomic, payment_key, payer
            FROM x402_overage_payments
            WHERE route IN (${PRO_USDC_ROUTE}, ${PRO_KEYLESS_ROUTE})
              AND settled_at >= (${weekStart}::date::timestamp AT TIME ZONE 'UTC')
              AND settled_at < (${weekEnd}::date::timestamp AT TIME ZONE 'UTC')
          `
        : sql`
            SELECT is_own_wallet, amount_atomic, NULL::text AS payment_key, payer
            FROM x402_overage_payments
            WHERE route IN (${PRO_USDC_ROUTE}, ${PRO_KEYLESS_ROUTE})
              AND settled_at >= (${weekStart}::date::timestamp AT TIME ZONE 'UTC')
              AND settled_at < (${weekEnd}::date::timestamp AT TIME ZONE 'UTC')
          `,
    ),
  );

  let ownKeys = new Set<string>();
  let ownKey: "ok" | NotApplied = "ok";
  const canJoinKeys = hasPaymentKey && present.has("pro_usdc_grants") && present.has("api_keys");
  if (!canJoinKeys) {
    ownKey = NOT_APPLIED;
  } else {
    try {
      const linked = rowsOf<{ payment_key: string }>(
        await db.execute(sql`
          SELECT g.payment_key
          FROM pro_usdc_grants g
          JOIN api_keys k ON k.user_id = g.account_id
          WHERE k.owner_relation = 'self' AND g.payment_key IS NOT NULL
        `),
      );
      ownKeys = new Set(linked.map((r) => r.payment_key));
    } catch (error) {
      if (!isMissingSchemaError(error)) throw error;
      ownKey = NOT_APPLIED;
    }
  }

  const start4 = addUtcWeeks(weekStart, -3);
  const usage = rowsOf<{ external: string; own: string; external_wallets: number | string; own_wallets: number | string }>(
    await db.execute(sql`
      SELECT COALESCE(sum(amount_atomic::numeric) FILTER (WHERE NOT is_own_wallet), 0)::text AS external,
             COALESCE(sum(amount_atomic::numeric) FILTER (WHERE is_own_wallet), 0)::text AS own,
             count(DISTINCT lower(payer)) FILTER (WHERE NOT is_own_wallet AND payer IS NOT NULL)::bigint AS external_wallets,
             count(DISTINCT lower(payer)) FILTER (WHERE is_own_wallet AND payer IS NOT NULL)::bigint AS own_wallets
      FROM x402_overage_payments
      WHERE route IS DISTINCT FROM ${PRO_USDC_ROUTE}
        AND route IS DISTINCT FROM ${PRO_KEYLESS_ROUTE}
        AND route IS DISTINCT FROM ${SELLER_PLAN_ROUTE}
        AND settled_at >= (${start4}::date::timestamp AT TIME ZONE 'UTC')
        AND settled_at < (${weekEnd}::date::timestamp AT TIME ZONE 'UTC')
    `),
  )[0];

  // 鍵なしの期限内は pro_keyless_wallets には無い（財布と口座だけ）。
  // 付与は pro_usdc_grants に同じ形で入る。表が無いときは null のままにし、0 と混ぜない。
  let active: { own: boolean }[] | null = null;
  if (present.has("pro_usdc_grants")) {
    const selfAccounts = new Set<string>();
    if (present.has("api_keys") && ownKey === "ok") {
      try {
        const ids = rowsOf<{ account_id: string }>(
          await db.execute(sql`
            SELECT DISTINCT user_id::text AS account_id FROM api_keys
            WHERE owner_relation = 'self' AND user_id IS NOT NULL
          `),
        );
        for (const row of ids) selfAccounts.add(row.account_id);
      } catch (error) {
        if (!isMissingSchemaError(error)) throw error;
        ownKey = NOT_APPLIED;
      }
    }
    try {
      const grants = rowsOf<{ account_id: string; own_wallet: boolean }>(
        await db.execute(
          hasPaymentKey
            ? sql`
                SELECT g.account_id::text AS account_id,
                       bool_or(COALESCE(p.is_own_wallet, false)) AS own_wallet
                FROM pro_usdc_grants g
                LEFT JOIN x402_overage_payments p ON p.payment_key = g.payment_key
                WHERE g.granted_at < (${weekEnd}::date::timestamp AT TIME ZONE 'UTC')
                  AND g.period_end > (${weekEnd}::date::timestamp AT TIME ZONE 'UTC')
                GROUP BY g.account_id
              `
            : sql`
                SELECT g.account_id::text AS account_id, false AS own_wallet
                FROM pro_usdc_grants g
                WHERE g.granted_at < (${weekEnd}::date::timestamp AT TIME ZONE 'UTC')
                  AND g.period_end > (${weekEnd}::date::timestamp AT TIME ZONE 'UTC')
                GROUP BY g.account_id
              `,
        ),
      );
      active = grants.map((g) => ({ own: isTrue(g.own_wallet) || selfAccounts.has(g.account_id) }));
    } catch (error) {
      if (!isMissingSchemaError(error)) throw error;
      active = null;
    }
  }

  return buildWeeklyPro({
    payments: payments.map((p) => ({
      isOwnWallet: isTrue(p.is_own_wallet),
      ownKey: p.payment_key !== null && ownKeys.has(p.payment_key),
      amountAtomic: String(p.amount_atomic),
      payer: p.payer,
    })),
    active,
    usage4w: {
      external: usage?.external ?? "0",
      own: usage?.own ?? "0",
      externalWallets: intOf(usage?.external_wallets),
      ownWallets: intOf(usage?.own_wallets),
    },
    ownKey,
    sellerPlan: await loadSellerPlanWeek(db, weekStart, weekEnd),
  });
}

export async function loadKeylessCallerDaily(
  db: AppDb,
  weekStart: string,
  weekEnd: string,
  now: Date,
): Promise<KeylessCallerDailyPublic> {
  const present = await presentTables(db, CALLER_DAILY_TABLES);
  const missing = CALLER_DAILY_TABLES.filter((name) => !present.has(name));
  if (missing.length > 0) return { status: NOT_APPLIED, missing: [...missing] };

  const observed = rowsOf<{ observed_from: string | null }>(
    await db.execute(sql`SELECT min(day)::text AS observed_from FROM keyless_decision_caller_days`),
  )[0];
  const window = callerDailyWindow({
    weekStart,
    weekEnd,
    now,
    observedFrom: observed?.observed_from ?? null,
  });
  if (window.status === "collecting") {
    return {
      ...window,
      full_week_needs_utc_days: CALLER_DAILY_FULL_WEEK_DAYS,
      top10: null,
      rank: null,
      callers_at_least: null,
      note: KEYLESS_CALLER_DAILY_NOTE,
    };
  }
  const counts = rowsOf<{ calls: number | string }>(
    await db.execute(sql`
      SELECT calls FROM keyless_decision_caller_days
      WHERE day >= ${weekStart}::date AND day < ${weekEnd}::date
        AND day >= ${window.observed_from}::date
    `),
  );
  const summary = summarizeCallerDailyCounts(counts.map((r) => Number(r.calls)));
  return {
    ...window,
    full_week_needs_utc_days: CALLER_DAILY_FULL_WEEK_DAYS,
    top10: summary.top10,
    rank: summary.rank,
    callers_at_least: summary.callers_at_least,
    note: KEYLESS_CALLER_DAILY_NOTE,
  };
}

/**
 * 日の salt をプロセスの中で覚える（2026-12-22 費用の第2段 P3）。その日の salt は 1 回だけ作られ、日の中では変わらない
 * （前日より古い行を消すのは下の DELETE と purge-logs）。覚えるのはその日の 1 つだけ（日が替われば前日の値は捨てる）。
 * 古い salt の DELETE は、プロセスでその日の salt を初めて読むときだけ流す。
 */
let daySaltMemo = new SaltMemo(1);

/** 試験用: 表を消した後に、覚えた日の salt を捨てる。 */
export function __clearKeylessDaySaltMemoForTests(): void {
  daySaltMemo = new SaltMemo(1);
}

async function ensureDaySalt(db: AppDb, day: string): Promise<string | null> {
  const hit = daySaltMemo.get(db, day);
  if (hit) return hit;
  const salt = await ensureDaySaltFromDb(db, day);
  if (salt) daySaltMemo.set(db, day, salt);
  return salt;
}

async function ensureDaySaltFromDb(db: AppDb, day: string): Promise<string | null> {
  await db.execute(sql`DELETE FROM keyless_decision_day_salts WHERE day < ${day}::date`);
  const rows = rowsOf<{ salt: string }>(
    await db.execute(sql`SELECT salt FROM keyless_decision_day_salts WHERE day = ${day}::date`),
  );
  if (rows[0]?.salt) return rows[0].salt;
  const salt = randomBytes(32).toString("hex");
  await db.execute(sql`
    INSERT INTO keyless_decision_day_salts (day, salt)
    VALUES (${day}::date, ${salt})
    ON CONFLICT (day) DO NOTHING
  `);
  const again = rowsOf<{ salt: string }>(
    await db.execute(sql`SELECT salt FROM keyless_decision_day_salts WHERE day = ${day}::date`),
  );
  return again[0]?.salt ?? null;
}

/** IP はハッシュの材料だけに使い、表にもログにも残さない。空と unknown は数えない。 */
export async function recordKeylessDecisionCaller(ip: string, now: Date = new Date()): Promise<void> {
  if (!ip || ip === "unknown") return;
  const db = getDb();
  if (!db) return;
  try {
    const day = utcDay(now);
    const salt = await ensureDaySalt(db, day);
    if (!salt) return;
    const callerHash = keylessDecisionCallerHash(salt, ip);
    await db.execute(sql`
      INSERT INTO keyless_decision_caller_days (day, caller_hash, calls)
      VALUES (${day}::date, ${callerHash}, 1)
      ON CONFLICT (day, caller_hash)
      DO UPDATE SET calls = keyless_decision_caller_days.calls + 1
    `);
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    logAndSwallowSafe("keyless_decision_caller.record")(error);
  }
}
