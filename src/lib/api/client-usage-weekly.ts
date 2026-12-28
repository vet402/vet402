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
// 日の枠を超えた応答（client keyless_daily_limit。402 またはレール無しの 429）は keyless_calls に入れず、keyless_daily_limit_calls に出す。
// 2026-12-14: 同じ行を口（route）ごとにも keyless_daily_limit_by_route に出す。keyless_daily_limit_calls は今までどおり HTTP の
// 口だけの合計（MCP の isError は keyless_daily_limit_mcp_calls）。keyless_daily_limit_check は、呼び手の分布（keyless_caller_daily）で
// 1 日に上限を超えて 200 を受けた呼び手の日の数と、無料枠を使い切った呼び手の日の数を並べ、前者が後者を超えたら possible_gap。
// 分布は上限の外の MCP check_x402_seller も数えるので、前者には上限が数えない呼び出しが混ざる（欄の名前に _incl_uncapped）。possible_gap は見る理由で、穴の証明ではない。
// 返すのは client の決まった名前と件数・額だけ。鍵の id・持ち主・UA・IP は返さない。
//
// 少人数を伏せる（2026-12-07・/stats と同じ PUBLIC_USAGE_MIN_OWNERS = 3）:
//   鍵つき・初めて使われた鍵  client ごとに、その週の鍵の持ち主（/stats と同じ COALESCE(user_id, 鍵 id)、
//                            owner_relation=self を除く）が 3 未満なら両方 null・keyed_withheld=true。
//                            持ち主は「入口（api_key_entry）がその client の鍵で、その週に decision_usage_daily に
//                            行があるか、その週に初めて使われた鍵」で数える。client_usage_keyed_daily に鍵 id が
//                            無いので、鍵ごとの client はこれが今の表で取れる近似（applyWeeklyWithholding）。
//   有料                    client_usage_paid_daily に財布が無いので、件数 1〜2 を伏せる。加えて、その週の
//                            x402_overage_payments の自社以外の支払い財布が 3 未満なら、有料の行を全部伏せる。
//   合計                    伏せた client の分を withheld_combined にまとめ、まとめた分も同じ基準で判定する。
//                            まとめた分が伏せられたら合計（と paid_ledger の calls・額）も null にする（引き算で戻せない）。
//   鍵なしの件数は個人に結び付かないので伏せない。並び順も公開する値だけで決める。
// 新しい表（scripts/sql/2026-12-07-client-usage-keyed-paid.sql）が無い DB では not_applied を返す。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { rowsOf } from "@/lib/settlements/upsert";
import { addUtcWeeks, utcWeekStart } from "@/lib/api/keyless-week";
import {
  CRAWLER_CLIENT,
  KEYLESS_DAILY_LIMIT_CLIENT,
  KEYLESS_DAILY_LIMIT_REACHED_CLIENT,
  isKeylessLimitCounterClient,
  RATE_LIMITED_CLIENT,
  SELF_MONITOR_CLIENT,
  SITE_CLIENT,
} from "@/lib/api/client-usage";
import { isExcludedPublicClient } from "@/lib/api/client-usage-public-aggregate";
import { PUBLIC_USAGE_MIN_OWNERS } from "@/lib/api/decision-usage";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { PRO_KEYLESS_ROUTE } from "@/lib/billing/pro-keyless-plan";
import { PRO_USDC_ROUTE } from "@/lib/billing/pro-usdc-plan";
import { SELLER_PLAN_ROUTE } from "@/lib/billing/seller-plan-terms";
import { KEYLESS_DAILY_CHECK_LIMIT, KEYLESS_DAILY_MCP_LIMIT, keylessDailyEnabled } from "@/lib/keyless-daily/config";
import {
  loadKeylessCallerDaily,
  loadWeeklyPro,
  withholdCombinedUsdcWhenEitherPathWithheld,
  type KeylessCallerDailyPublic,
  type WeeklyPro,
} from "@/lib/api/weekly-pro-meter";

export const WEEKLY_USAGE_TABLES = ["client_usage_keyed_daily", "api_key_entry", "client_usage_paid_daily"] as const;
export const UNATTRIBUTED_CLIENT = "unattributed";
export const WEEKLY_EXCLUDED_CLIENTS = [SELF_MONITOR_CLIENT, CRAWLER_CLIENT, SITE_CLIENT, RATE_LIMITED_CLIENT] as const;

