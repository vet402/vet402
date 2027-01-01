// Local spend rules on x402Client.onBeforePaymentCreation (before the scheme signs).
import { randomBytes } from "node:crypto";
import type { x402Client } from "@x402/fetch";
import type { PaymentCreationContext } from "@x402/core/client";
import {
  createFileSpendLedger,
  ledgerTestnetForNetwork,
  type SpendLedger,
  SpendLedgerRefusal,
} from "@vet402/sdk";
import { loadSpendRulesFile } from "./load-spend-rules-file.ts";
import { parseUsdcPaymentFromRequirements } from "./usdc-payment.ts";

export type SpendProbeResult = { allow: true } | { allow: false; reason: string };

export type SpendRulesHookOptions = {
  /** Owner-only JSON rules file (version + rules). */
  rulesFile: string;
  /** Directory for the file spend ledger (not the ledger file itself). */
  historyDir: string;
  /** Payer address recorded on each row (same as the wallet that signs). */
  payer: string;
  nowMs?: () => number;
};

export function refusalReasonFromLedger(refusal: SpendLedgerRefusal): string {
  if (refusal.code === "spend_rule_refused" && refusal.spendRule !== undefined) {
    return refusal.spendRule;
  }
  if (refusal.code === "spend_rules_unreadable") return "spend rules file unreadable";
  if (refusal.code === "spend_rules_invalid") return "spend rules file invalid";
  if (refusal.code === "spend_rules_missing") return "spend rules file missing";
  return refusal.code;
}

export type SpendRulesServices = {
  ledger: SpendLedger;
  clock: () => number;
  rulesFile: string;
  payer: string;
};

export function createSpendRulesServices(options: SpendRulesHookOptions): SpendRulesServices {
  return {
    ledger: createFileSpendLedger({
      dir: options.historyDir,
      rulesPath: options.rulesFile,
      rulesEnforced: true,
      nowMs: options.nowMs,
    }),
    clock: options.nowMs ?? (() => Date.now()),
    rulesFile: options.rulesFile,
    payer: options.payer,
  };
}

function randomReservationRequestKey(): string {
  return randomBytes(32).toString("hex");
}

type ParsedUsdcOk = Extract<ReturnType<typeof parseUsdcPaymentFromRequirements>, { ok: true }>;

async function reserveForPayment(
  services: SpendRulesServices,
  parsed: ParsedUsdcOk,
  reservationKey: string,
): Promise<SpendProbeResult & { rowId?: string }> {
  const loaded = await loadSpendRulesFile(services.rulesFile);
  if (!loaded.ok) {
    if (loaded.code === "spend_rules_unreadable") return { allow: false, reason: "spend rules file unreadable" };
    if (loaded.code === "spend_rules_invalid") return { allow: false, reason: "spend rules file invalid" };
    if (loaded.code === "spend_rules_missing") return { allow: false, reason: "spend rules file missing" };
    return { allow: false, reason: loaded.code };
  }
  const nowMs = services.clock();
  const reserve = await services.ledger.reservePayment({
    nowMs,
    amountMicros: parsed.amountMicros,
    network: parsed.network,
    testnet: ledgerTestnetForNetwork(parsed.network),
    payer: services.payer,
    payTo: parsed.payTo,
    asset: parsed.asset,
    host: parsed.host,
    resourceId: parsed.resourceId,
    requestKey: reservationKey,
    named: false,
    jobKeys: [],
    evm: null,
    svm: null,
    tool: "local-spend-rules",
    intent: {
      payTo: parsed.payTo,
      host: parsed.host,
      resourceId: parsed.resourceId,
      recommendation: null,
      deliveryRate: null,
    },
  });
  if (!reserve.ok) {
    return { allow: false, reason: refusalReasonFromLedger(reserve.refusal) };
  }
  return { allow: true, rowId: reserve.rowId };
}

/** Probe a payment without signing. A successful probe rolls back its reservation immediately. */
export async function probeSpendRules(
  services: SpendRulesServices,
  ctx: PaymentCreationContext,
): Promise<SpendProbeResult> {
  const parsed = parseUsdcPaymentFromRequirements(ctx.paymentRequired, ctx.selectedRequirements);
  if (!parsed.ok) return { allow: false, reason: parsed.reason };
  const url = ctx.paymentRequired.resource?.url;
  if (!url) return { allow: false, reason: "402 response has no resource url" };
  const reserve = await reserveForPayment(services, parsed, randomReservationRequestKey());
  if (!reserve.allow) return reserve;
  if (reserve.rowId !== undefined) {
    await services.ledger.finishPayment({ nowMs: services.clock(), rowId: reserve.rowId, outcome: "released" });
  }
  return { allow: true };
}

const pendingRowByContext = new WeakMap<PaymentCreationContext, string>();

/** Created payments count toward caps but do not hold the URL for the next attempt (SDK spend-ledger.ts isSpendRowPending). */
const CREATED_PAYMENT_OUTCOME = { kind: "hold_unknown" as const, sent: false };

/** Registers spend rules on the client. Aborts with { abort, reason } when a rule blocks. */
export function withSpendRules(client: x402Client, options: SpendRulesHookOptions): x402Client {
  const services = createSpendRulesServices(options);

  client.onBeforePaymentCreation(async (ctx) => {
    const url = ctx.paymentRequired.resource?.url;
    if (!url) return { abort: true, reason: "402 response has no resource url" };
    const parsed = parseUsdcPaymentFromRequirements(ctx.paymentRequired, ctx.selectedRequirements);
    if (!parsed.ok) return { abort: true, reason: parsed.reason };
    const reserve = await reserveForPayment(services, parsed, randomReservationRequestKey());
    if (!reserve.allow) return { abort: true, reason: reserve.reason };
    if (reserve.rowId !== undefined) pendingRowByContext.set(ctx, reserve.rowId);
  });

  client.onAfterPaymentCreation(async (ctx) => {
    const rowId = pendingRowByContext.get(ctx);
    if (rowId === undefined) return;
    pendingRowByContext.delete(ctx);
    await services.ledger.finishPayment({
      nowMs: services.clock(),
      rowId,
      outcome: CREATED_PAYMENT_OUTCOME,
    });
  });

  client.onPaymentCreationFailure(async (ctx) => {
    const rowId = pendingRowByContext.get(ctx);
    if (rowId === undefined) return;
    pendingRowByContext.delete(ctx);
    await services.ledger.finishPayment({ nowMs: services.clock(), rowId, outcome: "released" });
  });

  return client;
}