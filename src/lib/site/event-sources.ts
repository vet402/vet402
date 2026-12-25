/** Maps first-party site event payloads (carried in `r`) to stored `source` labels. No PII. */

const KIND_RE = /^(429|503|timeout|other)$/;

export function homePasteErrorSource(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (!KIND_RE.test(s)) return null;
  return s;
}

const VERDICT_SET = new Set(["ALLOW", "WARN", "BLOCK"]);

export function homeVerdictSource(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().toUpperCase();
  if (!VERDICT_SET.has(s)) return null;
  return s;
}

const HOME_CTA_TARGETS = new Set([
  "full_record",
  "copy_ts",
  "copy_curl",
  "copy_mcp_prompt",
  "try_example",
  "diagnose",
  "connect_agent",
  "record_badge",
  // 2026-12-08 監査 P1-9: 記録が無い URL から /watch へ（需要を数える）。
  "watch_no_record",
]);

export function homeCtaSource(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (!HOME_CTA_TARGETS.has(s)) return null;
  return s;
}

export function navCheckClickSource(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s || s.length > 64) return null;
  if (s.includes("lp-paste-url") || s === "/#lp-paste-url" || s === "/") return "paste_ui";
  if (s.includes("check-a-seller")) return "memo";
  return "other";
}

const PROMPT_ID_RE = /^[a-z0-9_]{1,32}$/i;

export function mcpPromptCopySource(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (!PROMPT_ID_RE.test(s)) return null;
  return s.slice(0, 32);
}

// 2026-12-08: reservation form results (waitlist_submit_ok / waitlist_submit_failed). Pure, so the client form can import it.
/** Reservation forms that report a submit result. */
export const WAITLIST_FORM_INTERESTS = ["seller_plan", "seller_retest", "seller_watch", "risk_data"] as const;
/** Why a reservation form submit failed, from the HTTP status (or "network" when fetch threw). */
export const WAITLIST_FAILURE_KINDS = ["invalid", "rate_limited", "unavailable", "network", "other"] as const;
export type WaitlistFailureKind = (typeof WAITLIST_FAILURE_KINDS)[number];

const WAITLIST_FORM_INTEREST_SET: ReadonlySet<string> = new Set(WAITLIST_FORM_INTERESTS);
const WAITLIST_FAILURE_KIND_SET: ReadonlySet<string> = new Set(WAITLIST_FAILURE_KINDS);

/** HTTP status of POST /api/v1/waitlist → failure kind. */
export function waitlistFailureKind(status: number | null): WaitlistFailureKind {
  if (status === null) return "network";
  if (status === 400) return "invalid";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "unavailable";
  return "other";
}

/**
 * Stored `source` for waitlist_submit_ok (`<interest>`) and waitlist_submit_failed (`<interest>.<kind>`).
 * Anything else (an email, a host, free text) returns null and the event is dropped.
 */
/** seller_plan_click: placement names only (never a host). */
export const SELLER_PLAN_CLICK_PLACEMENTS = new Set([
  "internal",
  "seller_page_plan",
  "seller_page_free_remeasure",
  "seller_page_active_next",
  "sellers_index",
  "pricing",
  "methodology_l1",
  "methodology",
  "rely_facts",
]);

export function sellerPlanClickSource(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (!SELLER_PLAN_CLICK_PLACEMENTS.has(s)) return null;
  return s;
}

export function waitlistSubmitSource(event: string, raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (event === "waitlist_submit_ok") return WAITLIST_FORM_INTEREST_SET.has(s) ? s : null;
  if (event === "waitlist_submit_failed") {
    const dot = s.indexOf(".");
    if (dot < 0) return null;
    const interest = s.slice(0, dot);
    const kind = s.slice(dot + 1);
    return WAITLIST_FORM_INTEREST_SET.has(interest) && WAITLIST_FAILURE_KIND_SET.has(kind) ? s : null;
  }
  return null;
}
