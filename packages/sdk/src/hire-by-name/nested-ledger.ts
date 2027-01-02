import type { HoldState, Ledger, LedgerFacts, LedgerFail, LedgerFailReason, LedgerOp, LedgerResult } from "./types.js";

const HOLD_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const AMOUNT_RE = /^(0|[1-9][0-9]{0,77})$/;
const MAX_DEPTH = 3;
const MAX_HOLDS = 1000;
const ROOT = "root";
/** How far the newest hold may be ahead of this clock. Two processes on one ledger rarely agree to the millisecond. */
const CLOCK_SKEW_TOLERANCE_MS = 5_000;

/** Every move a hold can make. An unknown, committed or released hold stays as it is. */
const MOVES: Readonly<Record<Exclude<LedgerOp["kind"], "open">, { from: HoldState; to: HoldState }>> = {
  release_unstarted: { from: "reserved", to: "released" },
  mark_signing: { from: "reserved", to: "signing" },
  commit: { from: "signing", to: "committed" },
  settle_unknown: { from: "signing", to: "unknown" },
};
const STATES: readonly unknown[] = ["reserved", "signing", "committed", "unknown", "released"] satisfies HoldState[];

const fail = (reason: LedgerFailReason): LedgerFail => ({ ok: false, reason });
const isTime = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function amountOf(raw: unknown): bigint | null {
  return typeof raw === "string" && AMOUNT_RE.test(raw) ? BigInt(raw) : null;
}

function holdIdValid(id: unknown): id is string {
  return typeof id === "string" && HOLD_ID_RE.test(id) && id !== ROOT && !(id in Object.prototype);
}

function childrenOf(ledger: Ledger, parent: string): string[] {
  return Object.keys(ledger.holds).filter((id) => ledger.holds[id]!.parent === parent);
}

/** Links from the hold to the root, or null for a missing parent, a loop or a chain that is too deep. */
function depthOf(ledger: Ledger, id: string): number | null {
  let at = id;
  for (let depth = 0; depth <= MAX_DEPTH; depth += 1) {
    if (at === ROOT) return depth;
    if (!Object.hasOwn(ledger.holds, at)) return null;
    at = ledger.holds[at]!.parent;
  }
  return null;
}

/** What is left under a parent. Only a released child gives its amount back. Call it on a countable ledger. */
export function remainingUnder(ledger: Ledger, parent: string): bigint {
  const own = parent === ROOT ? ledger.root.cap_atomic : ledger.holds[parent]!.amount_atomic;
  return childrenOf(ledger, parent).reduce(
    (left, id) => (ledger.holds[id]!.state === "released" ? left : left - BigInt(ledger.holds[id]!.amount_atomic)),
    BigInt(own),
  );
}

/** True when every field can be read and every parent covers its children. Nothing is allowed on any other ledger. */
export function isLedgerCountable(value: unknown): value is Ledger {
  if (!isRecord(value) || value.v !== 1 || !isTime(value.rev) || !isRecord(value.root) || !isRecord(value.holds)) return false;
  const { root } = value;
  if (typeof root.mandate_id !== "string" || root.mandate_id === "") return false;
  if (amountOf(root.cap_atomic) === null || !isTime(root.expires_at_ms)) return false;
  const ids = Object.keys(value.holds);
  if (ids.length > MAX_HOLDS) return false;
  for (const id of ids) {
    const hold = value.holds[id];
    if (!holdIdValid(id) || !isRecord(hold)) return false;
    if (hold.parent !== ROOT && !holdIdValid(hold.parent)) return false;
    const amount = amountOf(hold.amount_atomic);
    if (amount === null || amount === 0n || !STATES.includes(hold.state) || !isTime(hold.created_at_ms)) return false;
  }
  const ledger = value as unknown as Ledger;
  if (ids.some((id) => depthOf(ledger, id) === null)) return false;
  return [ROOT, ...ids].every((parent) => {
    if (remainingUnder(ledger, parent) < 0n) return false;
    if (parent === ROOT) return true;
    // A hold that was split never pays, and one that was given back has nothing running under it.
    const { state } = ledger.holds[parent]!;
    const children = childrenOf(ledger, parent);
    return state === "reserved" || children.length === 0 || (state === "released" && children.every((c) => ledger.holds[c]!.state === "released"));
  });
}

/** Reads every field once. Null for anything that cannot be read, so no later check meets a getter that throws or changes. */
function plainCopy(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch {
    return null;
  }
}

