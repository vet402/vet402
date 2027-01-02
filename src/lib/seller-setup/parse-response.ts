import { readBodyCappedDetailed } from "@/lib/net/read-capped";
import { PROTECT_SIGNUP_READ402_MAX_BODY_BYTES } from "@/lib/protect-signup/request-body";
import { SELLER_SETUP_GENERIC_ERROR, SELLER_SETUP_NETWORK_ERROR, SELLER_SETUP_STEP_COPY, SELLER_SETUP_UNREADABLE_ANSWER } from "@/lib/seller-setup/copy";
import type { Next, SetupPart, Step, StepState } from "@/lib/seller-setup/plan";

const PARTS: SetupPart[] = ["terms", "protect", "receipts", "invoices", "test_buy"];
const STATES = new Set<StepState>(["done", "todo", "blocked", "unread", "not_open"]);
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isStep(v: unknown): v is Step {
  if (!isObject(v)) return false;
  const part = v.part;
  const state = v.state;
  const reason = v.reason;
  if (
    typeof part !== "string" || !PARTS.includes(part as SetupPart) ||
    typeof state !== "string" || !STATES.has(state as StepState) ||
    typeof reason !== "string" || !Object.hasOwn(SELLER_SETUP_STEP_COPY, reason)
  ) {
    return false;
  }
  // The table shows the state and the reason side by side, so a pair that contradicts itself is not shown.
  if ((state === "done") !== (reason === "ok")) return false;
  if ((state === "unread") !== (reason === "unread")) return false;
  if ((state === "blocked") !== (reason === "needs_terms")) return false;
  return (state === "not_open") === (reason === "skipped" || reason === "not_open" || reason === "takes_no_new_shops");
}

/** The same rule as sellerSetup: the first part to do, or else the first part that was not read. */
function isNext(v: unknown, steps: Step[]): v is Next {
  if (!isObject(v)) return false;
  const open = steps.find((s) => s.state === "todo") ?? steps.find((s) => s.state === "unread");
  if (!open) return v.done === true && Object.keys(v).length === 1;
  return v.part === open.part && v.action === (open.state === "todo" ? "do" : "read_again") && Object.keys(v).length === 2;
}

export type SellerSetupSuccess = {
  url: string;
  method: string;
  read_at: string;
  next: Next;
  steps: Step[];
};

export type SellerSetupParseResult = { ok: true; value: SellerSetupSuccess } | { ok: false };

/** Validates a JSON success body from POST /api/v1/sellers/setup. */
export function parseSellerSetupSuccess(body: unknown): SellerSetupParseResult {
  if (!isObject(body)) return { ok: false };
  const url = body.url;
  const method = body.method;
  const read_at = body.read_at;
  const stepsRaw = body.steps;
  if (typeof url !== "string" || typeof method !== "string" || typeof read_at !== "string") return { ok: false };
  if (!Array.isArray(stepsRaw) || stepsRaw.length !== PARTS.length) return { ok: false };
  const steps: Step[] = [];
  for (const row of stepsRaw) {
    if (!isStep(row)) return { ok: false };
    steps.push(row);
  }
  const order = PARTS.every((p, i) => steps[i]?.part === p);
  if (!order) return { ok: false };
  const next = body.next;
  if (!isNext(next, steps)) return { ok: false };
  return { ok: true, value: { url, method, read_at, next, steps } };
}

export type SetupRequest = { url: string; method: string; skip: ("receipts" | "invoices")[] };
/** The answer to one request, or the reason there is none. It names the request it belongs to. */
export type SetupAnswer = { url: string; method: string } & ({ success: SellerSetupSuccess } | { error: string });

const MAX_BYTES = PROTECT_SIGNUP_READ402_MAX_BODY_BYTES;

export async function sendSellerSetup(req: SetupRequest, fetchImpl: typeof fetch = fetch): Promise<SetupAnswer> {
  const of = { url: req.url, method: req.method };
  let res: Response;
  try {
    res = await fetchImpl("/api/v1/sellers/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...of, ...(req.skip.length > 0 ? { skip: req.skip } : {}) }),
    });
  } catch {
    return { ...of, error: SELLER_SETUP_NETWORK_ERROR };
  }
  let body: unknown = null;
  try {
    const read = await readBodyCappedDetailed(res, MAX_BYTES + 1);
    if (!read.error && read.bytes <= MAX_BYTES) body = JSON.parse(read.text);
  } catch {
    // A body that is not JSON stays null.
  }
  if (res.ok) {
    const parsed = parseSellerSetupSuccess(body);
    return parsed.ok ? { ...of, success: parsed.value } : { ...of, error: SELLER_SETUP_UNREADABLE_ANSWER };
  }
  const message = isObject(body) && typeof body.message === "string" ? body.message : SELLER_SETUP_GENERIC_ERROR;
  const wait = res.status === 429 ? Number(res.headers.get("retry-after") ?? "60") : 0;
  return { ...of, error: wait > 0 ? `${message} Try again in ${wait} seconds.` : message };
}
