import { readAttempt, type GoalStore } from "./goal-run.js";
import type { JobChain, JobRecord, JobStore } from "./run.js";
import { termsId } from "./terms.js";
import type { ValidatedOneApprovalTerms } from "./types.js";

type Hex = `0x${string}`;

export type TriedStatus = "not_paid" | "paid_delivered" | "paid_not_delivered" | "paid_delivery_unknown" | "payment_unknown" | "in_progress";
/** Amounts are what the chain shows for that transaction, in units of the token. Null means unknown, never zero. */
export type TriedShop = {
  url: string;
  pay_to: string;
  price_units: string;
  status: TriedStatus;
  pulled_units: string | null;
  paid_units: string | null;
  returned_units: string | null;
  pull_tx: string | null;
  pay_tx: string | null;
  return_tx: string | null;
  answer: { sha256: string; bytes: number } | null;
};
export type GoalSheet = {
  goal_id: string;
  finished: boolean;
  tried: TriedShop[];
  /** Null when one amount it needs is unknown. */
  totals: {
    approved_units: string;
    paid_to_shops_units: string | null;
    returned_to_owner_units: string | null;
    /** Pulled from the owner, and neither paid nor returned. */
    held_by_agent_units: string | null;
    left_units: string | null;
  };
};

const text = (v: bigint | null): string | null => (v === null ? null : String(v));
const sum = (all: readonly (bigint | null)[]): bigint | null => all.reduce((a, b) => (a === null || b === null ? null : a + b), 0n);

function statusOf(state: ReturnType<typeof readAttempt>["attempt"]["state"], job: JobRecord | null): TriedStatus {
  if (state === "not_paid") return "not_paid";
  if (state === "in_flight") return "in_progress";
  if (state === "delivered") return "paid_delivered";
  if (state === "not_delivered") return "paid_not_delivered";
  return job?.pay.phase === "settled" ? "paid_delivery_unknown" : "payment_unknown";
}

/**
 * What one goal did: every shop that was tried, what each was paid, and where the money is. It only reads.
 * A refund that a shop sends later is not looked for.
 */
export async function goalSheet(input: {
  goalId: string;
  terms: ValidatedOneApprovalTerms;
  goalStore: Pick<GoalStore, "read">;
  jobStore: Pick<JobStore, "read">;
  delivery: {
    read: (jobId: string) => Promise<{ state: "delivered" | "not_delivered" | "unknown" } | null>;
    readAnswer: (jobId: string) => Promise<{ sha256: string; bytes: number } | null>;
  };
  chain: Pick<JobChain, "movedUnits">;
}): Promise<{ ok: true; sheet: GoalSheet } | { ok: false; reason: string }> {
  const { goalId, terms, goalStore, jobStore, delivery, chain } = input;
  const moved = async (tx: string | null, from: Hex, to: Hex): Promise<bigint | null> => {
    if (tx === null) return null;
    const units = await chain.movedUnits(tx as Hex, { token: terms.token, from, to }).catch(() => "unknown" as const);
    return units === "unknown" ? null : units;
  };
  let reason = "goal_unreadable";
  try {
    const record = await goalStore.read(goalId);
    if (record === null || record.goal.id !== goalId) return { ok: false, reason: "goal_not_found" };
    if (record.terms_id !== termsId(terms)) return { ok: false, reason: "terms_changed" };
    const rows = [];
    for (const row of record.attempts) {
      reason = "job_unreadable";
      const job = await jobStore.read(row.job_id);
      if (job !== null && (job.terms_id !== record.terms_id || job.job.id !== row.job_id || job.job.url !== row.url || job.job.pay_to !== row.pay_to)) return { ok: false, reason: "job_changed" };
      reason = "delivery_unreadable";
      const paid = job?.pay.phase === "settled";
      const hint = paid ? await delivery.read(row.job_id) : null;
      const answer = paid ? await delivery.readAnswer(row.job_id) : null;
      const { pull, pay, returned } = job ?? { pull: { phase: "none", tx: null }, pay: { phase: "none", ref: null }, returned: { phase: "none", tx: null } };
      // A transfer that was sent and not read back is unknown. Whether the goods arrived does not change an amount.
      const pulledUnits = pull.phase === "none" || pull.phase === "failed" ? 0n : pull.phase === "confirmed" ? await moved(pull.tx, terms.owner, terms.spender) : null;
      const paidUnits = pay.phase === "none" || pay.phase === "rejected_before_send" ? 0n : pay.phase === "settled" ? await moved(pay.ref, terms.spender, row.pay_to) : null;
      const returnedUnits = returned.phase === "none" || returned.phase === "failed" ? 0n : returned.phase === "confirmed" ? await moved(returned.tx, terms.spender, terms.owner) : null;
      const status = statusOf(readAttempt(row, job, hint, 0).attempt.state, job);
      rows.push({ row, status, pulledUnits, paidUnits, returnedUnits, answer, pull_tx: pull.tx, pay_tx: pay.ref, return_tx: returned.tx });
    }
    const pulled = sum(rows.map((r) => r.pulledUnits));
    const paid = sum(rows.map((r) => r.paidUnits));
    const returned = sum(rows.map((r) => r.returnedUnits));
    const held = pulled === null || paid === null || returned === null ? null : pulled - paid - returned;
    const left = pulled === null || returned === null ? null : BigInt(record.goal.total_units) - pulled + returned;
    return {
      ok: true,
      sheet: {
        goal_id: goalId,
        finished: record.finished !== null,
        tried: rows.map((r) => ({
          url: r.row.url, pay_to: r.row.pay_to, price_units: r.row.price_units, status: r.status,
          pulled_units: text(r.pulledUnits), paid_units: text(r.paidUnits), returned_units: text(r.returnedUnits),
          pull_tx: r.pull_tx, pay_tx: r.pay_tx, return_tx: r.return_tx, answer: r.answer,
        })),
        totals: {
          approved_units: record.goal.total_units,
          paid_to_shops_units: text(paid),
          returned_to_owner_units: text(returned),
          held_by_agent_units: text(held),
          left_units: text(left),
        },
      },
    };
  } catch {
    return { ok: false, reason };
  }
}
