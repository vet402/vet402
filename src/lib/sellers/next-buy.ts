// ============================================================
// 「次に vet402 がこの出品を買うのはいつか」の目安（2026-09-29 敵対的監査 6 周目・中）。
//
// 売り手が直した後に知りたいのは「いつ確かめてもらえるか」。L1 の掃引（l1-runner.ts の候補 SQL）の規則のうち、
// 出品ごとに計算できるものだけから出す。計算できなければ何も書かない（null）。約束ではなく「この日より前には買わない」。
//   窓    直近の購入行（status・チェーンを問わない）から SWEEP_WINDOW_DAYS 日は買わない。優先ホストは
//         PRIORITY_SWEEP_WINDOW_DAYS、settled が MATURE_SETTLED_MIN 件以上なら MATURE_SWEEP_WINDOW_DAYS。
//   冷却  署名後の行（COOLDOWN_STATUSES）の新しい 3 件が全部、決済に至っていない（settled / settle_claimed が無い）かつ
//         最新が NON_SETTLING_COOLDOWN_DAYS 日以内なら候補にしない（判定は l1-cooldown）。
//   L0    最新の L0 プローブが pass の出品だけが候補。
//   形    未置換のパスパラメータのある URL・https でない URL は買わない。
// 日次予算・需要の順・売り手ごとの日次上限・初回購入の枠は日ごとに変わるので計算しない（だから「目安」）。
//
// 定数は l1-runner.ts の値の写し（/sellers は l1-runner を import できない: tests/sellers-no-payment-imports.test.ts）。
// 優先の判定（固定ホスト・動的な優先）だけは写しを持たず l1-priority.ts から読む（2026-12-09）。
// tests/sellers-r6.test.ts が l1-runner の値・候補 SQL の status の並びと一致することを固定する。
// ============================================================
import { isPathTemplate } from "@/lib/observatory/path-template";
import { DYNAMIC_PRIORITY_TOP_N, PRIORITY_SELLER_HOSTS, isPriorityResourceKey } from "@/lib/observatory/l1-priority";
import { NON_SETTLING_COOLDOWN_DAYS, NON_SETTLING_COOLDOWN_STREAK } from "@/lib/observatory/l1-cooldown";

export const SWEEP_WINDOW_DAYS = 6;
export const PRIORITY_SWEEP_WINDOW_DAYS = 1;
export const MATURE_SWEEP_WINDOW_DAYS = 30;
export const MATURE_SETTLED_MIN = 3;
// 優先の判定（固定ホスト・動的な優先）は写しを持たず ./l1-priority を読む（2026-12-09）。l1-priority は支払いの依存を持たない。
export { PRIORITY_SELLER_HOSTS, DYNAMIC_PRIORITY_TOP_N };
// 冷却の判定も写しを持たない（./l1-cooldown・2027-01-02）。
export { NON_SETTLING_COOLDOWN_DAYS, NON_SETTLING_COOLDOWN_STREAK };
/** 固定ホストの判定（l1-priority の isPriorityResourceKey そのもの）。 */
export const isPriorityKey = isPriorityResourceKey;

/** 出品ごとの材料（reader.ts の readSellerDetail が DB から読む。無ければ目安を出さない）。 */
export interface NextBuyFacts {
  /** その出品の最新の購入行の時刻（status・チェーンを問わない・ISO8601 UTC）。 */
  lastAttemptAnyAt: string | null;
  /** status = settled の行の数（チェーンを問わない）。 */
  settledCount: number;
  /** 署名後の新しい 3 件が全部、決済に至っていない（冷却中・30 日以内）。 */
  cooldown: boolean;
  /** 冷却が数える直近 3 件のうち最新の attempted_at（ISO8601 UTC・冷却中だけ）。 */
  cooldownNewestAt?: string | null;
  /** 最新の L0 プローブの判定（無ければ null）。 */
  latestL0Verdict: string | null;
  /** 最新の L0 プローブの時刻（ISO8601 UTC・無ければ null）と記録した理由（2026-09-29 監査 7 周目）。 */
  latestL0At?: string | null;
  latestL0Reason?: string | null;
  /**
   * 動的な優先の上位 N 本に入っているか（2026-12-09・l1-priority の dynamicPriorityIdsSql を publicOnly で読む）。
   * 省略は false（固定ホストの判定だけ）。
   */
  dynamicPriority?: boolean;
}

/**
 * 次の L0 プローブの目安（2026-09-29 監査 7 周目）。プローブは古い順に回るので予約は無い。本番 2026-09-29 の実測
 * （掲載中・直近 14 日の再プローブ間隔）で p50 18h・p95 117h・p99 120h。
 */
export const L0_REPROBE_WITHIN_HOURS = 120;

/**
 * 購入の有無を問わず出品に出す L0 の 1〜2 文（最新の判定・理由・次のプローブの目安）。未プローブは先頭近くに並ぶ。
 */
