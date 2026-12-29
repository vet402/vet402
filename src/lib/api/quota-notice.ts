// ============================================================
// 無料の鍵が月の枠に近づいた・当たったときに、Pro（USDC・30 日）への道を機械が読める形で示す（2026-12-16 特命の発注）。
//
// - 値は決済の経路の定数（pro-usdc-plan.ts）と枠の定数（plans.ts）から引く。ここで値を書かない。決済の経路は変えない。
// - 80% の通知は、月の枠（owner_usage）がその回で 80% をまたいだときに 1 回だけ出す。
//   100% の通知は、その月の最初の上限の 429。どちらも口座・月・段ごとに 1 回だけの印を quota_notices に残す
//   （週次の Pro の集計が、通知から 30 日以内の Pro の購入を数える）。表が無い間は ip_rate_limits の桶（上限 1・40 日）
//   で 1 回だけを持つ（limit-ref.ts の使用済みの印と同じ型）。印が取れない（DB 不通）ときは出さない方へ倒れる。
// - 自社の鍵（api_keys.owner_relation = 'self'）には出さない。無料（plan=free）以外にも出さない。
// - 応答への載せ方: ヘッダは withRateLimitHeaders と withKeyedUsage、JSON の欄は withKeyedUsage（2xx の JSON の最上位）。
//   本文に署名（Vet402-Signature）がある応答は本文を変えず、ヘッダだけ。
// - 枠を返金して閾値の下へ戻ったら、80% の印も戻す（guard.refundRateLimitUnits）。
// ============================================================
import { BILLING_PLANS, billingPlanIdFromAuth } from "@/lib/billing/plans";
import {
  PRO_USDC_NETWORK,
  PRO_USDC_PATH,
  PRO_USDC_PERIOD_DAYS,
  PRO_USDC_PRICE_ATOMIC,
} from "@/lib/billing/pro-usdc-plan";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL, keylessDailyEnabled } from "@/lib/keyless-daily/config";
import { SITE_URL } from "@/lib/site-url";

export type QuotaRef = "quota80" | "quota100";

/** 80% の通知を出す割合。3,000 回なら 2,400 回目。 */
export const QUOTA_NOTICE_RATIO = 0.8;
/** 応答ヘッダの名前。値は QuotaRef。 */
export const QUOTA_NOTICE_HEADER = "X-Vet402-Quota-Notice";
/** Pro の入口（ref つき）を載せるヘッダ。 */
export const QUOTA_NOTICE_PRO_URL_HEADER = "X-Vet402-Pro-Url";
/** 1 回だけの印の桶の窓。月（最長 31 日）より長く持つ。桶の名前に月を入れるので、次の月は別の桶。 */
export const QUOTA_NOTICE_MARK_WINDOW_MS = 40 * 86_400_000;

export type ProOffer = {
  pay_url: string;
  method: "POST";
  price_usdc: string;
  price_atomic: string;
  network: string;
  period_days: number;
  monthly_limit: number;
  ref: QuotaRef;
};

function usdcWhole(atomic: string): string {
  const n = BigInt(atomic);
  const unit = BigInt(1_000_000);
  const whole = n / unit;
  const frac = n % unit;
  if (frac === BigInt(0)) return whole.toString();
  return `${whole}.${frac.toString().padStart(6, "0").replace(/0+$/, "")}`;
}

/** 支払いの入口（POST）。ref で 80% と 100% のどちらから来たかを分ける。 */
export function proPayUrl(ref: QuotaRef): string {
  return `${SITE_URL}${PRO_USDC_PATH}?ref=${ref}`;
}

/** Pro の中身。決済の経路の定数と枠の定数から引く（本番の Pro と 1 か所で一致させる）。 */
export function proOffer(ref: QuotaRef): ProOffer {
  return {
    pay_url: proPayUrl(ref),
    method: "POST",
    price_usdc: usdcWhole(PRO_USDC_PRICE_ATOMIC),
    price_atomic: PRO_USDC_PRICE_ATOMIC,
    network: PRO_USDC_NETWORK,
    period_days: PRO_USDC_PERIOD_DAYS,
    monthly_limit: BILLING_PLANS.pro.monthlyLimit,
    ref,
  };
}

export function quotaNoticeThreshold(limit: number): number {
  return Math.ceil(limit * QUOTA_NOTICE_RATIO);
}

/** この回（units 単位）で、使用量が閾値をまたいだか。 */
export function crossesQuotaNoticeThreshold(usage: number, units: number, limit: number): boolean {
  const t = quotaNoticeThreshold(limit);
  return usage >= t && usage - units < t;
}

export type QuotaNotice = {
  level: "quota80";
  used: number;
  limit: number;
  message: string;
  pro: ProOffer;
};

/**
 * prepaidRemaining: 前払いの残り。0 なら上限で 429 になると書く。1 以上なら前払いから引かれると書く。
 * null（分からない）なら上限の後の文を書かない（事実でないことを書かない）。
 */