/** 公開の文。we/our/us・セミコロン・ダッシュを置かない。 */
export const WEEKLY_USAGE_NOTE =
  "Counts per client for one UTC week starting Monday. keyless_calls comes from client_usage_daily and keyed_calls from client_usage_keyed_daily, both counting only calls that got a 200 answer (any 2xx answer for keyed_calls). new_keys counts API keys whose first authenticated call fell in the week, under the client of the first keyed call recorded for that key (unattributed when none was recorded). paid_calls and paid_amount_atomic count calls paid over x402 or MPP that got an answer, in USDC base units with 6 decimals. Clients self-monitor, crawler, site and rate_limited and vet402's own monitors are left out. Client names are what callers send in their User-Agent, so they can be spoofed. No key id, owner, User-Agent or IP is returned. keyed_calls and new_keys are withheld as null for a client whose keys that week belong to fewer than 3 key owners. paid_calls and paid_amount_atomic are withheld for a client with 1 or 2 paid calls, and for every client when fewer than 3 wallets paid that week. Withheld figures are summed in withheld_combined, and a total that would reveal a withheld figure is withheld too. pro_usdc_30d counts one-time 49 USDC Pro purchases in that week from the payment ledger. purchases counts route pro:usdc-30d. from_keyless counts route pro:keyless-30d. Those purchases are not inside paid_ledger. purchases and amount_atomic are null when fewer than 3 wallets paid route pro:usdc-30d. from_keyless.purchases and from_keyless.amount_atomic are null when fewer than 3 wallets paid route pro:keyless-30d. purchases and from_keyless leave out wallets vet402 pays from and keys labeled self. When either of those counts is null, pro.external_new.usdc, pro.external_active.usdc and pro.revenue_atomic.usdc_external are suppressed_lt3. pro splits new and still-active Pro into buyers whose wallet vet402 pays from or whose key is labeled self, and other buyers, with USDC separate from card subscriptions. The USDC side of pro counts route pro:usdc-30d and route pro:keyless-30d together. revenue_4w_atomic leaves both routes out. Card subscriptions are not_applied until a subscription ledger exists. A missing payment ledger is not_applied, which is different from a count of 0. Fewer than 3 wallets on a Pro count, a Pro amount, or the four week usage total is suppressed_lt3, which is different from 0 and from not_applied. revenue_4w_atomic sums usage payments other than Pro purchases over the four UTC weeks ending with this week, in USDC base units, and leaves wallets vet402 pays from in revenue_4w_own_atomic. keyless_caller_daily is the per-UTC-day distribution of key-less check and decision calls. The caller is a sha256 of a salt plus the IP address. The salt is deleted when the UTC day changes. The IP address is not stored and callers cannot be tied across days. That distribution is not_applied when its table is absent. pro.seller_plan counts seller plan purchases for the week on route seller:plan-30d, split into external and own for new purchases, active hosts, and revenue. Revenue is the sum of the stored payment amounts. A missing seller plan table is not_applied. A count of 0 stays 0. Fewer than 3 wallets on one side is suppressed_lt3. Those purchases stay out of paid_ledger and out of revenue_4w_atomic.";

/** 伏せる基準（公開の応答にそのまま載せる）。 */
export const WEEKLY_PAID_MIN_CALLS = 3;
export const WEEKLY_PAID_MIN_WALLETS = 3;
export const WEEKLY_WITHHOLDING = {
  min_key_owners: PUBLIC_USAGE_MIN_OWNERS,
  min_paid_calls: WEEKLY_PAID_MIN_CALLS,
  min_paying_wallets: WEEKLY_PAID_MIN_WALLETS,
  rule: `keyed_calls and new_keys are null with keyed_withheld true when a client's keys that week belong to fewer than ${PUBLIC_USAGE_MIN_OWNERS} key owners. paid_calls and paid_amount_atomic are null with paid_withheld true when a client has 1 or 2 paid calls, or when fewer than ${WEEKLY_PAID_MIN_WALLETS} wallets paid that week. Key-less calls are shown in full.`,
} as const;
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
  // keyless_daily_limit は 200 の keyless_calls に混ぜない。excluded_clients の配列には足さない（既存の欄の値を変えない）。
  // 2026-12-13 の keyless_limit_ref_key・keyless_limit_paid_same_day も同じ（行を作らず、どの欄にも出さない）。
  return (
    (WEEKLY_EXCLUDED_CLIENTS as readonly string[]).includes(client) ||
    isKeylessLimitCounterClient(client) ||
    isExcludedPublicClient(client)
  );
}