export function l0ProbeLine(f: NextBuyFacts | null | undefined, nowMs: number = Date.now()): string | null {
  if (!f) return null;
  if (!f.latestL0Verdict || !f.latestL0At) {
    return "Latest L0 check (the 402 to an unpaid request): none yet. Listings never probed go near the front of the daily L0 run. Not probed is not a failure.";
  }
  const t = Date.parse(f.latestL0At);
  if (!Number.isFinite(t)) return null;
  const at = new Date(t).toISOString().slice(0, 16).replace("T", " ");
  const reason = f.latestL0Reason ? ` (${f.latestL0Reason.replace(/[^\x20-\x7e]/g, "").slice(0, 60)})` : "";
  const due = t + L0_REPROBE_WITHIN_HOURS * 3_600_000;
  const next =
    due <= nowMs
      ? "The next probe is due. Probes run oldest first, so there is no booked time."
      : `Probes run oldest first, so there is no booked time. The next one usually comes by ${new Date(due).toISOString().slice(0, 16).replace("T", " ")} UTC (within ${L0_REPROBE_WITHIN_HOURS} hours of the last).`;
  const unverified = f.latestL0Verdict === "unverified" ? " Unverified is not a failure." : "";
  return `Latest L0 check (the 402 to an unpaid request): ${f.latestL0Verdict}${reason} at ${at} UTC.${unverified} ${next}`;
}

export type NextBuy =
  | { kind: "not_bought"; reason: "path_template" | "not_https" }
  /** until = 候補に戻る UTC の日。時刻が読めなければ null。 */
  | { kind: "cooldown"; until: string | null }
  | {
      kind: "window";
      notBefore: string;
      windowDays: number;
      basis: "priority" | "mature" | "default";
      /** basis が priority のとき、固定ホスト（host）か動的な優先（demand）か。 */
      priorityKind?: "host" | "demand";
      l0: string | null;
      /** 頁を読んだ時点で窓がもう明けている（notBefore が過去）。 */
      open: boolean;
    };

const DAY_MS = 86_400_000;

/** 目安。材料が無い・時刻が読めないなら null（書かない）。 */
export function nextBuyOf(
  listing: { resourceKey: string; resourceUrl: string },
  f: NextBuyFacts | null | undefined,
  nowMs: number = Date.now(),
): NextBuy | null {
  if (isPathTemplate(listing.resourceUrl)) return { kind: "not_bought", reason: "path_template" };
  if (!/^https:\/\//i.test(listing.resourceUrl)) return { kind: "not_bought", reason: "not_https" };
  if (!f) return null;
  if (f.cooldown) {
    const newest = f.cooldownNewestAt ? Date.parse(f.cooldownNewestAt) : NaN;
    return { kind: "cooldown", until: Number.isFinite(newest) ? utcDay(newest + NON_SETTLING_COOLDOWN_DAYS * DAY_MS) : null };
  }
  const fixedPriority = isPriorityKey(listing.resourceKey);
  const priority = fixedPriority || f.dynamicPriority === true;
  const basis = priority ? "priority" : f.settledCount >= MATURE_SETTLED_MIN ? "mature" : "default";
  const windowDays = basis === "priority" ? PRIORITY_SWEEP_WINDOW_DAYS : basis === "mature" ? MATURE_SWEEP_WINDOW_DAYS : SWEEP_WINDOW_DAYS;
  if (!f.lastAttemptAnyAt) return null;
  const t = Date.parse(f.lastAttemptAnyAt);
  if (!Number.isFinite(t)) return null;
  const end = t + windowDays * DAY_MS;
  const notBefore = new Date(end).toISOString().slice(0, 16).replace("T", " ");
  return {
    kind: "window",
    notBefore: `${notBefore} UTC`,
    windowDays,
    basis,
    ...(priority ? { priorityKind: fixedPriority ? ("host" as const) : ("demand" as const) } : {}),
    l0: f.latestL0Verdict,
    open: end <= nowMs,
  };
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** 冷却が終わる日の言い方。その日に買うとは言わない。 */
export const cooldownEnd = (until: string | null) =>
  until === null ? `${NON_SETTLING_COOLDOWN_DAYS} days after the last of them` : `${until} (UTC), ${NON_SETTLING_COOLDOWN_DAYS} days after the last of them`;

/** 頁に出す 1〜2 文（null は書かない）。 */
export function nextBuyLine(nb: NextBuy | null): string | null {
  if (!nb) return null;
  if (nb.kind === "not_bought") {
    return nb.reason === "path_template"
      ? "vet402 does not buy this listing: its URL has a path parameter vet402 cannot fill."
      : "vet402 does not buy this listing: its URL is not https.";
  }
  if (nb.kind === "cooldown") {
    return `Not scheduled: the last ${NON_SETTLING_COOLDOWN_STREAK} paid attempts here did not settle, so the regular sweep skips this listing until ${cooldownEnd(nb.until)}.`;
  }
  const why =
    nb.basis === "priority"
      ? nb.priorityKind === "demand"
        ? `this listing is among the ${DYNAMIC_PRIORITY_TOP_N} most-paid listings on Bazaar from sellers vet402 has already been delivered by, and the regular sweep buys it at most once a day`
        : "this host is on the priority list, and the regular sweep buys it at most once a day"
      : nb.basis === "mature"
        ? `this listing has ${MATURE_SETTLED_MIN} or more settled purchases, so the regular sweep buys it at most once every ${nb.windowDays} days`
        : `the regular sweep buys a listing at most once every ${nb.windowDays} days`;
  const l0 =
    nb.l0 === "pass"
      ? ""
      : ` It is picked only while its latest L0 check passes; the latest one reads ${nb.l0 ?? "not probed"}.`;
  if (nb.open) {
    return `The regular sweep can pick this listing again since ${nb.notBefore} (${why}). When it does depends on the daily budget and the order of demand, so there is no booked date.${l0}`;
  }
  // 日付は普段の掃引の分だけ。ほかの回は、この日付より早く買うことがある。
  return `Not before ${nb.notBefore} in the regular sweep (${why}). After that it depends on the daily budget and the order of demand, so this is the earliest date for that sweep, not a booking. Another run can buy it earlier.${l0}`;
}