export function quota80Notice(used: number, limit: number, prepaidRemaining: number | null = 0): QuotaNotice {
  const pro = proOffer("quota80");
  const u = used.toLocaleString("en-US");
  const l = limit.toLocaleString("en-US");
  // Free の decision には口座ごとの日の無料分がある。月の枠が尽きても翌日また通るので「全部 429」とは書かない。
  const daily = keylessDailyEnabled();
  const calls = daily ? "calls that spend units" : "calls";
  const freeDaily = daily
    ? `On the Free plan, the first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} decision calls per account each UTC day stay free. `
    : "";
  const after =
    prepaidRemaining === null
      ? ""
      : prepaidRemaining > 0
        ? `At ${l}, ${calls} draw on the ${prepaidRemaining.toLocaleString("en-US")} prepaid lookups left, then return 429 until the month resets. `
        : `At ${l}, ${calls} return 429 until the month resets. `;
  return {
    level: "quota80",
    used,
    limit,
    message:
      `This account has reached 80% of its monthly quota (${u} of ${l} calls used). ${after}${freeDaily}` +
      `Pro is ${pro.price_usdc} USDC on Base for ${pro.period_days} days, ${pro.monthly_limit.toLocaleString("en-US")} calls, ` +
      `no card and no renewal: POST ${PRO_USDC_PATH} with this key (see /pricing).`,
    pro,
  };
}

/** 無料の鍵だけ。月の枠の 429 に足す欄。 */
export function quotaExceededProFields(plan: string): { pro: ProOffer } | Record<string, never> {
  return plan === "free" ? { pro: proOffer("quota100") } : {};
}

/** ダッシュボードの欄。今月の使用量が 80% 以上の無料の鍵（self を除く）。 */
export function dashboardQuotaNotice(input: {
  plan: string;
  used: number;
  limit: number;
  ownerRelation: string | null | undefined;
  prepaidRemaining: number | null;
}): QuotaNotice | null {
  if (input.plan !== "free" || input.ownerRelation === "self") return null;
  if (input.used < quotaNoticeThreshold(input.limit)) return null;
  return quota80Notice(input.used, input.limit, input.prepaidRemaining);
}

// ---- 応答へ載せる印（要求ごと・結果ごと）----
const byResult = new WeakMap<object, QuotaNotice>();
/** 要求 → 通知を結んだ結果。返金で通知を外したら（clearQuotaNotice）本文にも載らない。 */
const byRequest = new WeakMap<object, object>();

export function setQuotaNotice(rateLimit: object, notice: QuotaNotice, request?: object | null): void {
  byResult.set(rateLimit, notice);
  if (request) byRequest.set(request, rateLimit);
}

export function quotaNoticeForResult(rateLimit: object): QuotaNotice | undefined {
  return byResult.get(rateLimit);
}

export function quotaNoticeForRequest(request: object): QuotaNotice | undefined {
  const result = byRequest.get(request);
  return result ? byResult.get(result) : undefined;
}

export function quota100NoticeHeaders(): Record<string, string> {
  return { [QUOTA_NOTICE_HEADER]: "quota100", [QUOTA_NOTICE_PRO_URL_HEADER]: proPayUrl("quota100") };
}

export function quotaNoticeHeaders(notice: QuotaNotice | undefined): Record<string, string> {
  if (!notice) return {};
  return { [QUOTA_NOTICE_HEADER]: notice.level, [QUOTA_NOTICE_PRO_URL_HEADER]: notice.pro.pay_url };
}

