/**
 * What to do next for one job that must end with one delivered answer: buy from the next shop, wait,
 * stop, or ask a person. Pure: no network, no key, no clock of its own.
 *
 * All amounts are units of `goal.token` on `goal.network`. An attempt is one shop, oldest first, and a shop
 * is tried once. `paid_units` is the amount that was signed for, also while the outcome is not known.
 */
export type AttemptState = "not_paid" | "in_flight" | "delivered" | "not_delivered" | "unknown";
export type RefundState = "none" | "promised" | "sent" | "final" | "unknown";

export type Goal = {
  id: string; network: string; token: string; total_units: string; max_per_call_units: string;
  max_attempts: number; deadline_ms: number;
};
/** `final` means read on the chain as irreversible, with `units` and `tx` from that reading. */
export type Refund = { state: RefundState; units: string; tx: string; by_ms: number };
export type Attempt = {
  candidate_id: string; url: string; pay_to: string; paid_units: string; state: AttemptState; refund: Refund | null;
};
export type Candidate = {
  id: string; url: string; pay_to: string; network: string; token: string; price_units: string;
  refundable: boolean; verdict: string;
};
type Amounts = { spent_units?: string; remaining_units?: string };
export type NextStep = Amounts & (
  | { next: "buy"; candidate_id: string; max_units: string }
  | { next: "wait"; until_ms: number; why: "in_flight" | "refund_pending" }
  | { next: "done"; candidate_id: string }
  | { next: "stop"; reason: "invalid_input" | "max_attempts" | "max_tries" | "deadline" | "no_candidate" | "budget" }
  | { next: "ask_human"; reason: string }
);

const ATTEMPT_STATES = ["not_paid", "in_flight", "delivered", "not_delivered", "unknown"];
const REFUND_STATES = ["none", "promised", "sent", "final", "unknown"];

const text = (v: unknown): v is string => typeof v === "string" && v !== "";
const time = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
/** At most 78 digits: a uint256 has no more. */
const units = (v: unknown): bigint | null =>
  typeof v === "string" && /^(?:0|[1-9][0-9]{0,77})$/.test(v) ? BigInt(v) : null;
/** A hex address compares without case and with or without 0x. A base58 address keeps its case. */
const address = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  if (/^(0x)?[0-9a-f]{40}$/i.test(v)) return `0x${v.slice(-40).toLowerCase()}`;
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v) ? v : null;
};
const hostOf = (v: unknown): string | null => {
  if (typeof v !== "string" || !URL.canParse(v)) return null;
  const u = new URL(v);
  return u.protocol === "https:" && !u.username && !u.password ? u.hostname.replace(/\.$/, "") : null;
};
/** A hex hash compares without case and with or without 0x. */
const txKey = (tx: string): string => (/^(0x)?[0-9a-f]{64}$/i.test(tx) ? tx.toLowerCase().replace(/^0x/, "") : tx);
const unique = (ids: unknown[]): boolean => new Set(ids).size === ids.length;

function readable(goal: Goal, attempts: readonly Attempt[], nowMs: number): boolean {
  if (!time(nowMs) || !time(goal.deadline_ms) || !text(goal.id) || !text(goal.network) || !address(goal.token)) return false;
  if (units(goal.total_units) === null || units(goal.max_per_call_units) === null) return false;
  if (!Number.isSafeInteger(goal.max_attempts) || goal.max_attempts < 1) return false;
  if (!attempts.every((a) => text(a.candidate_id)) || !unique(attempts.map((a) => a.candidate_id))) return false;
  return attempts.every((a) => {
    const paid = units(a.paid_units);
    if (!ATTEMPT_STATES.includes(a.state) || !address(a.pay_to) || hostOf(a.url) === null || paid === null) return false;
    if ((a.state === "not_paid") !== (paid === 0n)) return false;
    const r = a.refund;
    return r === null || (REFUND_STATES.includes(r.state) && units(r.units) !== null && typeof r.tx === "string" && time(r.by_ms));
  });
}

/** Why the final refunds cannot be counted, or null. Counting one transfer twice would subtract it twice. */
function refundProblem(attempts: readonly Attempt[]): string | null {
  const seen = new Set<string>();
  for (const a of attempts) {
    if (a.refund?.state !== "final") continue;
    const back = units(a.refund.units)!;
    if (back === 0n || a.refund.tx === "") return "refund_unreadable";
    if (back > units(a.paid_units)!) return "refund_over_paid";
    if (seen.has(txKey(a.refund.tx))) return "refund_tx_reused";
    seen.add(txKey(a.refund.tx));
  }
  return null;
}

