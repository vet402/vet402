// ============================================================
// WARN の中身を、初見の AI が最初の 1 文で分けられるようにする。判定・reason_codes・do は変えない。
// 一番悪い誤りは、問題のある記録を「まだ買っていない」と言う事。だから untested は下の語だけの時に限り、知らない語は other に落とす。
// 購入を隠している期間に「買っていない」とは言わない。見せている記録に購入が無い、とだけ言う。
// 入口: WARN_KINDS、warnKindOf、warnKindText、sameHostAllowNote。
// ============================================================
import type { RelatedListing } from "@/lib/resolve/related-listings";
import type { BeforePayInput } from "./before-pay";

export const WARN_KINDS = ["untested", "old_record", "problem", "other"] as const;
export type WarnKind = (typeof WARN_KINDS)[number];

type KindInput = Pick<BeforePayInput, "recommendation" | "reason_codes" | "reasons" | "delivery" | "evidence_age" | "verified_terms" | "other_network_delivery">;

/** 判定を下げず、良くも悪くもない語。これだけが残る時、ほかの語で種類を決める。 */
const NEUTRAL = new Set(["l0_pass", "l2_undeclared", "erc8004_registered", "history_ok"]);
/** 見せている記録に購入が 1 つも無い事だけを言う語。 */
const NO_PURCHASE = new Set(["l1_not_attempted", "l2_not_checked"]);
/** 届いた記録があって、新しさだけが足りない語。 */
const OLD = new Set(["l1_stale", "l1_delivered", "l2_conform", "l2_conform_no_required_keys", "l2_conform_binary_media"]);
/** 売り手の側の失敗か、約束と違う物が記録にある語。vet402 が結果を見届けていない語（l1_paid_result_unseen など）は入れない。 */
export const PROBLEM_CODES: ReadonlySet<string> = new Set([
  "l0_fail",
  "l0_unverified_single_fail",
  "l1_never_delivered",
  "l1_paid_not_delivered",
  "l1_latest_failed",
  "l2_mismatch",
  "l2_example_mismatch",
  "l2_mismatch_unexplained",
  "offer_drifting",
  "offer_mismatch",
  "payto_changed_unverified",
  "wash_dominated",
]);

function lastDelivered(input: KindInput): string | null {
  return input.evidence_age?.last_delivered_at ?? input.verified_terms?.verified_at ?? null;
}

export function warnKindOf(input: KindInput): WarnKind | undefined {
  if (input.recommendation !== "WARN") return undefined;
  const codes = input.reason_codes;
  if (codes.some((c) => PROBLEM_CODES.has(c))) return "problem";
  const telling = codes.filter((c) => !NEUTRAL.has(c));
  if (telling.length === 0) return "other";
  const d = input.delivery;
  const nothingBought = !d?.paid_attempts && !d?.delivered && !d?.settled_not_delivered && !d?.last_attempt_at && lastDelivered(input) === null && !input.other_network_delivery;
  if (nothingBought && telling.includes("l1_not_attempted") && telling.every((c) => NO_PURCHASE.has(c))) return "untested";
  if (lastDelivered(input) !== null && telling.includes("l1_stale") && telling.every((c) => OLD.has(c))) return "old_record";
  return "other";
}

/** 判定の語のすぐ後に置く 1 文。other は空で、答えは今の文のまま。 */
export function warnKindText(kind: WarnKind | undefined, input: KindInput): string {
  if (kind === "untested") {
    return `This is missing evidence: vet402 shows no purchase of this listing now${input.reason_codes.includes("l0_pass") ? ", and its latest unpaid probe found a valid 402" : ""}.`;
  }
  // 届いた日は、続く文（最後に届いた購入）が言う。
  if (kind === "old_record") return "The record is old.";
  if (kind === "problem") return `The record shows a problem: ${input.reason_codes.filter((c) => PROBLEM_CODES.has(c)).join(", ")}.`;
  return "";
}

const MAX_URL = 200;

/** 文に入れてよい URL か。読み取り器が書いたとおりに読み返す https だけ（改行・引用符・利用者名つきは入れない）。 */
function plainUrl(raw: string): boolean {
  if (raw.length > MAX_URL || /['"`\\]|%0[ad]/i.test(raw) || !URL.canParse(raw)) return false;
  const u = new URL(raw);
  return u.protocol === "https:" && u.username === "" && u.password === "" && (u.href === raw || u.href === `${raw}/`);
}

/** 同じ host に ALLOW の掲載が、この答えの related_listings にある時だけ。届いた日が無ければ言わない。 */
export function sameHostAllowNote(related: readonly RelatedListing[] | undefined): string {
  const hit = related?.find(
    (r) => r.relation === "same_host" && r.recommendation === "ALLOW" && /^\d{4}-\d{2}-\d{2}T/.test(r.last_delivered_at ?? "") && plainUrl(r.url),
  );
  return hit ? ` Another listing on this host, ${hit.url}, delivered on ${hit.last_delivered_at!.slice(0, 10)}. That does not test this one.` : "";
}
