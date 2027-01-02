import { CHAIN_PROFILES } from "../chain-profile.js";
import { planNext, type Attempt, type Candidate, type Goal, type NextStep } from "../until-delivered/plan.js";
import { nameOf, revisionFiles } from "./revision-files.js";
import { runOneStep, type JobChain, type JobRecord, type JobSeller, type JobStore } from "./run.js";
import { termsId } from "./terms.js";
import type { ValidatedOneApprovalTerms } from "./types.js";

type Hex = `0x${string}`;

/**
 * Whether the answer of a shop was the thing that was bought. The caller writes it while the shop's answer is read
 * (`onAnswer` of `sellerOf`), so before the payment is stored as settled. Null means that nothing was written.
 */
export type DeliveryReader = { read: (jobId: string) => Promise<{ state: "delivered" | "not_delivered" | "unknown" } | null> };

/** One shop that was tried. It is written before the first call for it and never changes. */
export type GoalAttempt = { candidate_id: string; url: string; pay_to: Hex; price_units: string; refundable: boolean; job_id: string };
type Done = { candidate_id: string; spent_units: string; remaining_units: string };
export type GoalRecord = {
  v: 1;
  rev: number;
  /** `termsId` of the approval this goal started under. It never changes. */
  terms_id: string;
  goal: Goal;
  attempts: GoalAttempt[];
  finished: Done | null;
};
export type GoalStore = {
  read: (id: string) => Promise<GoalRecord | null>;
  /** Writes `next` only when the stored rev is `expectedRev` (`null` when nothing is stored). True means it was written. */
  compareAndSwap: (expectedRev: number | null, next: GoalRecord) => Promise<boolean>;
};

/** `continue`: call again now. `wait`: call again later. Everything else ends the loop. */
export type GoalNext = Exclude<NextStep, { next: "buy" }> | { next: "continue" };
export type GoalStepResult =
  | { ok: true; did: "nothing" | "recorded_attempt" | "stepped_job"; next: GoalNext; record: GoalRecord | null }
  | { ok: false; reason: string; tx?: Hex };

export type GoalInput = {
  goalStore: GoalStore;
  jobStore: JobStore;
  chain: JobChain;
  seller: JobSeller;
  delivery: DeliveryReader;
  terms: ValidatedOneApprovalTerms;
  goal: Goal;
  candidates: () => Promise<readonly Candidate[]>;
};

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const UNITS = /^(?:0|[1-9][0-9]{0,77})$/;
const GOAL_KEYS = ["id", "network", "token", "total_units", "max_per_call_units", "max_attempts", "deadline_ms"] as const;

class Stop extends Error {
  constructor(readonly reason: string, readonly tx?: Hex) {
    super(reason);
  }
}

async function ask<T>(reason: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch {
    throw new Stop(reason);
  }
}

const words = (v: unknown): v is string => typeof v === "string" && v !== "";
const amount = (v: unknown): v is string => typeof v === "string" && UNITS.test(v);
const keysAre = (v: object, keys: readonly string[]): boolean => Object.keys(v).sort().join() === [...keys].sort().join();

const goalOk = (g: Goal): boolean => keysAre(g, GOAL_KEYS) && words(g.id) && words(g.network) && ADDRESS.test(String(g.token)) && amount(g.total_units) && amount(g.max_per_call_units)
  && Number.isSafeInteger(g.max_attempts) && g.max_attempts >= 1 && Number.isSafeInteger(g.deadline_ms) && g.deadline_ms >= 0;

function recordOk(r: GoalRecord): boolean {
  if (!keysAre(r, ["v", "rev", "terms_id", "goal", "attempts", "finished"])) return false;
  if (r.v !== 1 || !words(r.terms_id) || !Number.isSafeInteger(r.rev) || r.rev < 1 || !goalOk(r.goal) || !Array.isArray(r.attempts)) return false;
  const rows = r.attempts.every((a) => keysAre(a, ["candidate_id", "url", "pay_to", "price_units", "refundable", "job_id"]) && words(a.candidate_id) && words(a.url)
    && ADDRESS.test(String(a.pay_to)) && amount(a.price_units) && a.price_units !== "0" && typeof a.refundable === "boolean" && a.job_id === jobIdOf(r.goal.id, a.candidate_id));
  if (!rows || new Set(r.attempts.map((a) => a.candidate_id)).size !== r.attempts.length) return false;
  const f = r.finished;
  return f === null || (keysAre(f, ["candidate_id", "spent_units", "remaining_units"]) && amount(f.spent_units) && amount(f.remaining_units) && r.attempts.some((a) => a.candidate_id === f.candidate_id));
}

