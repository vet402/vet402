/**
 * One purchase, read from separate records, put on one sheet and compared.
 *
 * The caller gathers the parts: the signed price, the vet402 answer read before paying, the human
 * approval, the transfer read on the chain, the answer received, the delivery proof and the refund.
 * Each part the caller does not hold is null. This file compares them and says what agrees, what
 * differs and what was not compared. It reads nothing, checks no signature and has no clock.
 */
import { createHash } from "node:crypto";
import { roleDecisionJcsSerialize } from "../role-decision-jcs.js";

export const PURCHASE_SHEET_VERSION = 1 as const;

/** The buyer's clock, the clock of vet402 and block times differ by seconds. Block times are whole seconds. */
export const CLOCK_SLACK_MS = 30_000;

export type SignatureCheck = "valid" | "invalid" | "not_checked";
export type SheetOffer = { url: string; method: string; network: string; asset: string; pay_to: string; amount: string; at_ms: number };
export type SheetDecision = { url: string; method: string; network: string; verdict: string; as_of_ms: number; signature: SignatureCheck };
export type SheetApproval = { network: string; asset: string; pay_to: string; max_amount: string; tx: string | null; at_ms: number; signature: SignatureCheck };
export type SheetTransfer = { network: string; tx: string; asset: string; from: string; to: string; amount: string; at_ms: number; final: boolean };
/** `sha256` and `bytes` are null when the caller does not know them. */
export type SheetAnswer = { status: number; sha256: string | null; bytes: number | null; at_ms: number };
export type SheetDeliveryProof = { url: string; tx: string; body_sha256: string; at_ms: number; signature: SignatureCheck };

export type PurchaseParts = {
  offer: SheetOffer;
  decision: SheetDecision | null;
  approval: SheetApproval | null;
  payment: SheetTransfer | null;
  answer: SheetAnswer | null;
  delivery_proof: SheetDeliveryProof | null;
  /** "none" when the caller looked for a refund and found none. null when nobody looked. */
  refund: SheetTransfer | "none" | null;
};

const PARTS = ["offer", "decision", "approval", "payment", "answer", "delivery_proof", "refund"] as const;
export type SheetPart = (typeof PARTS)[number];
/** `none_found` is used by the refund line only. */
export type LineState = "missing" | "none_found" | "differs" | "not_checked" | "agrees";
export type SheetLine = { part: SheetPart; state: LineState; compared: string[]; differs: string[] };
export type SheetOutcome =
  | "contradicts"
  | "refunded"
  | "partly_refunded"
  | "delivered"
  | "paid_not_delivered"
  | "paid_answer_unknown"
  | "not_proven";
export type PurchaseSheet = {
  v: typeof PURCHASE_SHEET_VERSION;
  lines: SheetLine[];
  outcome: SheetOutcome;
  /** null when the parts do not show the amount. Never "0" for an unknown amount. */
  paid_units: string | null;
  returned_units: string | null;
  kept_by_shop_units: string | null;
  sheet_sha256: string;
};
export type PurchaseSheetResult = { ok: true; sheet: PurchaseSheet } | { ok: false; problems: string[] };

// ---- reading the input ----