export type WeeklyClientRow = {
  client: string;
  keyless_calls: number;
  keyed_calls: number;
  new_keys: number;
  paid_calls: number;
  paid_amount_atomic: string;
};

/** 公開の 1 行。伏せた値は null で、keyed_withheld / paid_withheld が true（/stats の calls_withheld と同じ表し方）。 */
export type PublicWeeklyFigures = {
  keyless_calls: number;
  keyed_calls: number | null;
  new_keys: number | null;
  keyed_withheld: boolean;
  paid_calls: number | null;
  paid_amount_atomic: string | null;
  paid_withheld: boolean;
};
export type PublicWeeklyClientRow = { client: string } & PublicWeeklyFigures;
export type WeeklyCombined = Omit<PublicWeeklyFigures, "keyless_calls"> & { clients: number };

export type WeeklyUsage = {
  week_start: string;
  week_end: string;
  closed: boolean;
  as_of: string;
  clients: PublicWeeklyClientRow[];
  /** 伏せた client の分の合計。これも同じ基準で伏せる。 */
  withheld_combined: WeeklyCombined;
  totals: PublicWeeklyFigures;
  /** x402_overage_payments の週の合計（client は無い。自社の財布からの支払いは own_wallet_calls）。表が無ければ null。
   *  有料の合計が伏せられた週は calls・amount_atomic も null（withheld=true）。 */
  paid_ledger: { calls: number | null; own_wallet_calls: number; amount_atomic: string | null; withheld: boolean } | null;
  /** x402_overage_payments rows for Pro in the week. null when the ledger table is absent.
   *  purchases is the keyed route. from_keyless is the keyless route. */
  pro_usdc_30d: {
    purchases: number | null;
    amount_atomic: string | null;
    withheld: boolean;
    from_keyless: { purchases: number | null; amount_atomic: string | null; withheld: boolean };
  } | null;
  withholding: typeof WEEKLY_WITHHOLDING;
  excluded_clients: string[];
  note: string;
  /** 日の枠を超えた件数（HTTP 402、またはレールが無いときの HTTP 429）。keyless_calls には入れない。HTTP の口だけの合計。 */
  keyless_daily_limit_calls: number;
  /** 同じ行を口ごとに（2026-12-14）。HTTP の口と MCP の道具（mcp:<道具>・mcp:other_tool）の両方。行が無い口は出さない（0）。 */
  keyless_daily_limit_by_route: Record<string, number>;
  /** MCP の道具が日の上限で isError を返した件数（keyless_daily_limit_calls には入れない）。 */
  keyless_daily_limit_mcp_calls: number;
  /** 呼び手の分布と上限の食い違い（2026-12-14）。null は取れない（0 ではない）。 */
  keyless_daily_limit_check: KeylessDailyLimitCheck;
  /** その週の Pro。USDC と Stripe を分け、自社の財布・自社の鍵を外部から外す。表が無いレールは not_applied。 */
  pro: WeeklyPro;
  /** 鍵なしの判定の、UTC 日ごとの呼び手回数の分布。IP は返さない。表が無いときは not_applied。 */
  keyless_caller_daily: KeylessCallerDailyPublic;
};

/**
 * 上限が効いていれば、分布で 1 日に上限を超えて 200 を受けた呼び手の日は、どれも無料枠を使い切った呼び手の日でもある
 * （分布の口は上限の口に含まれ、どちらも同じ IP で分ける）。だから over_limit が used_up を超えたら上限に穴がある。
 * 逆向き（used_up が多い）は普通: 上限は 400 と自社の監視も数え、分布は数えない。
 * ただし分布は MCP の check_x402_seller（上限の外）も数えるので、over_limit が多いのはその道具のことがある。
 */