/** Two different pairs never give the same id. */
const jobIdOf = (goalId: string, candidateId: string): string => JSON.stringify([goalId, candidateId]);

/**
 * Where one shop stands. This is the only place that turns a job into an attempt, and a pair that is not named here is `unknown`.
 * `step` is what `runOneStep` would do next: start a pull, pay the shop, or only settle what was already sent.
 */
export function readAttempt(row: GoalAttempt, job: JobRecord | null, delivery: { state: string } | null, nowMs: number): { attempt: Attempt; step: "pull" | "pay" | "settle" | null } {
  const at = (state: Attempt["state"], step: "pull" | "pay" | "settle" | null = null, refund: Attempt["refund"] = null) => ({
    attempt: { candidate_id: row.candidate_id, url: row.url, pay_to: row.pay_to, paid_units: state === "not_paid" ? "0" : row.price_units, state, refund },
    step,
  });
  if (job === null) return at("in_flight", "pull");
  const { pull, pay, returned } = job;
  const pair = `${pull.phase}/${pay.phase}`;
  if (pair === "none/none") return at("in_flight", "pull");
  if (pair === "sent/none" && pull.tx !== null) return at("in_flight", "settle");
  if (pair === "failed/none") return at("not_paid");
  if (pair === "confirmed/none") return at("in_flight", "pay");
  if (pair === "confirmed/rejected_before_send") {
    if (returned.phase === "confirmed" && returned.tx !== null) return at("not_paid");
    if (returned.phase === "none" || returned.phase === "failed" || (returned.phase === "sent" && returned.tx !== null)) return at("in_flight", "settle");
  }
  if (pair === "confirmed/settled") {
    if (delivery?.state === "delivered") return at("delivered");
    if (delivery?.state === "not_delivered") return at("not_delivered", null, { state: row.refundable ? "unknown" : "none", units: "0", tx: "", by_ms: nowMs });
  }
  return at("unknown");
}

/** Over for good: no money went to this shop, or it was paid, delivered nothing and has no refund to wait for. */
const isOver = (a: Attempt): boolean => a.state === "not_paid" || (a.state === "not_delivered" && a.refund?.state === "none");

/**
 * Takes one goal one step further and sends at most one thing. A shop is written to the goal before the first call for it,
 * and the next shop is chosen only after the last one is known to be unpaid, or paid without a delivery and without a refund to wait for.
 * A shop that was already written gets a pull or a payment only while every shop before it is still over in that sense.
 * After `deadline_ms` nothing new is pulled or paid. Money that a shop refused still goes back to the owner, and money that
 * was pulled but not yet offered to a shop is left for a person (`attempt_late`).
 */
export async function runGoalStep(input: GoalInput, clock: { nowMs: number }): Promise<GoalStepResult> {
  try {
    return await step(input, clock.nowMs);
  } catch (e) {
    if (e instanceof Stop) return { ok: false, reason: e.reason, ...(e.tx ? { tx: e.tx } : {}) };
    return { ok: false, reason: "unreadable_input" };
  }
}

