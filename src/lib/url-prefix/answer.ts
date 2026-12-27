// ============================================================
// 案2（2026-12-28）: /api/v1/check の答えを、決まった順の短い文字に直す純関数。
// 判定・件数・値段は /api/v1/check の本文から読むだけで、ここでは計算しない。
// 売り手が書いた文は出さない。出すのはここと REASON_TEXT の決まった文、数、日時、住所、vet402.com の URL だけ。
// ============================================================
import { withAsyncResultNote } from "@/lib/decision/async-result-note";
import { homeVerdictTopReason } from "@/lib/decision/home-verdict-top-reason";
import { reasonTextOf } from "@/lib/decision/reason-text";
import { NO_RECORD_NEXT, verdictNextStep } from "@/lib/decision/verdict-next-step";
import { SITE_URL } from "@/lib/site-url";
import { URL_PREFIX_DROPPED_NOTE } from "@/lib/url-prefix/answer-refusal";
import { lastDeliveredLabel, verdictCardDataFromCheck, type VerdictCardData } from "@/lib/verdict/card-data";
import { checkApiUrl, type CheckJson } from "@/lib/verdict/fetch-check";

/** 住所の形でない値（空白や文を含むもの）は出さない。 */
const ADDRESS_RE = /^[A-Za-z0-9:._-]{1,128}$/;

function verdictLine(check: CheckJson): string {
  const rec = check.recommendation;
  if (check.not_in_catalog) return `NO RECORD. ${NO_RECORD_NEXT}`;
  if (!rec) return "NO VERDICT. vet402 has a listing for this URL and no recommendation to give right now.";
  const code = homeVerdictTopReason(rec, check.reason_codes);
  // l1_delivered の固定の文は 202 の扱いを別の長い文で補うので、どちらの届き方でも正しい短い文で言う。
  if (code === "l1_delivered") return `${rec}. vet402 paid this URL within the 30 day window and content came back.`;
  const text = code ? reasonTextOf(code) : null;
  return text ? `${rec}. ${withAsyncResultNote(code!, text)}` : `${rec}. The reason codes are in the JSON.`;
}

function paidTestsLine(d: VerdictCardData): string {
  if (d.paidAttempts === null || d.delivered === null) return "Paid tests: none on record";
  const span = d.windowDays === null ? "" : ` in the last ${d.windowDays} days`;
  const waiting = d.awaitingConfirmation > 0 ? `, ${d.awaitingConfirmation} awaiting confirmation on chain` : "";
  if (d.paidAttempts === 0) return `Paid tests: 0${span}${waiting}`;
  return `Paid tests: ${d.delivered} of ${d.paidAttempts} delivered${span}${waiting}`;
}

function priceLine(d: VerdictCardData): string {
  const t = d.terms;
  if (!t || !ADDRESS_RE.test(t.payTo)) return "Price: not known, vet402 has no delivered purchase to read it from";
  return `Price: ${t.amount} on ${t.network}, paid to ${t.payTo} (the last delivered purchase)`;
}

export function urlPrefixAnswerText(check: CheckJson, url: string, dropped: boolean): string {
  const jsonUrl = checkApiUrl(url);
  const d = verdictCardDataFromCheck(check, url, jsonUrl);
  const next = check.not_in_catalog
    ? `Watch this seller for a first record: ${SITE_URL}/watch?host=${encodeURIComponent(new URL(url).host)}`
    : check.recommendation
      ? verdictNextStep(check.recommendation, check.reason_codes)
      : "Read the record before you pay.";
  const lines = [
    verdictLine(check),
    `Last delivery: ${lastDeliveredLabel(d)}`,
    paidTestsLine(d),
    priceLine(d),
    `Next: ${next}`,
    `Record: ${check.record_url ?? "none yet"}`,
    `JSON: ${jsonUrl}`,
  ];
  if (check.pay_to_flags.length > 0) {
    lines.push("Flag: a recipient on this record is listed on the public OFAC SDN list. See pay_to_flags in the JSON.");
  }
  if (dropped) lines.push(`Note: ${URL_PREFIX_DROPPED_NOTE}`);
  return `${lines.join("\n")}\n`;
}

function waitText(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  const h = Math.floor(minutes / 60);
  return h > 0 ? `${h} h ${minutes % 60} min` : `${minutes} min`;
}

export function secondsToUtcMidnight(now: Date): number {
  return Math.max(1, Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000));
}

export function urlPrefixDailyLimitText(limit: number, getKeyUrl: string, now: Date): string {
  const left = secondsToUtcMidnight(now);
  const day = new Date(now.getTime() + left * 1000).toISOString().slice(0, 10);
  return [
    `NOT CHECKED. This network has used its ${limit} free checks without a key for this UTC day.`,
    `The count starts again at 00:00 UTC on ${day}, in ${waitText(left)}.`,
    `To go on now, get a free API key at ${getKeyUrl}`,
    "Then send it with the same request as the header Authorization: Bearer <your key>",
    "",
  ].join("\n");
}

export function urlPrefixMinuteLimitText(perMinute: number, retryAfterSeconds: number): string {
  return `NOT CHECKED. Seller checks are limited to ${perMinute} a minute per IP. Try again in ${retryAfterSeconds} seconds.\n`;
}

export const URL_PREFIX_UNAVAILABLE_TEXT = "NOT CHECKED. vet402 could not read its records just now. Try again in a minute.\n";
