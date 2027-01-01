import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SpendLedgerCallStart, SpendLedgerRow } from "@vet402/sdk";
import { join } from "node:path";
import type { BuyFacts, BuyVerdict, OrderReading, QuoteReading, ProtectNeverUsedFacts } from "./buy-route.js";
import {
  ORDER_UNREAD,
  QUOTE_UNCLEAR,
  protectNeverUsed,
  readProtectOrder,
  readProtectQuote,
  readingsWithoutProtect,
} from "./buy-route.js";
import { earlierPaymentState } from "./earlier-payment.js";
import { resourceDecision, type ResourceDecisionOutcome } from "./resource-decision.js";
import { spendLedgerEarlyRefusal } from "./spend-ledger-notes.js";
import { resolveSpendDirectory, type SpendLedgerSetup } from "./spend-ledger-env.js";
import { PAYMENT_RPC_URL_ENV, type SafePaySigner } from "./safe-pay-tool.js";
import type { ToolPaymentState } from "./paid-content.js";
import type { BuyToolDeps, BuyToolInput } from "./buy-tool-types.js";
import type { ProtectChild } from "./protect-child.js";
import { DEFAULT_CONTENT_CHARS } from "./paid-content.js";
import { fieldsOf, normalizeBuyAgain } from "./buy-tool-state.js";
import { sameWalletAsProtect } from "./buy-tool-wallet.js";

export type BuySnapshot = {
  method: string;
  maxUsd: number;
  maxChars: number;
  setup: SpendLedgerSetup;
  signer: SafePaySigner | null;
  neverFacts: ProtectNeverUsedFacts;
  child: ProtectChild | null;
  protectUnreadable: boolean;
  order: OrderReading;
  quote: QuoteReading;
  earlier: ToolPaymentState;
  boughtBefore: string | null;
  verdict: BuyVerdict;
  readAgain: boolean;
  buyAgain: string | null;
};

function verdictFromOutcome(outcome: ResourceDecisionOutcome): BuyVerdict {
  if (outcome.kind === "uncatalogued") return "no_record";
  const r = outcome.result;
  if (r.degraded || r.spending_halted) return "not_checked";
  if (r.recommendation === "BLOCK") return "block";
  if (r.recommendation === "WARN") return "warn";
  if (r.recommendation === "ALLOW") return "allow";
  return "not_checked";
}

function ledgerState(env: Record<string, string | undefined>, setup: SpendLedgerSetup): BuyFacts["ledger"] {
  if (spendLedgerEarlyRefusal(setup) !== null) return "unreadable";
  const dir = resolveSpendDirectory(env);
  if (dir === null) return "off";
  try {
    readFileSync(join(dir, "ledger-v1.json"));
    return "ok";
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "ENOENT") return "ok";
    return "unreadable";
  }
}

async function readQuote(
  child: ProtectChild | null,
  url: string,
  method: string,
  maxUsd: number,
  protectUnreadable: boolean,
): Promise<QuoteReading> {
  if (protectUnreadable || child === null) return QUOTE_UNCLEAR;
  const r = await child.call("protect_quote", { url, method, max_usd: maxUsd });
  if (r.fault !== null) return QUOTE_UNCLEAR;
  const reading = readProtectQuote(r.answer, maxUsd);
  const deposit = fieldsOf(r.answer)?.deposit_usd;
  if (reading.kind !== "ok" || deposit === undefined || deposit === 0) return reading;
  // This version buys nothing that needs a deposit, and not directly either: a refund is offered there.
  return QUOTE_UNCLEAR;
}

async function readOrder(
  child: ProtectChild | null,
  url: string,
  method: string,
  protectUnreadable: boolean,
): Promise<OrderReading> {
  if (protectUnreadable || child === null) return ORDER_UNREAD;
  const r = await child.call("protect_order", { url, method });
  if (r.fault !== null) return ORDER_UNREAD;
  return readProtectOrder(r.answer);
}

/** What the spend ledger and the chain say of an earlier payment for this request, now. Not read counts as open. */
export async function readEarlier(input: BuyToolInput, deps: BuyToolDeps, setup: SpendLedgerSetup, signer: SafePaySigner | null): Promise<ToolPaymentState> {
  try {
    return (await earlierPaymentState({
      url: input.url,
      method: input.method ?? "GET",
      body: input.body ?? null,
      payer: signer?.address ?? null,
      spendLedger: setup.ledger,
      fetch: deps.fetch,
      ...(deps.env[PAYMENT_RPC_URL_ENV] ? { rpcUrl: deps.env[PAYMENT_RPC_URL_ENV] } : {}),
    })).payment_state;
  } catch {
    return "may_have_paid";
  }
}

/** The settled rows of this request on the spend ledger, of every wallet on it when the wallet is not known. Empty without a ledger file. Throws when they cannot be read. */
async function settledRows(input: BuyToolInput, dir: string, signer: SafePaySigner | null): Promise<SpendLedgerRow[]> {
  const sdk = (await import("@vet402/sdk")) as typeof import("@vet402/sdk");
  let text: string;
  try {
    text = readFileSync(join(dir, "ledger-v1.json"), "utf8");
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "ENOENT") return [];
    throw error;
  }
  const { rows } = JSON.parse(text) as { rows: SpendLedgerRow[] };
  const request = { url: input.url, method: input.method ?? "GET", body: input.body ?? null };
  const keys = new Set<string>();
  const wallets = new Map(rows.map((row) => [`${row.network} ${signer?.address ?? row.payer}`, { network: row.network, payer: signer?.address ?? row.payer }]));
  for (const { network, payer } of wallets.values()) {
    const key = await sdk.paymentRequestKey({ network, payer, resource: input.url, request });
    keys.add(await sdk.spendLedgerRequestKey(key, false, network, payer));
  }
  return rows.filter((row) => keys.has(row.requestKey) && row.state === "settled");
}