export type KeylessDailyLimitCheck = {
  status: "ok" | "cap_off" | "not_comparable";
  limit: number;
  /** keyless_caller_daily の呼び手の日のうち、200 の数が limit を超えたもの。分布が not_applied か collecting なら null。 */
  caller_days_over_limit_incl_uncapped: number | null;
  /** 無料枠を使い切った（limit 回目を数えた）呼び手の日。上限が止まっている・記録の前の週は null。 */
  caller_days_used_up: number | null;
  /** caller_days_used_up の記録の始まり（最初の行の UTC 日）。無ければ null。 */
  used_up_observed_from: string | null;
  /** caller_days_over_limit_incl_uncapped > caller_days_used_up のとき true。見る理由で、穴の証明ではない。どちらかが null なら null。 */
  possible_gap: boolean | null;
  /**
   * 2026-12-14（特命A）: 分布の UTC 日ごとの、1 つの呼び手の最多回数（200 の数）。上位の数だけで、呼び手のハッシュも IP も出さない。
   * 古い日から。分布が not_applied か collecting なら null。
   */
  caller_max_by_day: { day: string; max_calls: number }[] | null;
  /** その週で、1 つの呼び手が limit を超えた UTC 日の数。null は取れない（0 ではない）。 */
  days_with_caller_over_limit_incl_uncapped: number | null;
  note: string;
};

/** 呼び手の分布は 2 つの枠を分けずに数える。2 つの上限の合計を超えた呼び手は、必ずどちらかの枠を使い切っている。 */
const BOTH_DAILY_LIMITS = KEYLESS_DAILY_CHECK_LIMIT + KEYLESS_DAILY_MCP_LIMIT;

export const KEYLESS_DAILY_LIMIT_CHECK_NOTE =
  "caller_days_over_limit_incl_uncapped counts caller-days in keyless_caller_daily with more than limit answers of 200. limit is the sum of the two daily caps: 1,000 on /api/v1/check and the decision routes, and 100 on the /check page and the MCP tools. caller_days_used_up counts caller-days that used the last free call of a cap, once for each cap. The caps count every key-less call on their routes and the distribution counts 200 answers, but the distribution also counts the MCP tool check_x402_seller, which is outside both caps, so caller_days_over_limit_incl_uncapped, caller_max_by_day and days_with_caller_over_limit_incl_uncapped include calls the caps do not count. possible_gap is true when caller_days_over_limit_incl_uncapped goes above caller_days_used_up: a reason to look, not proof of a gap in a cap. caller_max_by_day gives, for each UTC day of the week in the distribution, the highest count of 200 answers from one caller, without the caller hash or the IP address. days_with_caller_over_limit_incl_uncapped counts the UTC days on which one caller went above limit. null means the figure could not be read, which is different from 0. cap_off means the daily cap is not enforced. not_comparable means one of the two figures is null.";

/** 2 つの数から食い違いの欄を作る。純粋関数。 */
export function buildKeylessDailyLimitCheck(input: {
  capOn: boolean;
  overLimit: number | null;
  usedUp: number | null;
  usedUpFrom: string | null;
  maxByDay?: { day: string; max_calls: number }[] | null;
}): KeylessDailyLimitCheck {
  const maxByDay = input.maxByDay ?? null;
  const usedUp = input.capOn ? input.usedUp : null;
  const comparable = input.overLimit !== null && usedUp !== null;
  return {
    status: !input.capOn ? "cap_off" : comparable ? "ok" : "not_comparable",
    limit: BOTH_DAILY_LIMITS,
    caller_days_over_limit_incl_uncapped: input.overLimit,
    caller_days_used_up: usedUp,
    used_up_observed_from: input.usedUpFrom,
    possible_gap: comparable ? input.overLimit! > usedUp! : null,
    caller_max_by_day: maxByDay,
    days_with_caller_over_limit_incl_uncapped: maxByDay === null ? null : maxByDay.filter((d) => d.max_calls > BOTH_DAILY_LIMITS).length,
    note: KEYLESS_DAILY_LIMIT_CHECK_NOTE,
  };
}

/** keyless_daily_limit の行を口ごとに。HTTP の口の合計と MCP の合計も返す。純粋関数。 */
export function splitKeylessDailyLimitRows(rows: readonly { route: string; n: number | string }[]): {
  byRoute: Record<string, number>;
  http: number;
  mcp: number;
} {
  const byRoute: Record<string, number> = {};
  let http = 0;
  let mcp = 0;
  for (const r of rows) {
    const n = intOf(r.n);
    if (n <= 0 || typeof r.route !== "string") continue;
    byRoute[r.route] = (byRoute[r.route] ?? 0) + n;
    if (r.route.startsWith("mcp:")) mcp += n;
    else http += n;
  }
  return { byRoute, http, mcp };
}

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

