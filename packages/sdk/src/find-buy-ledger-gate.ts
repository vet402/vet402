import { LEDGER_BASENAME } from "./file-spend-ledger.js";
import { findFindBuyJobBlock, parseSpendLedgerFile } from "./spend-ledger.js";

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
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const ledgerPath = path.join(spendDir, LEDGER_BASENAME);
  let text: string;
  try {
    text = await fs.readFile(ledgerPath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return "allowed";
    return "unreadable";
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return "unreadable";
  }
  const file = parseSpendLedgerFile(parsed);
  if (file === null) return "unreadable";
  const block = findFindBuyJobBlock(file.rows, jobKey, Date.now(), quoteIssuedAtMs);
  if (block === null) return "allowed";
  if (block.state === "reserved" || block.state === "unknown") return "blocked_pending";
  return "blocked_stale";
}