/**
 * The time a step counts with: the newest hold when this clock is a little behind it, so the time never goes back.
 * It is never earlier than the caller's own clock, so nothing expires later than it did.
 */
function clockOf(ledger: Ledger, facts: LedgerFacts): number | null {
  if (typeof facts !== "object" || facts === null || !isTime(facts.now_ms)) return null;
  const newest = Math.max(facts.now_ms, ...Object.values(ledger.holds).map((h) => h.created_at_ms));
  return newest - facts.now_ms > CLOCK_SKEW_TOLERANCE_MS ? null : newest;
}

/** New money may move only while the mandate is in force, by a clock that has not gone back. */
function notInForce(ledger: Ledger, facts: LedgerFacts): LedgerFail | null {
  const now = clockOf(ledger, facts);
  if (now === null) return fail("clock_invalid");
  if (now >= ledger.root.expires_at_ms) return fail("mandate_expired");
  if (facts.revocation === "revoked") return fail("mandate_revoked");
  if (facts.revocation !== "active") return fail("revocation_check_unavailable");
  return null;
}

function withHold(ledger: Ledger, id: string, hold: Ledger["holds"][string]): LedgerResult {
  return { ok: true, ledger: structuredClone({ ...ledger, rev: ledger.rev + 1, holds: { ...ledger.holds, [id]: hold } }) };
}

function open(ledger: Ledger, op: Extract<LedgerOp, { kind: "open" }>, facts: LedgerFacts): LedgerResult {
  const stopped = notInForce(ledger, facts);
  if (stopped !== null) return stopped;
  if (!holdIdValid(op.hold_id)) return fail("hold_id_invalid");
  if (Object.hasOwn(ledger.holds, op.hold_id)) return fail("hold_exists");
  if (Object.keys(ledger.holds).length >= MAX_HOLDS) return fail("too_many_holds");
  const amount = amountOf(op.amount_atomic);
  if (amount === null || amount === 0n) return fail("amount_invalid");
  if (op.parent !== ROOT) {
    if (!Object.hasOwn(ledger.holds, op.parent)) return fail("hold_unknown");
    if (ledger.holds[op.parent]!.state !== "reserved") return fail("hold_state_invalid");
    if (depthOf(ledger, op.parent)! >= MAX_DEPTH) return fail("too_deep");
  }
  const left = remainingUnder(ledger, op.parent);
  if (amount > left) {
    return {
      ok: false,
      reason: op.parent === ROOT ? "parent_budget_exceeded" : "child_budget_exceeded",
      parent_remaining_atomic: left.toString(),
      requested_atomic: amount.toString(),
    };
  }
  return withHold(ledger, op.hold_id, { parent: op.parent, amount_atomic: op.amount_atomic, state: "reserved", created_at_ms: clockOf(ledger, facts)! });
}

/**
 * One step on the ledger. It never changes its input. commit, settle_unknown and release_unstarted record what already
 * happened, so they pass after the mandate ends and need no clock.
 */
export function nestedLedgerApply(rawLedger: unknown, rawOp: LedgerOp, rawFacts: LedgerFacts): LedgerResult {
  const ledger = plainCopy(rawLedger);
  const op = plainCopy(rawOp) as LedgerOp | null;
  const facts = plainCopy(rawFacts) as LedgerFacts;
  if (!isLedgerCountable(ledger) || typeof op !== "object" || op === null) return fail("budget_uncountable");
  if (op.kind === "open") return open(ledger, op, facts);
  const move = Object.hasOwn(MOVES, op.kind) ? MOVES[op.kind] : undefined;
  if (move === undefined) return fail("budget_uncountable");
  if (!Object.hasOwn(ledger.holds, op.hold_id)) return fail("hold_unknown");
  const hold = ledger.holds[op.hold_id]!;
  if (hold.state !== move.from) return fail("hold_state_invalid");
  const children = childrenOf(ledger, op.hold_id);
  if (op.kind === "mark_signing") {
    if (children.length > 0) return fail("hold_has_children");
    const stopped = notInForce(ledger, facts);
    if (stopped !== null) return stopped;
  }
  if (op.kind === "release_unstarted" && children.some((c) => ledger.holds[c]!.state !== "released")) return fail("hold_has_children");
  return withHold(ledger, op.hold_id, { ...hold, state: move.to });
}
