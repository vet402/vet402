// ============================================================
// D2 S0（2026-12-10）: 入口の写し（設計書 §4.2）。各入口を「入力 → 正規化した組」に写す。
// 正規化した組 = { observatory_id, recommendation, reason_codes（並びのまま）, texts（reasons[].text） }。
// 本物の関数（route の GET・handleCheck・checkSeller・readRecordPageCheck）を呼ぶ。支払いは走らせない。
// ============================================================
import type { CheckSellerOutput } from "@/lib/mcp/schemas";

export type Norm = {
  observatory_id: string | null;
  recommendation: string | null;
  reason_codes: string;
  texts: string;
};

export type EntryName =
  | "check"
  | "decision_alias"
  | "mcp_check"
  | "mcp_safe_pay"
  | "resolve"
  | "resource_decision"
  | "record_page"
  | "card_reread"
  | "sellers_row";

export const URL_ENTRIES: readonly EntryName[] = ["check", "decision_alias", "mcp_check", "mcp_safe_pay", "resolve", "resource_decision"];
export const LISTING_ENTRIES: readonly EntryName[] = ["record_page", "card_reread", "sellers_row"];

const ID_RE = /\/observatory\/e\/([0-9a-f-]{36})/;

export function normCheck(out: Partial<CheckSellerOutput> & Record<string, unknown>): Norm {
  const rec = typeof out.record_url === "string" ? ID_RE.exec(out.record_url)?.[1] ?? null : null;
  return {
    observatory_id: rec,
    recommendation: (out.recommendation as string | null) ?? null,
    reason_codes: ((out.reason_codes as string[] | undefined) ?? []).join(","),
    texts: ((out.reasons as { text: string }[] | undefined) ?? []).map((r) => r.text).join(" | "),
  };
}

export function normDecision(body: Record<string, unknown>): Norm {
  const subject = body.subject as { observatory_id?: string } | undefined;
  return {
    observatory_id: subject?.observatory_id ?? null,
    recommendation: (body.recommendation as string | null) ?? null,
    reason_codes: ((body.reason_codes as string[] | undefined) ?? []).join(","),
    texts: ((body.reasons as { text: string }[] | undefined) ?? []).map((r) => r.text).join(" | "),
  };
}

let ipSeq = 0;
/** 回数制限の桶を呼ぶたびに分ける（試験が 60 回/分に当たらない）。 */
export function freshIp(): string {
  ipSeq++;
  return `198.18.${Math.floor(ipSeq / 250)}.${(ipSeq % 250) + 1}`;
}

export function checkPath(url: string, method?: string): string {
  const p = new URLSearchParams({ url });
  if (method) p.set("method", method);
  return `https://vet402.com/api/v1/check?${p.toString()}`;
}
