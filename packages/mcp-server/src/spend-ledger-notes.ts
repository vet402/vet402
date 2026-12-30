import { DEFAULT_MAX_PER_TX_USD, MAX_PER_TX_USD_ENV, type MaxPerTxUsdResolution } from "./ceiling.js";
import type { BalanceShortfall } from "@vet402/sdk";
import type { SpendLedgerSetup } from "./spend-ledger-env.js";
import { SPEND_DIR_ENV_MISCONFIG_NOTICE, SPEND_ENV_MISCONFIG_NOTICE } from "./spend-ledger-env.js";

export function spendDirOffBlocksSummary(): string {
  return (
    "Not paid. Spend rules are in effect but the spend ledger is not recording payments on this server, so this server will not sign. " +
    "The owner sets spending limits. This server did not sign."
  );
}

export function spendRulesSdkTooOldSummary(): string {
  return "The installed @vet402/sdk is too old for spend rules. Install a newer @vet402/sdk next to this server.";
}

export function spendEnvMisconfiguredSummary(): string {
  return SPEND_ENV_MISCONFIG_NOTICE;
}

export function spendDirEnvMisconfiguredSummary(): string {
  return SPEND_DIR_ENV_MISCONFIG_NOTICE;
}

const INFRA_LINES: Record<string, string> = {
  balance_unchecked:
    "The balance of the wallet was not checked before this payment, because it could not be read from the chain within 3 seconds.",
  spend_ledger_unreadable:
    "The spend ledger could not be read. The owner should check its file permissions. If the contents are broken, the owner should rename the file aside and restart this MCP server. Totals restart from zero after that.",
  spend_ledger_unwritable:
    "The spend ledger could not be written. The owner should fix disk space or permissions on the spend directory.",
  spend_ledger_busy:
    "The spend ledger is busy. Stop other vet402 MCP servers on this machine or wait, then try again.",
  spend_rules_unreadable:
    "The spend rules file could not be read. The owner sets spending limits. This server did not sign.",
  spend_rules_invalid:
    "The spend rules file is invalid. The owner sets spending limits. This server did not sign.",
  spend_rules_missing:
    "The spend rules file disappeared after this server had already applied rules. The owner sets spending limits. This server did not sign.",
};

export function spendInfraNotice(code: string, busyFiles?: string[]): string | undefined {
  if (code === "spend_ledger_busy") {
    let line = INFRA_LINES.spend_ledger_busy;
    if (busyFiles !== undefined && busyFiles.length > 0) {
      line += ` After stopping other MCP servers, the owner may remove: ${busyFiles.join(", ")}.`;
    }
    return line;
  }
  return INFRA_LINES[code];
}

export type SpendLedgerEarlyRefusal = { reasonCode: string; summary: string };

export function spendLedgerPeekNoticeReasonCodes(setup: SpendLedgerSetup): string[] {
  return setup.spendLedgerPeekPayUnreadableNotice ? ["spend_ledger_unreadable"] : [];
}

export function spendLedgerEarlyRefusal(setup: SpendLedgerSetup): SpendLedgerEarlyRefusal | null {
  if (setup.spendRulesEnvInvalid && setup.spendDirEnvInvalid) {
    return {
      reasonCode: "spend_rules_unreadable",
      summary: `${spendEnvMisconfiguredSummary()} ${spendDirEnvMisconfiguredSummary()}`,
    };
  }
  if (setup.spendRulesEnvInvalid) {
    return { reasonCode: "spend_rules_unreadable", summary: spendEnvMisconfiguredSummary() };
  }
  if (setup.spendDirEnvInvalid) {
    return { reasonCode: "spend_ledger_unreadable", summary: spendDirEnvMisconfiguredSummary() };
  }
  if (setup.spendLedgerPeekUnreadable) {
    const line = spendInfraNotice("spend_ledger_unreadable");
    return line === undefined ? null : { reasonCode: "spend_ledger_unreadable", summary: line };
  }
  if (setup.rulesSeenBlocksPay) {
    const line = spendInfraNotice("spend_rules_missing");
    return line === undefined ? null : { reasonCode: "spend_rules_missing", summary: line };
  }
  if (setup.spendDirOffBlocksPay) {
    return { reasonCode: "spend_ledger_unreadable", summary: spendDirOffBlocksSummary() };
  }
  if (setup.sdkTooOldForRules) {
    return { reasonCode: "sdk_too_old", summary: spendRulesSdkTooOldSummary() };
  }
  return null;
}