async function step(input: GoalInput, nowMs: number): Promise<GoalStepResult> {
  const { goalStore, jobStore, chain, seller, delivery, candidates } = input;
  const terms = { ...input.terms };
  const goal = { ...input.goal };
  const terms_id = termsId(terms);
  if (!Number.isSafeInteger(nowMs)) throw new Stop("unreadable_input");
  if (!goalOk(goal)) throw new Stop("goal_invalid");
  if (goal.network !== networkForTerms(terms) || goal.token.toLowerCase() !== terms.token.toLowerCase()) throw new Stop("goal_terms_mismatch");

  const stored = structuredClone(await ask("goal_store_unreadable", () => goalStore.read(goal.id)));
  if (stored !== null && !recordOk(stored)) throw new Stop("goal_record_invalid");
  if (stored !== null && stored.terms_id !== terms_id) throw new Stop("terms_changed");
  if (stored !== null && GOAL_KEYS.some((k) => stored.goal[k] !== goal[k])) throw new Stop("goal_changed");
  let record: GoalRecord = stored ?? { v: 1, rev: 0, terms_id, goal, attempts: [], finished: null };

  const save = async (change: Partial<Pick<GoalRecord, "attempts" | "finished">>): Promise<void> => {
    const next = { ...record, ...change, rev: record.rev + 1 };
    let written: unknown = null;
    try {
      written = await goalStore.compareAndSwap(record.rev === 0 ? null : record.rev, structuredClone(next));
    } catch {
      // Whether it was written is not known, so nothing is done after it.
    }
    if (written !== true) throw new Stop(written === false ? "goal_store_changed" : "goal_store_unreadable");
    record = next;
  };
  const result = (did: Extract<GoalStepResult, { ok: true }>["did"], next: GoalNext): GoalStepResult => ({ ok: true, did, next, record: record.rev === 0 ? null : structuredClone(record) });
  const readOne = async (row: GoalAttempt) => {
    const job = structuredClone(await ask("store_unreadable", () => jobStore.read(row.job_id)));
    if (job !== null && (job.terms_id !== terms_id || job.job.id !== row.job_id || job.job.url !== row.url || job.job.pay_to !== row.pay_to || String(job.job.units) !== row.price_units)) throw new Stop("job_changed");
    const hint = job?.pay.phase === "settled" ? await ask("delivery_unreadable", () => delivery.read(row.job_id)) : null;
    return { job, ...readAttempt(row, job, hint, nowMs) };
  };
  const readAll = async () => {
    const all = [];
    for (const row of record.attempts) all.push(await readOne(row));
    return all;
  };
  /** What the attempts alone decide. Null when it is time to choose a shop. */
  const settled = async (attempts: Attempt[]): Promise<GoalNext | null> => {
    const plan = planNext({ goal, attempts, candidates: [] }, { nowMs });
    // One shop delivered while a transfer for another is still open. The goal is not closed before that money is accounted for.
    if (plan.next === "done" && attempts.some((a) => a.state === "in_flight")) {
      return nowMs < goal.deadline_ms ? { next: "wait", until_ms: goal.deadline_ms, why: "in_flight" } : { next: "ask_human", reason: "attempt_late" };
    }
    if (plan.next === "done") await save({ finished: { candidate_id: plan.candidate_id, spent_units: plan.spent_units!, remaining_units: plan.remaining_units! } });
    if (plan.next === "buy" || (plan.next === "stop" && plan.reason === "no_candidate")) return null;
    return plan;
  };

  // Two calls at once can close the goal while a pull for another shop is still on its way. That money is accounted for first.
  // Nothing is pulled or paid here.
  if (record.finished !== null) {
    // Every open transfer gets its turn, so one without a receipt does not hold back what another shop refused.
    for (const [at, before] of (await readAll()).entries()) {
      if (before.step !== "settle") continue;
      const open = record.attempts[at]!;
      const out = await runOneStep({ store: jobStore, chain, seller, terms, job: { id: open.job_id, units: BigInt(open.price_units), pay_to: open.pay_to, url: open.url } }, { nowMs });
      if (!out.ok) throw new Stop(out.reason, out.tx);
      const did = out.did === "nothing" ? "nothing" : "stepped_job";
      if ((await readOne(open)).job?.returned.phase === "failed") return result(did, { next: "ask_human", reason: "return_failed" });
      if (did === "stepped_job") return result(did, { next: "continue" });
    }
    const rows = await readAll();
    // Where the money of a shop is must be known. A paid shop without a delivery note is no open money.
    if (rows.some((one) => one.attempt.state === "unknown" && one.job?.pay.phase !== "settled")) return result("nothing", { next: "ask_human", reason: "attempt_unknown" });
    if (rows.some((one) => one.step === "settle")) return result("nothing", nowMs < goal.deadline_ms ? { next: "wait", until_ms: goal.deadline_ms, why: "in_flight" } : { next: "ask_human", reason: "attempt_late" });
    // Pulled, and never offered to its shop.
    if (rows.some((one) => one.step === "pay")) return result("nothing", { next: "ask_human", reason: "earlier_attempt_changed" });
    return result("nothing", { next: "done", ...record.finished });
  }

  let all = await readAll();
  const row = record.attempts.at(-1);
  const now = all.at(-1);
  if (row && now?.step) {
    const late = nowMs >= goal.deadline_ms;
    const before = all.slice(0, -1).map((a) => a.attempt);
    if (now.step !== "settle" && !before.every(isOver)) {
      // Nothing was pulled for the last shop yet, so the shops before it decide alone. Money that was pulled is left for a person.
      const said = now.step === "pull" ? await settled(before) : null;
      return result("nothing", said ?? { next: "ask_human", reason: "earlier_attempt_changed" });
    }
    if (late && now.step === "pull") return result("nothing", { next: "stop", reason: "deadline" });
    if (!(late && now.step === "pay")) {
      const out = await runOneStep({ store: jobStore, chain, seller, terms, job: { id: row.job_id, units: BigInt(row.price_units), pay_to: row.pay_to, url: row.url } }, { nowMs });
      if (!out.ok) throw new Stop(out.reason, out.tx);
      if (now.step === "pay" && out.did === "nothing") return result("nothing", { next: "ask_human", reason: "approval_over" });
      all = await readAll();
      const after = all.at(-1)!;
      const did = out.did === "nothing" ? "nothing" : "stepped_job";
      if (after.job?.returned.phase === "failed") return result(did, { next: "ask_human", reason: "return_failed" });
      // A transfer that was just sent is read at once. Without a receipt yet, the plan below says to wait.
      if (after.step && did === "stepped_job") return result(did, { next: "continue" });
      return result(did, (await settled(all.map((a) => a.attempt))) ?? { next: "continue" });
    }
  }

  const attempts = all.map((a) => a.attempt);
  const ended = await settled(attempts);
  if (ended) return result("nothing", ended);
  const list = structuredClone(await ask("candidates_unreadable", () => candidates()));
  if (!Array.isArray(list)) throw new Stop("candidates_unreadable");
  const plan = planNext({ goal, attempts, candidates: list }, { nowMs });
  if (plan.next !== "buy") return result("nothing", plan);
  const pick = list.find((c: Candidate | null) => c?.id === plan.candidate_id);
  if (!pick) throw new Stop("candidate_invalid");
  const pay_to = `0x${pick.pay_to.replace(/^0x/i, "").toLowerCase()}` as Hex;
  if (!ADDRESS.test(pay_to)) throw new Stop("candidate_invalid");
  await save({ attempts: [...record.attempts, { candidate_id: pick.id, url: pick.url, pay_to, price_units: pick.price_units, refundable: pick.refundable === true, job_id: jobIdOf(goal.id, pick.id) }] });
  return result("recorded_attempt", { next: "continue" });
}

/** A goal store in one folder on one disk. Use one folder for one `termsId`, and not the folder of the jobs. */
export function goalFileStore(input: { folder: string; termsId: string }): GoalStore {
  const { read, write } = revisionFiles(input.folder, (text, name, rev): GoalRecord => {
    const r = JSON.parse(text) as GoalRecord;
    if (typeof r !== "object" || r === null || !recordOk(r) || r.terms_id !== input.termsId || r.rev !== rev || nameOf(r.goal.id) !== name) throw new Error("store_row_invalid");
    return r;
  });
  return { read, compareAndSwap: (expectedRev, next) => write(next.goal.id, expectedRev, JSON.stringify(next)) };
}

export function networkForTerms(terms: Pick<ValidatedOneApprovalTerms, "chain_id">): string {
  const profile = Object.values(CHAIN_PROFILES).find((p) => p.chainId === terms.chain_id);
  if (!profile) throw new Stop("unsupported_chain");
  return profile.network;
}