/**
 * 少人数を伏せる。純粋関数。
 * owners: client → その週の鍵の持ち主の集合（入口の client で寄せた近似）。無い client は 0 人として伏せる。
 * payingWallets: その週の自社以外の支払い財布の数。数えられないときは null（件数の基準だけで判定する）。
 */
export function applyWeeklyWithholding(
  clients: readonly WeeklyClientRow[],
  owners: ReadonlyMap<string, ReadonlySet<string>>,
  payingWallets: number | null,
): { clients: PublicWeeklyClientRow[]; withheld_combined: WeeklyCombined; totals: PublicWeeklyFigures } {
  const paidBlocked = (calls: number) =>
    calls > 0 && (calls < WEEKLY_PAID_MIN_CALLS || (payingWallets !== null && payingWallets < WEEKLY_PAID_MIN_WALLETS));
  const combinedOwners = new Set<string>();
  let cKeyed = 0;
  let cNew = 0;
  let cPaid = 0;
  let cAmount = BigInt(0);
  let cClients = 0;
  let vKeyless = 0;
  let vKeyed = 0;
  let vNew = 0;
  let vPaid = 0;
  let vAmount = BigInt(0);
  const out: PublicWeeklyClientRow[] = clients.map((c) => {
    const set = owners.get(c.client);
    const keyedWithheld = c.keyed_calls + c.new_keys > 0 && (set?.size ?? 0) < PUBLIC_USAGE_MIN_OWNERS;
    const paidWithheld = paidBlocked(c.paid_calls);
    vKeyless += c.keyless_calls;
    if (keyedWithheld) {
      cKeyed += c.keyed_calls;
      cNew += c.new_keys;
      for (const o of set ?? []) combinedOwners.add(o);
    } else {
      vKeyed += c.keyed_calls;
      vNew += c.new_keys;
    }
    if (paidWithheld) {
      cPaid += c.paid_calls;
      cAmount += BigInt(c.paid_amount_atomic);
    } else {
      vPaid += c.paid_calls;
      vAmount += BigInt(c.paid_amount_atomic);
    }
    if (keyedWithheld || paidWithheld) cClients += 1;
    return {
      client: c.client,
      keyless_calls: c.keyless_calls,
      keyed_calls: keyedWithheld ? null : c.keyed_calls,
      new_keys: keyedWithheld ? null : c.new_keys,
      keyed_withheld: keyedWithheld,
      paid_calls: paidWithheld ? null : c.paid_calls,
      paid_amount_atomic: paidWithheld ? null : c.paid_amount_atomic,
      paid_withheld: paidWithheld,
    };
  });
  // 伏せた値に引き算で戻れる手がかりを残さない: 並びは公開する値だけ（伏せた値は -1）で決める。
  const v = (n: number | null) => (n === null ? -1 : n);
  out.sort(
    (a, b) =>
      v(b.paid_calls) - v(a.paid_calls) ||
      v(b.new_keys) - v(a.new_keys) ||
      v(b.keyed_calls) - v(a.keyed_calls) ||
      b.keyless_calls - a.keyless_calls ||
      a.client.localeCompare(b.client),
  );
  const combinedKeyedWithheld = cKeyed + cNew > 0 && combinedOwners.size < PUBLIC_USAGE_MIN_OWNERS;
  const combinedPaidWithheld = paidBlocked(cPaid);
  return {
    clients: out,
    withheld_combined: {
      clients: cClients,
      keyed_calls: combinedKeyedWithheld ? null : cKeyed,
      new_keys: combinedKeyedWithheld ? null : cNew,
      keyed_withheld: combinedKeyedWithheld,
      paid_calls: combinedPaidWithheld ? null : cPaid,
      paid_amount_atomic: combinedPaidWithheld ? null : cAmount.toString(),
      paid_withheld: combinedPaidWithheld,
    },
    totals: {
      keyless_calls: vKeyless,
      keyed_calls: combinedKeyedWithheld ? null : vKeyed + cKeyed,
      new_keys: combinedKeyedWithheld ? null : vNew + cNew,
      keyed_withheld: combinedKeyedWithheld,
      paid_calls: combinedPaidWithheld ? null : vPaid + cPaid,
      paid_amount_atomic: combinedPaidWithheld ? null : (vAmount + cAmount).toString(),
      paid_withheld: combinedPaidWithheld,
    },
  };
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

/** pro の合算と同じく、self の鍵を結べるときだけ経路別からも外す。表が無いときは外さない。 */
async function proSelfKeyJoinReady(db: AppDb): Promise<boolean> {
  if ((await missingTables(db, ["pro_usdc_grants", "api_keys"])).length > 0) return false;
  const rows = rowsOf<{ n: number }>(
    await db.execute(sql`
      SELECT 1::int AS n FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'x402_overage_payments' AND column_name = 'payment_key'
      LIMIT 1
    `),
  );
  return rows.length > 0;
}

async function loadProUsdcWeek(
  db: AppDb,
  start: string,
  end: string,
): Promise<WeeklyUsage["pro_usdc_30d"]> {
  if ((await missingTables(db, ["x402_overage_payments"])).length > 0) return null;
  const excludeSelf = await proSelfKeyJoinReady(db);
  const selfExclusion = excludeSelf
    ? sql`AND NOT EXISTS (
        SELECT 1 FROM pro_usdc_grants g
        JOIN api_keys k ON k.user_id = g.account_id
        WHERE k.owner_relation = 'self' AND g.payment_key = x402_overage_payments.payment_key
      )`
    : sql``;
  const row = rowsOf<{
    purchases: number | string;
    amount: string | null;
    wallets: number | string;
    keyless_purchases: number | string;
    keyless_amount: string | null;
    keyless_wallets: number | string;
  }>(
    await db.execute(sql`
      SELECT count(*) FILTER (WHERE route = ${PRO_USDC_ROUTE} AND NOT is_own_wallet)::bigint AS purchases,
             COALESCE(sum(amount_atomic::numeric) FILTER (WHERE route = ${PRO_USDC_ROUTE} AND NOT is_own_wallet), 0)::text AS amount,
             count(DISTINCT lower(payer)) FILTER (WHERE route = ${PRO_USDC_ROUTE} AND NOT is_own_wallet AND payer IS NOT NULL)::bigint AS wallets,
             count(*) FILTER (WHERE route = ${PRO_KEYLESS_ROUTE} AND NOT is_own_wallet)::bigint AS keyless_purchases,
             COALESCE(sum(amount_atomic::numeric) FILTER (WHERE route = ${PRO_KEYLESS_ROUTE} AND NOT is_own_wallet), 0)::text AS keyless_amount,
             count(DISTINCT lower(payer)) FILTER (WHERE route = ${PRO_KEYLESS_ROUTE} AND NOT is_own_wallet AND payer IS NOT NULL)::bigint AS keyless_wallets
      FROM x402_overage_payments
      WHERE route IN (${PRO_USDC_ROUTE}, ${PRO_KEYLESS_ROUTE})
        AND settled_at >= (${start}::date::timestamp AT TIME ZONE 'UTC')
        AND settled_at < (${end}::date::timestamp AT TIME ZONE 'UTC')
        ${selfExclusion}
    `),
  )[0];
  const purchases = intOf(row?.purchases);
  const wallets = intOf(row?.wallets);
  const withheld = purchases > 0 && wallets < WEEKLY_PAID_MIN_WALLETS;
  const keylessPurchases = intOf(row?.keyless_purchases);
  const keylessWallets = intOf(row?.keyless_wallets);
  const keylessWithheld = keylessPurchases > 0 && keylessWallets < WEEKLY_PAID_MIN_WALLETS;
  return {
    purchases: withheld ? null : purchases,
    amount_atomic: withheld ? null : atomicOf(row?.amount).toString(),
    withheld,
    from_keyless: {
      purchases: keylessWithheld ? null : keylessPurchases,
      amount_atomic: keylessWithheld ? null : atomicOf(row?.keyless_amount).toString(),
      withheld: keylessWithheld,
    },
  };
}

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

  // 伏せる判定に使う持ち主（client ごと）。返さない。読めなければ空（全部伏せる側に倒す）。
  const owners = new Map<string, Set<string>>();
  try {
    const pairs = rowsOf<{ client: string; owner: string }>(
      await db.execute(sql`
        SELECT DISTINCT client, owner FROM (
          SELECT e.client, COALESCE(k.user_id::text, k.id::text) AS owner
          FROM api_key_entry e
          JOIN api_keys k ON k.id = e.api_key_id
          WHERE k.owner_relation IS DISTINCT FROM 'self'
            AND (
              EXISTS (SELECT 1 FROM decision_usage_daily du
                      WHERE du.api_key_id = e.api_key_id AND du.count > 0
                        AND du.day >= ${start}::date AND du.day < ${end}::date)
              OR ((k.first_used_at AT TIME ZONE 'UTC')::date >= ${start}::date AND (k.first_used_at AT TIME ZONE 'UTC')::date < ${end}::date)
              OR (e.first_day >= ${start}::date AND e.first_day < ${end}::date)
            )
          UNION ALL
          SELECT ${UNATTRIBUTED_CLIENT}::text AS client, COALESCE(k.user_id::text, k.id::text) AS owner
          FROM api_keys k
          WHERE k.owner_relation IS DISTINCT FROM 'self'
            AND (k.first_used_at AT TIME ZONE 'UTC')::date >= ${start}::date
            AND (k.first_used_at AT TIME ZONE 'UTC')::date < ${end}::date
            AND NOT EXISTS (SELECT 1 FROM api_key_entry e WHERE e.api_key_id = k.id)
        ) AS o
      `),
    );
    for (const p of pairs) {
      const set = owners.get(p.client) ?? new Set<string>();
      set.add(String(p.owner));
      owners.set(p.client, set);
    }
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }

  let ledgerRow: { calls: number; own: number; amount: string; wallets: number } | null = null;
  if ((await missingTables(db, ["x402_overage_payments"])).length === 0) {
    const row = rowsOf<{ calls: number | string; own: number | string; amount: string | null; wallets: number | string }>(
      await db.execute(sql`
        SELECT count(*)::bigint AS calls,
               count(*) FILTER (WHERE is_own_wallet)::bigint AS own,
               COALESCE(sum(amount_atomic::numeric), 0)::text AS amount,
               count(DISTINCT lower(payer)) FILTER (WHERE NOT is_own_wallet AND payer IS NOT NULL)::bigint AS wallets
        FROM x402_overage_payments
        WHERE settled_at >= (${start}::date::timestamp AT TIME ZONE 'UTC') AND settled_at < (${end}::date::timestamp AT TIME ZONE 'UTC')
          AND route IS DISTINCT FROM ${PRO_USDC_ROUTE}
          AND route IS DISTINCT FROM ${PRO_KEYLESS_ROUTE}
          AND route IS DISTINCT FROM ${SELLER_PLAN_ROUTE}
      `),
    )[0];
    ledgerRow = {
      calls: intOf(row?.calls),
      own: intOf(row?.own),
      amount: atomicOf(row?.amount).toString(),
      wallets: intOf(row?.wallets),
    };
  }

  // 2026-12-14: 日の上限の行を口ごとに。keyless_daily_limit_calls は HTTP の口だけ（MCP の行が入る前と同じ意味）。
  const limitRows = rowsOf<{ route: string; n: number | string }>(
    await db.execute(sql`
      SELECT route, sum(count)::bigint AS n FROM client_usage_daily
      WHERE client = ${KEYLESS_DAILY_LIMIT_CLIENT} AND day >= ${start}::date AND day < ${end}::date
      GROUP BY route
    `),
  );
  const limitSplit = splitKeylessDailyLimitRows(limitRows);
  const callerDaily = await loadKeylessCallerDaily(db, start, end, now);
  const raw = buildWeeklyClients({ keyless, keyed, newKeys, paid });
  const pub = applyWeeklyWithholding(raw.clients, owners, ledgerRow ? ledgerRow.wallets : null);
  const proUsdc = await loadProUsdcWeek(db, start, end);
  const pro = withholdCombinedUsdcWhenEitherPathWithheld(await loadWeeklyPro(db, start, end), proUsdc);
  // 有料の合計を伏せた週は、帳簿の合計からも戻せないように calls・額を伏せる。
  // 自社以外の財布が 1〜2 の週も、帳簿の合計はその財布の使い方になるので伏せる。
  const ledgerWithheld =
    ledgerRow !== null &&
    (pub.totals.paid_withheld || (ledgerRow.calls - ledgerRow.own > 0 && ledgerRow.wallets < WEEKLY_PAID_MIN_WALLETS));
  const paidLedger: WeeklyUsage["paid_ledger"] = ledgerRow
    ? {
        calls: ledgerWithheld ? null : ledgerRow.calls,
        own_wallet_calls: ledgerRow.own,
        amount_atomic: ledgerWithheld ? null : ledgerRow.amount,
        withheld: ledgerWithheld,
      }
    : null;
  return {
    week_start: start,
    week_end: end,
    closed: now.toISOString().slice(0, 10) >= end,
    as_of: now.toISOString(),
    clients: pub.clients,
    withheld_combined: pub.withheld_combined,
    totals: pub.totals,
    paid_ledger: paidLedger,
    pro_usdc_30d: proUsdc,
    withholding: WEEKLY_WITHHOLDING,
    excluded_clients: [...WEEKLY_EXCLUDED_CLIENTS],
    note: WEEKLY_USAGE_NOTE,
    keyless_daily_limit_calls: limitSplit.http,
    keyless_daily_limit_by_route: limitSplit.byRoute,
    keyless_daily_limit_mcp_calls: limitSplit.mcp,
    keyless_daily_limit_check: await loadKeylessDailyLimitCheck(db, start, end, callerDaily),
    pro,
    keyless_caller_daily: callerDaily,
  };
}

