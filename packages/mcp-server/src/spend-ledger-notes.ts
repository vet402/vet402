import { DEFAULT_MAX_PER_TX_USD, MAX_PER_TX_USD_ENV, type MaxPerTxUsdResolution } from "./ceiling.js";
import { SPEND_DIR_ENV } from "./spend-ledger-env.js";

export function spendDirOffBlocksSummary(): string {
  return (
    `Not paid. Spend rules are in effect but ${SPEND_DIR_ENV} is off, so this server will not sign. ` +
    "The owner can change the server env or the rules file."
  );
}

export function spendRulesSdkTooOldSummary(): string {
  return "The installed @vet402/sdk is too old for spend rules. Install a newer @vet402/sdk next to this server.";
}

const INFRA_LINES: Record<string, string> = {
  spend_ledger_unreadable:
    "The spend ledger could not be read. The owner should rename the broken file aside and restart this MCP server. Totals restart from zero after that.",
  spend_ledger_unwritable:
    "The spend ledger could not be written. The owner should fix disk space or permissions on the spend directory.",
  spend_ledger_busy:
    "The spend ledger is busy. Stop other vet402 MCP servers on this machine or wait, then try again.",
  spend_rules_unreadable:
    "The spend rules file could not be read. This server signed nothing until the owner fixes it.",
  spend_rules_invalid:
    "The spend rules file is invalid. This server signed nothing until the owner fixes it.",
  spend_rules_missing:
    "The spend rules file disappeared after this server had already applied rules. This server signed nothing until the owner restores it or sets spend rules off in env.",
};

export function spendInfraNotice(code: string): string | undefined {
  return INFRA_LINES[code];
}

/** Name which cap fired. Never tell the model how to edit the rules file. */
export function spendRuleStoppedNote(
  spendRule: string | undefined,
  ceiling: MaxPerTxUsdResolution,
): string | undefined {
  if (spendRule === undefined) return undefined;
  if (spendRule === "max_per_tx") {
    const capLabel = ceiling.ceilingConfigured
      ? `${MAX_PER_TX_USD_ENV} ($${ceiling.ceiling})`
      : `${MAX_PER_TX_USD_ENV} unset (built-in $${DEFAULT_MAX_PER_TX_USD})`;
    return `Stopped at $${ceiling.effective} per payment. The smallest limit wins: tool input, ${capLabel}, and the owner's rules file were all considered.`;
  }
  if (spendRule === "max_per_day" || spendRule.endsWith("_max_per_day")) {
    return "Stopped by the 24-hour spend total in the owner's rules file.";
  }
  if (spendRule === "max_count_per_hour" || spendRule.endsWith("_max_count_per_hour")) {
    return "Stopped by the hourly payment count in the owner's rules file.";
  }
  if (spendRule === "require_allow" || spendRule === "deny_pay_to" || spendRule === "min_delivery_rate") {
    return "Stopped by a rule in the owner's spend-rules file.";
  }
  return "Stopped by the owner's spend-rules file.";
}

export function spendSummaryExtras(
  reasonCodes: string[],
  spendRule: string | undefined,
  ceiling: MaxPerTxUsdResolution,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const code of reasonCodes) {
    const line = spendInfraNotice(code);
    if (line !== undefined && !seen.has(line)) {
      seen.add(line);
      out.push(line);
    }
  }
  const stopped = spendRuleStoppedNote(spendRule, ceiling);
  if (stopped !== undefined && !seen.has(stopped)) out.push(stopped);
  return out;
}