// ============================================================
// researchIntakeEnabled、INTAKE_PATH、INTAKE_MAX_CHARS、INTAKE_PER_MINUTE_PER_IP、INTAKE_QUESTIONS、IntakeQuestionId、IntakeAnswers、IntakeParse、ほか 4 個 を export する。
// 入口: researchIntakeEnabled、INTAKE_PATH、INTAKE_MAX_CHARS、INTAKE_PER_MINUTE_PER_IP、INTAKE_QUESTIONS、IntakeQuestionId、IntakeAnswers、IntakeParse、parseIntakeForm、storeIntakeAnswers、intakeRateLimitKey、intakeLimitStatus。
// ============================================================
import { getDb } from "@/lib/db/client";
import { researchIntakeAnswers } from "@/lib/db/schema";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { hashIp } from "@/lib/observatory/record-subscriptions";
import { ipCounterKey } from "@/lib/decision/lookup-caller";

// WO-8 demand interviews: an anonymous written-answer form for people who build
// agents or payment tools. Off unless RESEARCH_INTAKE=1. Nothing is sent to
// anyone from here, and no name, email, IP or account is stored with an answer.

export function researchIntakeEnabled(): boolean {
  return process.env.RESEARCH_INTAKE === "1";
}

export const INTAKE_PATH = "/research/paying-sellers";
export const INTAKE_MAX_CHARS = 1000;
export const INTAKE_PER_MINUTE_PER_IP = 3;

/** The questions, in the order of the WO-8 kit (Q1 to Q8 plus the opening and closing lines). */
export const INTAKE_QUESTIONS = [
  { id: "build", label: "What do you build, in one line? Who pays whom in it?" },
  { id: "q1", label: "Before your agent or product pays a seller today, do you check the seller in any way? Walk through the last time." },
  { id: "q2", label: "Have you paid and received nothing back, or something unusable? What happened, and roughly how much was lost?" },
  { id: "q3", label: "If a check told you not to pay a seller that was in fact fine, how often would that be acceptable? And the other way round?" },
  { id: "q4", label: "In what form would you want the answer: an API call, an MCP tool, a webhook when something changes, or an SDK hook before payment? Why that one?" },
  { id: "q5", label: "If you paid for this, what would feel like a fair price, and per what unit (per check, per month, per seller watched)?" },
  { id: "q6", label: "Who in your team or company holds the budget for this kind of tool?" },
  { id: "q7", label: "What do you use instead today, including doing nothing or writing your own checks?" },
  { id: "q8", label: "If vet402 offered a signed result of a TEE attestation check (for example, whether a model endpoint really runs in the enclave it claims), how much would you pay for one such result?" },
  { id: "more", label: "Is there anything that should have been asked?" },
] as const;

export type IntakeQuestionId = (typeof INTAKE_QUESTIONS)[number]["id"];
export type IntakeAnswers = Partial<Record<IntakeQuestionId, string>>;

export type IntakeParse =
  | { ok: true; answers: IntakeAnswers; quoteOk: boolean }
  | { ok: false; error: "empty" | "too_long" };

/** Keep only the known fields, trim them, and refuse an empty or oversized answer. */
export function parseIntakeForm(get: (name: string) => unknown): IntakeParse {
  const answers: IntakeAnswers = {};
  for (const q of INTAKE_QUESTIONS) {
    const raw = get(q.id);
    if (typeof raw !== "string") continue;
    const v = raw.trim();
    if (!v) continue;
    if (v.length > INTAKE_MAX_CHARS) return { ok: false, error: "too_long" };
    answers[q.id] = v;
  }
  if (Object.keys(answers).length === 0) return { ok: false, error: "empty" };
  // A filled honeypot field means a bot: treat as empty so nothing is stored.
  const trap = get("website");
  if (typeof trap === "string" && trap.trim() !== "") return { ok: false, error: "empty" };
  return { ok: true, answers, quoteOk: get("quote_ok") === "yes" };
}

/** Writes one set of answers. Returns false when the store is not available. */
export async function storeIntakeAnswers(answers: IntakeAnswers, quoteOk: boolean): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  try {
    await db.insert(researchIntakeAnswers).values({ answers, quoteOk });
    return true;
  } catch (error) {
    logServerErrorSafe("research_intake", error);
    return false;
  }
}

/**
 * Rate-limit bucket for the form. Only a keyed hash of the address (IPv6 rounded
 * to /64) goes into ip_rate_limits, so an answer can never be tied to a readable IP.
 */
export function intakeRateLimitKey(ip: string): string {
  return `research_intake:${hashIp(ipCounterKey(ip))}`;
}

/**
 * 2026-11-30: 制限の結果から、断るときの status を決める。制限の表が読めない（DB 不通）ときは
 * 「送信が多すぎる」ではなく unavailable。通してよいときは null。
 */
export function intakeLimitStatus(limited: { allowed: boolean; unavailable?: true }): "unavailable" | "rate_limited" | null {
  if (limited.allowed) return null;
  return limited.unavailable ? "unavailable" : "rate_limited";
}