/** Name which cap fired. Never tell the model how to edit the rules file or env. */
export function spendRuleStoppedNote(
  spendRule: string | undefined,
  ceiling: MaxPerTxUsdResolution,
  spendRuleCapUsd: number | undefined,
  reasonCodes: string[],
  toolCapFieldName = "maxPerTxUsd",
): string | undefined {
  if (reasonCodes.includes("price_above_ceiling")) {
    if (ceiling.effectiveSource === "tool_input") {
      return `Stopped at $${ceiling.effective} per payment. ${toolCapFieldName} in this tool call.`;
    }
    if (ceiling.effectiveSource === "env") {
      return `Stopped at $${ceiling.effective} per payment. ${MAX_PER_TX_USD_ENV} ($${ceiling.ceiling}).`;
    }
    return `Stopped at $${ceiling.effective} per payment. ${MAX_PER_TX_USD_ENV} unset (built-in $${DEFAULT_MAX_PER_TX_USD}).`;
  }
  if (spendRule === undefined) return undefined;
  if (spendRule === "max_per_tx") {
    if (spendRuleCapUsd !== undefined) {
      return `Stopped at $${spendRuleCapUsd} per payment. The owner's rules file.`;
    }
    return "Stopped by the per-payment cap in the owner's rules file.";
  }
  if (spendRule === "max_per_day" || spendRule.endsWith("_max_per_day")) {
    return "Stopped by the 24-hour spend total in the owner's rules file.";
  }
  if (spendRule === "max_count_per_hour" || spendRule.endsWith("_max_count_per_hour")) {
    return "Stopped by the hourly payment count in the owner's rules file.";
  }
  if (spendRule === "host_not_allowed") {
    return "Stopped: this seller's host is not in allowHosts in the owner's rules file.";
  }
  if (spendRule === "require_allow" || spendRule === "deny_pay_to" || spendRule === "min_delivery_rate") {
    return "Stopped by a rule in the owner's spend-rules file.";
  }
  return "Stopped by the owner's spend-rules file.";
}

const CHAIN_NAMES: Record<string, string> = {
  "eip155:8453": "Base",
  "eip155:84532": "Base Sepolia",
  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": "Solana",
};

/** What to tell the owner when the wallet holds less than the price. */
export function balanceShortfallSummary(s: BalanceShortfall): string {
  const chain = CHAIN_NAMES[s.network];
  const held = Number(s.held_usdc) > 0;
  const enoughLater = held && Number(s.balance_usdc) >= Number(s.required_usdc);
  return (
    `Not paid, and nothing was signed. The wallet holds ${s.balance_usdc} USDC on ${chain === undefined ? s.network : `${chain} (${s.network})`}, and this payment needs ${s.required_usdc} USDC. ` +
    (held ? `Payments that have not finished can still take ${s.held_usdc} USDC of the balance. ` : "") +
    `Wallet address: ${s.address}. Ask the owner to add USDC on this network, then call again with the same request. There is no waiting time.` +
    (enoughLater ? " When the payments have finished, which takes 10 minutes at most, the same call can go through without more USDC." : "")
  );
}

export type SpendSummaryExtrasInput = {
  reasonCodes: string[];
  spendRule: string | undefined;
  ceiling: MaxPerTxUsdResolution;
  spendRuleCapUsd?: number;
  busyFiles?: string[];
  /** Tool input field name when {@link MaxPerTxUsdResolution.effectiveSource} is `tool_input`. */
  toolCapFieldName?: string;
};

export function spendSummaryExtras(input: SpendSummaryExtrasInput): string[] {
  const { reasonCodes, spendRule, ceiling, spendRuleCapUsd, busyFiles, toolCapFieldName } = input;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const code of reasonCodes) {
    const line = spendInfraNotice(code, code === "spend_ledger_busy" ? busyFiles : undefined);
    if (line !== undefined && !seen.has(line)) {
      seen.add(line);
      out.push(line);
    }
  }
  const stopped = spendRuleStoppedNote(spendRule, ceiling, spendRuleCapUsd, reasonCodes, toolCapFieldName);
  if (stopped !== undefined && !seen.has(stopped)) out.push(stopped);
  return out;
}