import type { BuyToolInput, BuyToolOutput } from "./buy-tool-types.js";
import type { ProtectChild } from "./protect-child.js";

const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const BODY_MAX_UTF8 = 65_536;

/** An input that was refused before anything was read or paid. */
export class BuyInputError extends Error {}

type Request = Pick<BuyToolInput, "url" | "body" | "headers"> & { method?: string };

/** What the seller is asked for. A purchase that names an earlier one with `buy_again` is of the same request. */
export function requestKey(input: Request): string {
  const headers = Object.entries(input.headers ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify([input.method ?? "GET", input.url, input.body ?? null, headers]);
}

const purchaseKey = (input: BuyToolInput): string => `${requestKey(input)}\0${input.buy_again?.toLowerCase() ?? ""}`;

function hasUnpairedSurrogate(body: string): boolean {
  for (let i = 0; i < body.length; i += 1) {
    const c = body.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = body.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}

/** S8 body rules (first version: validated, not sent to Protect). */
export function validateBuyBody(method: string, body: string | undefined): string | null {
  if (method === "GET" && body !== undefined) return "GET must not include body.";
  if (body === undefined) return null;
  if (typeof body !== "string") return "body must be a string.";
  if (body.length === 0) return "body must not be empty.";
  if (hasUnpairedSurrogate(body)) return "body has an unmatched surrogate.";
  try {
    JSON.parse(body);
  } catch {
    return "body must be JSON text.";
  }
  if (Buffer.byteLength(body, "utf8") > BODY_MAX_UTF8) return "body is too large.";
  return null;
}

export function validateBuyAgain(input: BuyToolInput): string | null {
  if (input.buy_again === undefined) return null;
  if (typeof input.buy_again !== "string" || !HASH_RE.test(input.buy_again)) {
    return "buy_again must be a payment_info_hash (0x plus 64 hex digits).";
  }
  return null;
}

export function fieldsOf(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || "error" in raw) return null;
  return raw as Record<string, unknown>;
}

export function normalizeBuyAgain(input: BuyToolInput): string | null {
  return typeof input.buy_again === "string" && HASH_RE.test(input.buy_again) ? input.buy_again : null;
}

let sharedChild: ProtectChild | null = null;
let startingChild: Promise<ProtectChild | null> | null = null;
let lastChildFailAt = 0;
const CHILD_COOLDOWN_MS = 400;

const running = new Map<string, Promise<BuyToolOutput>>();
const queues = new Map<string, Promise<unknown>>();

export function shareRunning(input: BuyToolInput, work: () => Promise<BuyToolOutput>): Promise<BuyToolOutput> {
  const key = JSON.stringify([purchaseKey(input), input.refund ?? "preferred", input.max_usd, input.max_content_chars ?? null, input.content_type ?? null]);
  const same = running.get(key);
  if (same !== undefined) return same;
  const mine = work().finally(() => running.delete(key));
  running.set(key, mine);
  return mine;
}

/** Runs the work for one key one after the other. */
export async function inOrder<T>(key: string, work: () => Promise<T>): Promise<T> {
  const mine = (queues.get(key) ?? Promise.resolve()).then(work, work);
  queues.set(key, mine);
  try {
    return await mine;
  } finally {
    if (queues.get(key) === mine) queues.delete(key);
  }
}

/** Answers of `protect_pay` that ran out of time. `final` is false while the answer is still awaited. */
type Late = { request: string; out: BuyToolOutput; final: boolean };
const lateAnswers = new Map<string, Late>();

/** `open` is what is told until the answer is there. Null from `answer`: it will not come, so the next call decides anew. */
export function holdLateAnswer(input: BuyToolInput, open: BuyToolOutput, answer: Promise<BuyToolOutput | null>): void {
  const key = purchaseKey(input);
  const mine: Late = { request: requestKey(input), out: open, final: false };
  lateAnswers.set(key, mine);
  void answer.catch(() => null).then((out) => {
    if (out === null) {
      if (lateAnswers.get(key) === mine) lateAnswers.delete(key);
      return;
    }
    mine.out = out;
    mine.final = true;
  });
}

function take(key: string, late: Late): BuyToolOutput {
  if (late.final) lateAnswers.delete(key);
  return late.out;
}

export function takeLateAnswer(input: BuyToolInput): BuyToolOutput | null {
  const key = purchaseKey(input);
  const late = lateAnswers.get(key);
  return late === undefined ? null : take(key, late);
}

export function takeLateAnswerOfRequest(input: Request): BuyToolOutput | null {
  const request = requestKey(input);
  const found = [...lateAnswers].find(([, late]) => late.request === request);
  return found === undefined ? null : take(...found);
}

export function getSharedChild(): ProtectChild | null {
  return sharedChild;
}

export function setSharedChild(child: ProtectChild | null): void {
  sharedChild = child;
}

export function getStartingChild(): Promise<ProtectChild | null> | null {
  return startingChild;
}

export function setStartingChild(p: Promise<ProtectChild | null> | null): void {
  startingChild = p;
}

export function childCooldownActive(): boolean {
  return Date.now() - lastChildFailAt < CHILD_COOLDOWN_MS;
}

export function markChildFailed(): void {
  lastChildFailAt = Date.now();
}

export function hashFromPay(raw: unknown): string | null {
  const p = fieldsOf(raw);
  const h = p?.paymentInfoHash;
  return typeof h === "string" && HASH_RE.test(h) ? h : null;
}

/** Tests can reset module state. */
export function resetBuyToolStateForTests(): void {
  sharedChild?.close();
  sharedChild = null;
  startingChild = null;
  lastChildFailAt = 0;
  lateAnswers.clear();
  running.clear();
  queues.clear();
}