/** One purchase on the ledger. `number` is made from the id of its row, and not a payment hash. */
export type BoughtBefore = { number: string; byProtect: boolean };

/**
 * The newest purchase of this request. The ledger adds each row at the end, so the order of the rows decides and no clock.
 * Undefined when the ledger could not be read.
 */
export async function readBoughtBefore(input: BuyToolInput, deps: BuyToolDeps, signer: SafePaySigner | null): Promise<BoughtBefore | null | undefined> {
  const dir = resolveSpendDirectory(deps.env);
  if (dir === null) return null;
  try {
    const newest = (await settledRows(input, dir, signer)).at(-1);
    if (newest === undefined) return null;
    return { number: `0x${createHash("sha256").update(`vet402-buy:${newest.id}`).digest("hex")}`, byProtect: newest.tool === "protect_pay" };
  } catch {
    return undefined;
  }
}

/**
 * Whether another program paid for this request since the call started. {@link readEarlier} says "not_paid" of a payment
 * whose answer was delivered, but one made at the same time is why Protect signed nothing. Not read counts as yes.
 * With `notByProtect` the rows of Protect are left out: it can close an earlier order of its own during the call.
 */
export async function paidMeanwhile(input: BuyToolInput, deps: BuyToolDeps, signer: SafePaySigner | null, callStart: SpendLedgerCallStart | undefined, notByProtect = false): Promise<boolean> {
  const dir = resolveSpendDirectory(deps.env);
  const finished = callStart?.finishedIds ?? null;
  if (dir === null || signer === null || finished === null) return true;
  try {
    return (await settledRows(input, dir, signer)).some((row) => !finished.includes(row.id) && !(notByProtect && row.tool === "protect_pay"));
  } catch {
    return true;
  }
}

async function readVerdict(input: BuyToolInput, deps: BuyToolDeps): Promise<BuyVerdict> {
  if (deps.vet402Outcome !== undefined) return verdictFromOutcome(deps.vet402Outcome);
  try {
    return verdictFromOutcome(await resourceDecision({ url: input.url }, { role: "payer" }, input.method ?? "GET"));
  } catch {
    return "not_checked";
  }
}

export async function readBuySnapshot(
  input: BuyToolInput,
  deps: BuyToolDeps,
  setup: SpendLedgerSetup,
  signer: SafePaySigner | null,
  child: ProtectChild | null,
  neverFacts: ProtectNeverUsedFacts,
  readAgain: boolean,
  maxUsd: number,
): Promise<BuySnapshot> {
  const method = input.method ?? "GET";
  const protectUnreadable = child === null && !protectNeverUsed(neverFacts);
  let order = await readOrder(child, input.url, method, protectUnreadable);

  // The seller is asked for a quote only when it may be paid.
  const verdict = await readVerdict(input, deps);
  const mayBuy = verdict !== "block" && verdict !== "not_checked";
  let quote = mayBuy ? await readQuote(child, input.url, method, maxUsd, protectUnreadable) : QUOTE_UNCLEAR;
  if (child === null && !protectUnreadable) ({ order, quote } = readingsWithoutProtect(neverFacts));
  const before = await readBoughtBefore(input, deps, signer);
  const earlier = before === undefined ? "may_have_paid" : await readEarlier(input, deps, setup, signer);

  return {
    method,
    maxUsd,
    maxChars: input.max_content_chars ?? DEFAULT_CONTENT_CHARS,
    setup,
    signer,
    neverFacts,
    child,
    protectUnreadable,
    order,
    quote,
    earlier,
    // Protect has its own record of what it bought. Only when it has none is the row here all that is left.
    boughtBefore: before && !(before.byProtect && order.state !== "none") ? before.number : null,
    verdict,
    readAgain,
    buyAgain: normalizeBuyAgain(input),
  };
}

export function snapshotToFacts(input: BuyToolInput, deps: BuyToolDeps, snap: BuySnapshot, callStart: SpendLedgerCallStart | undefined): BuyFacts {
  const headers = input.headers !== undefined && Object.keys(input.headers).length > 0;
  const needsBodyOrHeaders = headers || (input.body !== undefined && snap.method === "POST");
  const child = snap.child;
  const ledger = ledgerState(deps.env, snap.setup);
  return {
    // What was finished before the call is known by its rows. Without that list a payment made meanwhile could be missed.
    ledger: ledger === "ok" && (callStart?.finishedIds ?? null) === null ? "unreadable" : ledger,
    walletReady: snap.signer !== null,
    sameWallet: child === null ? true : sameWalletAsProtect(deps.env),
    order: snap.order,
    readAgain: snap.readAgain,
    buyAgain: snap.buyAgain,
    earlier: snap.earlier,
    boughtBefore: snap.boughtBefore,
    verdict: snap.verdict,
    quote: snap.quote,
    needsBodyOrHeaders,
    refund: input.refund ?? "preferred",
  };
}
