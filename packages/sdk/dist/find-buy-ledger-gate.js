import { LEDGER_BASENAME } from "./file-spend-ledger.js";
import { findFindBuyJobBlock, parseSpendLedgerFile } from "./spend-ledger.js";
/** Whether a quote may be opened for buy given ledger rows for its job. */
export async function gateFindBuyQuoteByLedger(spendDir, jobKey, quoteIssuedAtMs) {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const ledgerPath = path.join(spendDir, LEDGER_BASENAME);
    let text;
    try {
        text = await fs.readFile(ledgerPath, "utf8");
    }
    catch (err) {
        const code = err.code;
        if (code === "ENOENT")
            return "allowed";
        return "unreadable";
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        return "unreadable";
    }
    const file = parseSpendLedgerFile(parsed);
    if (file === null)
        return "unreadable";
    const block = findFindBuyJobBlock(file.rows, jobKey, Date.now(), quoteIssuedAtMs);
    if (block === null)
        return "allowed";
    if (block.state === "reserved" || block.state === "unknown")
        return "blocked_pending";
    return "blocked_stale";
}
