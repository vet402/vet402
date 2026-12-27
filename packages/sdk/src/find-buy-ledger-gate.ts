import { LEDGER_BASENAME } from "./file-spend-ledger.js";
import { findFindBuyJobBlock, parseSpendLedgerFile, type SpendLedgerRow } from "./spend-ledger.js";

export type FindBuyQuoteLedgerGate =
  | "allowed"
  | "blocked_pending"
  | "blocked_stale"
  | "unreadable";

/** Whether a quote may be opened for buy given ledger rows for its job. */
export async function gateFindBuyQuoteByLedger(
  spendDir: string,
  jobKey: string,
  quoteIssuedAtMs: number,
): Promise<FindBuyQuoteLedgerGate> {
  return (await readFindBuyQuoteLedger(spendDir, jobKey, quoteIssuedAtMs)).gate;
}

/** {@link gateFindBuyQuoteByLedger} with the ledger row that stops the quote. */
export async function readFindBuyQuoteLedger(
  spendDir: string,
  jobKey: string,
  quoteIssuedAtMs: number,
): Promise<{ gate: FindBuyQuoteLedgerGate; row: SpendLedgerRow | null }> {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const ledgerPath = path.join(spendDir, LEDGER_BASENAME);
  let text: string;
  try {
    text = await fs.readFile(ledgerPath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { gate: code === "ENOENT" ? "allowed" : "unreadable", row: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { gate: "unreadable", row: null };
  }
  const file = parseSpendLedgerFile(parsed);
  if (file === null) return { gate: "unreadable", row: null };
  const block = findFindBuyJobBlock(file.rows, jobKey, Date.now(), quoteIssuedAtMs);
  if (block === null) return { gate: "allowed", row: null };
  return { gate: block.state === "reserved" || block.state === "unknown" ? "blocked_pending" : "blocked_stale", row: block };
}