export function planNext(
  input: { goal: Goal; attempts: readonly Attempt[]; candidates: readonly Candidate[] },
  clock: { nowMs: number },
): NextStep {
  try {
    return plan(input.goal, input.attempts, input.candidates, clock.nowMs);
  } catch {
    return { next: "stop", reason: "invalid_input" };
  }
}

function plan(goal: Goal, attempts: readonly Attempt[], candidates: readonly Candidate[], nowMs: number): NextStep {
  if (!readable(goal, attempts, nowMs)) return { next: "stop", reason: "invalid_input" };
  const problem = refundProblem(attempts);
  const sum = (of: (a: Attempt) => bigint): bigint => attempts.reduce((n, a) => n + of(a), 0n);
  const spent = sum((a) => units(a.paid_units)!) - sum((a) => (a.refund?.state === "final" ? units(a.refund.units)! : 0n));
  const left = units(goal.total_units)! - spent;
  const amounts: Amounts = problem ? {} : { spent_units: `${spent}`, remaining_units: `${left}` };
  const ask = (reason: string): NextStep => ({ next: "ask_human", reason, ...amounts });
  const wait = (until_ms: number, why: "in_flight" | "refund_pending"): NextStep => ({ next: "wait", until_ms, why, ...amounts });

  const got = attempts.find((a) => a.state === "delivered");
  if (got) return { next: "done", candidate_id: got.candidate_id, ...amounts };

  // Everything a person has to settle comes before every wait.
  if (attempts.some((a) => a.state === "unknown")) return ask("attempt_unknown");
  if (problem) return ask(problem);
  const flying = attempts.some((a) => a.state === "in_flight");
  if (flying && nowMs >= goal.deadline_ms) return ask("attempt_late");
  const failed = attempts.filter((a) => a.state === "not_delivered");
  if (failed.some((a) => a.refund === null || a.refund.state === "unknown")) return ask("refund_unknown");
  const pending = failed.filter((a) => a.refund!.state === "promised" || a.refund!.state === "sent").map((a) => a.refund!.by_ms);
  if (pending.some((by) => nowMs >= by)) return ask("refund_late");
  if (flying) return wait(Math.min(goal.deadline_ms, ...pending), "in_flight");
  if (pending.length > 0) return wait(Math.min(...pending), "refund_pending");

  const stop = (reason: "max_attempts" | "max_tries" | "deadline" | "no_candidate" | "budget"): NextStep => ({ next: "stop", reason, ...amounts });
  if (attempts.filter((a) => a.state !== "not_paid").length >= goal.max_attempts) return stop("max_attempts");
  if (attempts.length >= goal.max_attempts * 3) return stop("max_tries");
  if (nowMs > goal.deadline_ms) return stop("deadline");

  // A candidate that cannot be read is left out: one bad row from a list must not stop the job.
  const rows = candidates.filter((c) => c !== null && typeof c === "object" && text(c.id));
  if (!unique(rows.map((c) => c.id))) return { next: "stop", reason: "invalid_input" };
  const payees = new Set(attempts.map((a) => address(a.pay_to)));
  const hosts = new Set(attempts.map((a) => hostOf(a.url)));
  const ids = new Set(attempts.map((a) => a.candidate_id));
  const usable = rows.filter((c) => {
    const payee = address(c.pay_to);
    const host = hostOf(c.url);
    return c.network === goal.network && address(c.token) === address(goal.token) && c.verdict === "ALLOW"
      && payee !== null && host !== null && !payees.has(payee) && !hosts.has(host) && !ids.has(c.id)
      && (units(c.price_units) ?? 0n) > 0n;
  });
  if (usable.length === 0) return stop("no_candidate");
  const cap = units(goal.max_per_call_units)!;
  const payable = usable.filter((c) => units(c.price_units)! <= left && units(c.price_units)! <= cap);
  const pick = payable.find((c) => c.refundable === true) ?? payable[0];
  if (!pick) return stop("budget");
  return { next: "buy", candidate_id: pick.id, max_units: pick.price_units, ...amounts };
}