/** 2xx の JSON（最上位がオブジェクト）に quota_notice を足し、ヘッダを付ける。それ以外は触らない。例外は外へ出さない。 */
export async function withQuotaNoticeBody<R extends Response>(request: object, res: R): Promise<R> {
  const notice = quotaNoticeForRequest(request);
  if (!notice) return res;
  try {
    for (const [k, v] of Object.entries(quotaNoticeHeaders(notice))) res.headers.set(k, v);
    if (res.status < 200 || res.status >= 300) return res;
    // 本文に署名（Vet402-Signature）が掛かった応答は本文を変えない（署名が合わなくなる）。ヘッダだけで知らせる。
    if (res.headers.has("Vet402-Signature")) return res;
    if (!(res.headers.get("content-type") ?? "").includes("application/json")) return res;
    const body: unknown = await res.clone().json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return res;
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    const out = new Response(JSON.stringify({ ...(body as Record<string, unknown>), quota_notice: notice }), {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
    return out as R;
  } catch {
    return res;
  }
}

/** 表が無い間の 1 回だけの印の桶の名前。ipBucketKey は 2 つ目の ":" 以降を IP として丸めるので、":" は 1 つだけにする。 */
export function quotaMarkKey(level: QuotaRef, userId: string, period: string): string {
  return `quota-notice-${level === "quota80" ? "80" : "100"}:${userId}_${period}`;
}

export type ClaimDeps = {
  loadKey: (apiKeyId: string) => Promise<{ userId: string | null; ownerRelation: string | null } | null>;
  /** 口座・月・段の印を 1 回だけ取る。取れたら true。 */
  markOnce: (level: QuotaRef, accountId: string, period: string) => Promise<boolean>;
  /** 取った印を戻す（枠を返金して閾値の下へ戻ったとき）。 */
  releaseMark: (level: QuotaRef, accountId: string, period: string) => Promise<void>;
  /** 前払いの残り。分からなければ null。 */
  prepaidRemaining: (accountId: string) => Promise<number | null>;
  period: () => string;
};

export type QuotaMark = { level: QuotaRef; accountId: string; period: string };
const markOf = new WeakMap<object, QuotaMark>();

/** この通知が取った印。返金で戻すときに使う。 */
export function quotaNoticeMark(notice: object): QuotaMark | undefined {
  return markOf.get(notice);
}

/** 結果に結んだ通知を外す（ヘッダを付けない）。 */
export function clearQuotaNotice(rateLimit: object): void {
  byResult.delete(rateLimit);
}

/**
 * プロセス内の記憶: 鍵・月・段ごとに「もう決まった」（印を取った・印が既にあった・self だった）。
 * 決まった後の 429 は、鍵の読み取りも INSERT もしない（DB の往復を足さない）。
 * インスタンスが替われば 1 回だけ読み直す（INSERT が衝突して決まる）。大きくなりすぎたら丸ごと捨てる。
 */
const decided = new Set<string>();
const DECIDED_MAX = 50_000;

function memoKey(level: QuotaRef, apiKeyId: string, period: string): string {
  return `${level}|${apiKeyId}|${period}`;
}

/** 返金で印を戻したとき、その鍵の記憶も消す（次にまたいだ回で出す）。 */
export function forgetQuotaNoticeMemo(level: QuotaRef, apiKeyId: string, period: string): void {
  decided.delete(memoKey(level, apiKeyId, period));
}

/** 試験だけが使う（別のインスタンスを模す）。 */
export function __resetQuotaNoticeMemoForTest(): void {
  decided.clear();
}

async function claimOnce(level: QuotaRef, apiKeyId: string, deps: ClaimDeps): Promise<QuotaMark | null> {
  const period = deps.period();
  const memo = memoKey(level, apiKeyId, period);
  if (decided.has(memo)) return null;
  const key = await deps.loadKey(apiKeyId);
  if (!key) return null;
  const remember = () => {
    if (decided.size >= DECIDED_MAX) decided.clear();
    decided.add(memo);
  };
  if (key.ownerRelation === "self") {
    remember();
    return null;
  }
  const mark = { level, accountId: key.userId ?? apiKeyId, period };
  const won = await deps.markOnce(mark.level, mark.accountId, mark.period);
  remember();
  return won ? mark : null;
}

function freeMonthly(plan: string, apiKeyId: string): boolean {
  return billingPlanIdFromAuth(plan) === "free" && plan === "free" && apiKeyId !== "dev";
}

/**
 * 枠を引いた直後に呼ぶ。この回で 80% をまたいだ無料の鍵（self を除く）に、月に 1 回だけ通知を返す。
 * 出さないとき・分からないときは null。例外は外へ出さない（応答は変えない）。
 */
export async function claimQuota80Notice(
  input: { apiKeyId: string; plan: string; usage: number; limit: number; units: number; source?: string },
  deps: ClaimDeps,
): Promise<QuotaNotice | null> {
  try {
    if (!freeMonthly(input.plan, input.apiKeyId)) return null;
    if (input.source !== "monthly") return null;
    if (!crossesQuotaNoticeThreshold(input.usage, input.units, input.limit)) return null;
    const mark = await claimOnce("quota80", input.apiKeyId, deps);
    if (!mark) return null;
    let prepaid: number | null = null;
    try {
      prepaid = await deps.prepaidRemaining(mark.accountId);
    } catch {
      prepaid = null;
    }
    const notice = quota80Notice(input.usage, input.limit, prepaid);
    markOf.set(notice, mark);
    return notice;
  } catch {
    return null;
  }
}

/**
 * 月の枠の 429 のときに呼ぶ。その月の最初の上限の 429 なら true（100% の通知の印を残した）。
 * 無料の鍵だけ、self を除く。枠を数えられなかった 429（usage が 0）は数えない。例外は外へ出さない。
 */
export async function claimQuota100Notice(
  input: { apiKeyId: string; plan: string; usage: number; limit: number; units: number },
  deps: ClaimDeps,
): Promise<boolean> {
  try {
    if (!freeMonthly(input.plan, input.apiKeyId)) return false;
    if (input.usage <= 0 || input.usage + input.units <= input.limit) return false;
    return (await claimOnce("quota100", input.apiKeyId, deps)) !== null;
  } catch {
    return false;
  }
}