type Check = (value: unknown) => boolean;
const matches = (pattern: RegExp): Check => (value) => typeof value === "string" && pattern.test(value);
const text = matches(/^[\x21-\x7e]{1,256}$/);
const url: Check = (value) => typeof value === "string" && /^https:\/\/[^\s#\\]{1,2000}$/.test(value) && URL.canParse(value);
const network = matches(/^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/);
const units = matches(/^(0|[1-9][0-9]{0,77})$/);
const moved = matches(/^[1-9][0-9]{0,77}$/);
const sha256 = matches(/^[0-9a-f]{64}$/);
const whole: Check = (value) => Number.isSafeInteger(value) && (value as number) >= 0 && !Object.is(value, -0);
const status: Check = (value) => whole(value) && (value as number) >= 100 && (value as number) <= 599;
const signature = matches(/^(valid|invalid|not_checked)$/);
const method = matches(/^[A-Z]{1,16}$/);
const bool: Check = (value) => typeof value === "boolean";
const orNull = (check: Check): Check => (value) => value === null || check(value);

const transfer = { network, tx: text, asset: text, from: text, to: text, amount: moved, at_ms: whole, final: bool };
const FIELDS: Record<SheetPart, Record<string, Check>> = {
  offer: { url, method, network, asset: text, pay_to: text, amount: moved, at_ms: whole },
  decision: { url, method, network, verdict: text, as_of_ms: whole, signature },
  approval: { network, asset: text, pay_to: text, max_amount: units, tx: orNull(text), at_ms: whole, signature },
  payment: transfer,
  answer: { status, sha256: orNull(sha256), bytes: orNull(whole), at_ms: whole },
  delivery_proof: { url, tx: text, body_sha256: sha256, at_ms: whole, signature },
  refund: transfer,
};
/** EVM addresses and transaction ids mean the same in either case. Base58 ids do not. */
const CASELESS = /^0[xX]([0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/;
const ID_FIELDS = new Set(["asset", "pay_to", "tx", "from", "to"]);

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Copies each value once, so a later read cannot see another one. */
function readParts(input: unknown): { parts: PurchaseParts } | { problems: string[] } {
  if (!isPlain(input)) return { problems: ["input"] };
  const problems = Object.keys(input).filter((key) => !(PARTS as readonly string[]).includes(key)).map((key) => `unknown:${key}`);
  const parts: Record<string, unknown> = {};
  for (const part of PARTS) {
    const raw = input[part];
    if (raw === null && part !== "offer") parts[part] = null;
    else if (raw === "none" && part === "refund") parts[part] = "none";
    else if (!isPlain(raw)) problems.push(part);
    else {
      const fields = FIELDS[part];
      const copy: Record<string, unknown> = {};
      for (const key of Object.keys(raw)) if (!Object.hasOwn(fields, key)) problems.push(`${part}.${key}`);
      for (const [key, check] of Object.entries(fields)) {
        const value = raw[key];
        if (!check(value)) problems.push(`${part}.${key}`);
        copy[key] = ID_FIELDS.has(key) && typeof value === "string" && CASELESS.test(value) ? value.toLowerCase() : value;
      }
      parts[part] = copy;
    }
  }
  return problems.length > 0 ? { problems } : { parts: parts as unknown as PurchaseParts };
}

// ---- comparing ----

/** One row per comparison: the field's name and whether the two records agree. */
type Row = [name: string, agrees: boolean];

function line(part: SheetPart, rows: Row[], open: { signature?: SignatureCheck; final?: boolean }): SheetLine {
  const differs = rows.filter(([, agrees]) => !agrees).map(([name]) => name);
  if (open.signature === "invalid") differs.push("signature");
  const unproven = rows.length === 0 || open.signature === "not_checked" || open.final === false;
  return { part, state: differs.length > 0 ? "differs" : unproven ? "not_checked" : "agrees", compared: rows.map(([name]) => name), differs };
}

function compare(p: PurchaseParts): SheetLine[] {
  const { offer, decision, approval, payment, answer, delivery_proof: proof, refund } = p;
  const missing = (part: SheetPart): SheetLine => ({ part, state: "missing", compared: [], differs: [] });
  const notAfterPayment = (ms: number): boolean => payment === null || ms <= payment.at_ms + CLOCK_SLACK_MS;
  const ifPaid = (...rows: Row[]): Row[] => (payment === null ? [] : rows);
  return [
    // The other lines are read against the offer, so it has nothing to differ from.
    { part: "offer", state: "agrees", compared: [], differs: [] },
    decision === null ? missing("decision") : line("decision", [
      ["url", decision.url === offer.url],
      ["method", decision.method === offer.method],
      ["network", decision.network === offer.network],
      ...ifPaid(["as_of_ms", notAfterPayment(decision.as_of_ms)]),
    ], decision),
    approval === null ? missing("approval") : line("approval", [
      ["network", approval.network === offer.network],
      ["asset", approval.asset === offer.asset],
      ["pay_to", approval.pay_to === offer.pay_to],
      ["max_amount", BigInt(offer.amount) <= BigInt(approval.max_amount)],
      ...ifPaid(["at_ms", notAfterPayment(approval.at_ms)]),
      ...(approval.tx === null ? [] : ifPaid(["tx", approval.tx === payment?.tx])),
    ], approval),
    payment === null ? missing("payment") : line("payment", [
      ["network", payment.network === offer.network],
      ["asset", payment.asset === offer.asset],
      ["to", payment.to === offer.pay_to],
      ["amount", payment.amount === offer.amount],
      ["at_ms", payment.at_ms + CLOCK_SLACK_MS >= offer.at_ms],
    ], payment),
    answer === null ? missing("answer") : line("answer", [["at_ms", answer.at_ms >= offer.at_ms]], {}),
    proof === null ? missing("delivery_proof") : line("delivery_proof", [
      ["url", proof.url === offer.url],
      ["at_ms", proof.at_ms + CLOCK_SLACK_MS >= offer.at_ms],
      ...ifPaid(["tx", proof.tx === payment?.tx]),
      ...(answer === null || answer.sha256 === null ? [] : [["body_sha256", proof.body_sha256 === answer.sha256] as Row]),
    ], proof),
    refund === null ? missing("refund")
      : refund === "none" ? { part: "refund", state: "none_found", compared: [], differs: [] }
      : line("refund", payment === null ? [] : [
        ["network", refund.network === payment.network],
        ["asset", refund.asset === payment.asset],
        ["from", refund.from === payment.to],
        ["to", refund.to === payment.from],
        ["amount", BigInt(refund.amount) <= BigInt(payment.amount)],
        ["tx", refund.tx !== payment.tx],
        ["at_ms", refund.at_ms >= payment.at_ms],
      ], refund),
  ];
}

function outcomeOf(p: PurchaseParts, lines: SheetLine[], returned: string | null): SheetOutcome {
  const state = (part: SheetPart): LineState => lines[PARTS.indexOf(part)].state;
  if (lines.some((one) => one.state === "differs")) return "contradicts";
  if (p.payment === null || state("payment") !== "agrees") return "not_proven";
  if (state("refund") === "agrees") return returned === p.payment.amount ? "refunded" : "partly_refunded";
  if (p.answer === null) return "paid_answer_unknown";
  return p.answer.status >= 200 && p.answer.status <= 299 ? "delivered" : "paid_not_delivered";
}

export function purchaseSheet(input: unknown): PurchaseSheetResult {
  try {
    const read = readParts(input);
    if ("problems" in read) return { ok: false, problems: read.problems };
    const { parts } = read;
    const lines = compare(parts);
    const agrees = (part: SheetPart): boolean => lines[PARTS.indexOf(part)].state === "agrees";
    const paid = parts.payment !== null && agrees("payment") ? parts.payment.amount : null;
    const returned = parts.refund === "none" ? "0" : parts.refund !== null && agrees("refund") ? parts.refund.amount : null;
    const body = {
      v: PURCHASE_SHEET_VERSION,
      lines,
      outcome: outcomeOf(parts, lines, returned),
      paid_units: paid,
      returned_units: returned,
      kept_by_shop_units: paid === null || returned === null ? null : String(BigInt(paid) - BigInt(returned)),
    };
    const sheet_sha256 = createHash("sha256").update(roleDecisionJcsSerialize({ parts, ...body }), "utf8").digest("hex");
    return { ok: true, sheet: { ...body, sheet_sha256 } };
  } catch {
    return { ok: false, problems: ["input"] };
  }
}
