// ============================================================
// 記録された落ち方 → 理由の文（D2 設計書 §3.3・M4・2026-12-10）。
//
// D16: l0_fail の文が、落ち方に関係なく "no valid HTTP 402 payment request" だった。xynaptic の economy-news-fr /
// crypto-brief は facts.l0.fail_reason=price_mismatch、nansen 0a444536 は no_mpp_challenge。売り手は何を直せばよいか
// 読めなかった。ここで最新の fail のプローブの理由語（facts.l0.fail_reason）から、何が起きて何を直せばよいかを 1 文にする。
//
// 材料は facts.l0.fail_reason（最新の 1 件）だけ。2 件の落ち方が混ざる組（設計書 W6 の後半）は facts に前の 1 件が無く、
// 文は最新の落ち方だけを書く（「前のプローブも同じ」と決めつけない）。前の 1 件を facts に足すのは別の段（D16b）。
// 落ち方が記録に無い古い行（fail_reason が NULL）は原因を決めつけず、recorded=false にする。
//
// 公開の英文の約束: 1 文、we/our/us を使わない、セミコロンとダッシュを使わない（tests/answer-causes.test.ts）。
// reason-text.ts の固定文はコードの説明（/docs の表）として残す。答えの reasons[].text はこの文にする。
// ============================================================
import type { Cause } from "./types";

/** L0_REASON_CODES（src/lib/observatory/l0-reasons.ts）の verdict=fail の全てのコード。試験が集合の一致を固定する。 */
export const L0_FAIL_CODES = [
  "no_402",
  "accepts_invalid",
  "price_mismatch",
  "metadata_mismatch",
  "no_mpp_challenge",
  "dns",
  "timeout",
  "network",
  "redirect_limit",
] as const;
export type L0FailCode = (typeof L0_FAIL_CODES)[number];
export type L0FailCause = L0FailCode | "unrecorded";

/** 落ち方ごとの文。L0FailCause の全てに文が無いと型の検査で落ちる。 */
export const L0_FAIL_TEXT: Readonly<Record<L0FailCause, string>> = {
  no_402:
    "Two probes in a row failed because the latest unpaid request got an HTTP status other than 402 (the record page shows it), and the next probe can pass once the URL answers an unpaid request with HTTP 402 and a payment request.",
  accepts_invalid:
    "Two probes in a row failed because the latest HTTP 402 had no accept with an amount, a payTo and an asset (the record page names the missing part), and the next probe can pass once one accept carries all three.",
  price_mismatch:
    "Two probes in a row failed because no accept in the latest HTTP 402 asked for the asset and network the catalog listing declares at or below the declared price (the record page shows both sides), and the next probe can pass once the 402 and the listing agree.",
  metadata_mismatch:
    "Two probes in a row failed because no accept in the latest HTTP 402 named the payTo and network the catalog listing declares (the record page shows both sides), and the next probe can pass once the 402 and the listing agree.",
  no_mpp_challenge:
    "Two probes in a row failed because the latest HTTP 402 from this MPP listing carried an x402 envelope with no Payment challenge, and the next probe can pass once the 402 carries a Payment challenge an MPP client can pay.",
  dns: "Two probes in a row failed because the host name did not resolve on the latest probe, and the next probe can pass once the host name resolves.",
  timeout:
    "Two probes in a row failed because no response headers arrived within 10 seconds on the latest probe, and the next probe can pass once the URL answers an unpaid request within 10 seconds.",
  network:
    "Two probes in a row failed because the connection was refused or reset before a response on the latest probe, and the next probe can pass once the URL accepts the connection.",
  redirect_limit:
    "Two probes in a row failed because the latest probe was redirected more times than vet402 follows, and the next probe can pass once the listed URL answers without that chain of redirects.",
  unrecorded:
    "Two probes in a row failed and the probe records do not name the cause, so the record page shows the HTTP status of each probe.",
};

const FAIL_SET: ReadonlySet<string> = new Set(L0_FAIL_CODES);
const SAFE_CODE = /^[a-z0-9_]{1,40}$/;

/** facts.l0 → 落ち方。status が fail でなければ null（l0_fail の文は作らない）。 */
export function l0FailCauseOf(l0: { status: string; fail_reason: string | null } | null | undefined): Cause | null {
  if (!l0 || l0.status !== "fail") return null;
  const reason = l0.fail_reason;
  if (reason && SAFE_CODE.test(reason)) return { layer: "l0", code: reason, recorded: true };
  return { layer: "l0", code: "unrecorded", recorded: false };
}

/** 落ち方 → 1 文。表に無い記録済みの語は、語をそのまま名指しして記録ページへ渡す（推し量らない）。 */
export function l0FailTextOf(cause: Cause): string {
  if (!cause.recorded) return L0_FAIL_TEXT.unrecorded;
  if (FAIL_SET.has(cause.code)) return L0_FAIL_TEXT[cause.code as L0FailCode];
  return `Two probes in a row failed and the latest probe recorded the reason code ${cause.code}, which the record page explains.`;
}