/** 食い違いの欄の 2 つの数を読む。表が無い・分布が集め始めていない・記録の前の週は null（0 にしない）。 */
async function loadKeylessDailyLimitCheck(
  db: AppDb,
  start: string,
  end: string,
  callerDaily: KeylessCallerDailyPublic,
): Promise<KeylessDailyLimitCheck> {
  let overLimit: number | null = null;
  let maxByDay: { day: string; max_calls: number }[] | null = null;
  if ((callerDaily.status === "partial" || callerDaily.status === "ready") && callerDaily.observed_from) {
    try {
      // 日ごとの最多だけを読む（呼び手のハッシュは選ばない）。
      maxByDay = rowsOf<{ day: string; max_calls: number | string }>(
        await db.execute(sql`
          SELECT day::text AS day, max(calls)::bigint AS max_calls FROM keyless_decision_caller_days
          WHERE day >= ${start}::date AND day < ${end}::date
            AND day >= ${callerDaily.observed_from}::date
          GROUP BY day ORDER BY day
        `),
      ).map((r) => ({ day: r.day, max_calls: intOf(r.max_calls) }));
      const row = rowsOf<{ n: number | string }>(
        await db.execute(sql`
          SELECT count(*)::bigint AS n FROM keyless_decision_caller_days
          WHERE day >= ${start}::date AND day < ${end}::date
            AND day >= ${callerDaily.observed_from}::date
            AND calls > ${BOTH_DAILY_LIMITS}
        `),
      )[0];
      overLimit = intOf(row?.n);
    } catch (error) {
      if (!isMissingSchemaError(error)) throw error;
      overLimit = null;
      maxByDay = null;
    }
  }
  let usedUp: number | null = null;
  const fromRow = rowsOf<{ first_day: string | null }>(
    await db.execute(sql`
      SELECT min(day)::text AS first_day FROM client_usage_daily WHERE client = ${KEYLESS_DAILY_LIMIT_REACHED_CLIENT}
    `),
  )[0];
  const usedUpFrom = fromRow?.first_day ?? null;
  // 記録が始まる前の週（最初の行が週の終わり以後）は取れない。週の途中から始まった週は、始まった日からの数。
  if (usedUpFrom !== null && usedUpFrom < end) {
    const row = rowsOf<{ n: number | string }>(
      await db.execute(sql`
        SELECT COALESCE(sum(count), 0)::bigint AS n FROM client_usage_daily
        WHERE client = ${KEYLESS_DAILY_LIMIT_REACHED_CLIENT} AND day >= ${start}::date AND day < ${end}::date
      `),
    )[0];
    usedUp = intOf(row?.n);
  }
  return buildKeylessDailyLimitCheck({ capOn: keylessDailyEnabled(), overLimit, usedUp, usedUpFrom, maxByDay });
}
