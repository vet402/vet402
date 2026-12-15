// ============================================================
// 無料の鍵が月の枠に近づいた・当たったときに、Pro（USDC・30 日）への道を機械が読める形で示す（2026-12-16 特命の発注）。
//
// - 値は決済の経路の定数（pro-usdc-plan.ts）と枠の定数（plans.ts）から引く。ここで値を書かない。決済の経路は変えない。
// - 80% の通知は、月の枠（owner_usage）がその回で 80% をまたいだときに 1 回だけ出す。
//   「1 回だけ」は既存の ip_rate_limits の桶（上限 1）で持つ（limit-ref.ts の使用済みの印と同じ型）。DB の変更は要らない。
//   桶が取れない（DB 不通・表が無い）ときは出さない方へ倒れる。
// - 自社の鍵（api_keys.owner_relation = 'self'）には出さない。無料（plan=free）以外にも出さない。
// - 応答への載せ方: ヘッダは withRateLimitHeaders と withKeyedUsage、JSON の欄は withKeyedUsage（2xx の JSON の最上位）。
// ============================================================
import { BILLING_PLANS, billingPlanIdFromAuth } from "@/lib/billing/plans";
import {
  PRO_USDC_NETWORK,
  PRO_USDC_PATH,
  PRO_USDC_PERIOD_DAYS,
  PRO_USDC_PRICE_ATOMIC,
} from "@/lib/billing/pro-usdc-plan";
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

export function quota80Notice(used: number, limit: number): QuotaNotice {
  const pro = proOffer("quota80");
  const t = quotaNoticeThreshold(limit).toLocaleString("en-US");
  const l = limit.toLocaleString("en-US");
  return {
    level: "quota80",
    used,
    limit,
    message:
      `This account has used ${t} of its ${l} calls this month. At ${l}, calls return 429 until the month resets. ` +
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
}): QuotaNotice | null {
  if (input.plan !== "free" || input.ownerRelation === "self") return null;
  if (input.used < quotaNoticeThreshold(input.limit)) return null;
  return quota80Notice(input.used, input.limit);
}

// ---- 応答へ載せる印（要求ごと・結果ごと）----
const byResult = new WeakMap<object, QuotaNotice>();
const byRequest = new WeakMap<object, QuotaNotice>();

export function setQuotaNotice(rateLimit: object, notice: QuotaNotice, request?: object | null): void {
  byResult.set(rateLimit, notice);
  if (request) byRequest.set(request, notice);
}

export function quotaNoticeForResult(rateLimit: object): QuotaNotice | undefined {
  return byResult.get(rateLimit);
}

export function quotaNoticeForRequest(request: object): QuotaNotice | undefined {
  return byRequest.get(request);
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

/** 1 回だけの印の桶の名前。ipBucketKey は 2 つ目の ":" 以降を IP として丸めるので、":" は 1 つだけにする。 */
export function quota80MarkKey(userId: string, period: string): string {
  return `quota-notice-80:${userId}_${period}`;
}

export type ClaimDeps = {
  loadKey: (apiKeyId: string) => Promise<{ userId: string | null; ownerRelation: string | null } | null>;
  consumeMark: (key: string) => Promise<boolean>;
  period: () => string;
};

/**
 * 枠を引いた直後に呼ぶ。この回で 80% をまたいだ無料の鍵（self を除く）に、月に 1 回だけ通知を返す。
 * 出さないとき・分からないときは null。例外は外へ出さない（応答は変えない）。
 */
export async function claimQuota80Notice(
  input: { apiKeyId: string; plan: string; usage: number; limit: number; units: number; source?: string },
  deps: ClaimDeps,
): Promise<QuotaNotice | null> {
  try {
    if (billingPlanIdFromAuth(input.plan) !== "free" || input.plan !== "free") return null;
    if (input.source !== "monthly") return null;
    if (input.apiKeyId === "dev") return null;
    if (!crossesQuotaNoticeThreshold(input.usage, input.units, input.limit)) return null;
    const key = await deps.loadKey(input.apiKeyId);
    if (!key || key.ownerRelation === "self") return null;
    const owner = key.userId ?? input.apiKeyId;
    if (!(await deps.consumeMark(quota80MarkKey(owner, deps.period())))) return null;
    return quota80Notice(input.usage, input.limit);
  } catch {
    return null;
  }
}
