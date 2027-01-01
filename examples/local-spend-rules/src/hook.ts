// Local spend rules on x402Client.onBeforePaymentCreation (before the scheme signs).
import type { x402Client } from "@x402/fetch";
import type { PaymentCreationContext } from "@x402/core/client";
import {
  createFileSpendLedger,
  ledgerTestnetForNetwork,
  spendLedgerRequestKey,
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
  historyFile: string;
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
      dir: options.historyFile,
      rulesPath: options.rulesFile,
      rulesEnforced: true,
      nowMs: options.nowMs,
    }),
    clock: options.nowMs ?? (() => Date.now()),
    rulesFile: options.rulesFile,
    payer: options.payer,
  };
}

type ParsedUsdcOk = Extract<ReturnType<typeof parseUsdcPaymentFromRequirements>, { ok: true }>;

async function reserveForPayment(
  services: SpendRulesServices,
  parsed: ParsedUsdcOk,
  resourceUrl: string,
): Promise<SpendProbeResult & { rowId?: string; requestKey?: string }> {
  const loaded = await loadSpendRulesFile(services.rulesFile);
  if (!loaded.ok) {
    if (loaded.code === "spend_rules_unreadable") return { allow: false, reason: "spend rules file unreadable" };
    if (loaded.code === "spend_rules_invalid") return { allow: false, reason: "spend rules file invalid" };
    if (loaded.code === "spend_rules_missing") return { allow: false, reason: "spend rules file missing" };
    return { allow: false, reason: loaded.code };
  }
  const nowMs = services.clock();
  const requestKey = await spendLedgerRequestKey(resourceUrl, false, parsed.network, services.payer);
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
    requestKey,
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
  return { allow: true, rowId: reserve.rowId, requestKey };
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
  const reserve = await reserveForPayment(services, parsed, url);
  if (!reserve.allow) return reserve;
  if (reserve.rowId !== undefined) {
    await services.ledger.finishPayment({ nowMs: services.clock(), rowId: reserve.rowId, outcome: "released" });
  }
  return { allow: true };
}

const pendingRows = new WeakMap<SpendRulesServices, Map<string, string>>();

function pendingMap(services: SpendRulesServices): Map<string, string> {
  let map = pendingRows.get(services);
  if (map === undefined) {
    map = new Map();
    pendingRows.set(services, map);
  }
  return map;
}

/** Registers spend rules on the client. Aborts with { abort, reason } when a rule blocks. */
export function withSpendRules(client: x402Client, options: SpendRulesHookOptions): x402Client {
  const services = createSpendRulesServices(options);
  const pend = pendingMap(services);

  client.onBeforePaymentCreation(async (ctx) => {
    const url = ctx.paymentRequired.resource?.url;
    if (!url) return { abort: true, reason: "402 response has no resource url" };
    const parsed = parseUsdcPaymentFromRequirements(ctx.paymentRequired, ctx.selectedRequirements);
    if (!parsed.ok) return { abort: true, reason: parsed.reason };
    const reserve = await reserveForPayment(services, parsed, url);
    if (!reserve.allow) return { abort: true, reason: reserve.reason };
    if (reserve.rowId !== undefined && reserve.requestKey !== undefined) pend.set(reserve.requestKey, reserve.rowId);
  });

  client.onAfterPaymentCreation(async (ctx) => {
    const url = ctx.paymentRequired.resource?.url;
    if (!url) return;
    const parsed = parseUsdcPaymentFromRequirements(ctx.paymentRequired, ctx.selectedRequirements);
    if (!parsed.ok) return;
    const requestKey = await spendLedgerRequestKey(url, false, parsed.network, services.payer);
    const rowId = pend.get(requestKey);
    if (rowId === undefined) return;
    pend.delete(requestKey);
    await services.ledger.finishPayment({ nowMs: services.clock(), rowId, outcome: "unknown" });
  });

  client.onPaymentCreationFailure(async (ctx) => {
    const url = ctx.paymentRequired.resource?.url;
    if (!url) return;
    const parsed = parseUsdcPaymentFromRequirements(ctx.paymentRequired, ctx.selectedRequirements);
    if (!parsed.ok) return;
    const requestKey = await spendLedgerRequestKey(url, false, parsed.network, services.payer);
    const rowId = pend.get(requestKey);
    if (rowId === undefined) return;
    pend.delete(requestKey);
    await services.ledger.finishPayment({ nowMs: services.clock(), rowId, outcome: "released" });
  });

  return client;
}