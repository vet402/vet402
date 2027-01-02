// npx vet402 record: a saved safePay receipt, the payment journal and an optional chain read become one HTML file.
// Nothing is paid, no key is read, and the journal is only read.
import { lstat, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { createFilePaymentJournal, type SafePayJournalRecord, type SafePayReceipt } from "@vet402/sdk";
import type { PurchaseSheet, RpcCaller, SheetOutcome } from "@vet402/sdk/purchase-record";
import { writeWhole } from "./setup-apps.js";

export const RECORD_USAGE = "usage: npx vet402 record <receipt.json> --journal <folder> [--rpc <https url>] [--out <file.html>] [--json]";

const RECEIPT_CAP = 1_048_576;
const RPC_BODY_CAP = 10 * 1_048_576;
const RPC_CALL_MS = 15_000;
const RPC_TOTAL_MS = 90_000;
/** Methods that only read. Nothing else is ever sent. */
const RPC_METHODS = new Set(["eth_chainId", "eth_blockNumber", "eth_getBlockByNumber", "eth_getTransactionReceipt", "eth_getLogs", "eth_call"]);

const EXIT: Record<SheetOutcome, number> = {
  delivered: 0, paid_not_delivered: 0, refunded: 0, partly_refunded: 0, contradicts: 1, not_proven: 2, paid_answer_unknown: 2,
};

export type RecordJson = { sheet: PurchaseSheet; notes: string[]; html?: string };
type Flags = { receipt: string; journal: string; rpc?: string; out?: string; json: boolean };

/** Null for anything that is not in the usage line, a flag without its value included. */
export function parseRecordArgv(argv: string[]): Flags | null {
  const named: Record<string, string> = {};
  let receipt: string | undefined;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") json = true;
    else if (a === "--journal" || a === "--rpc" || a === "--out") {
      const value = argv[++i];
      if (!value || value.startsWith("-") || a in named) return null;
      named[a] = value;
    } else if (a.startsWith("-") || a === "" || receipt !== undefined) return null;
    else receipt = a;
  }
  if (receipt === undefined || named["--journal"] === undefined) return null;
  return { receipt, journal: named["--journal"], rpc: named["--rpc"], out: named["--out"], json };
}

export function rpcUrlAllowed(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  return protocol === "https:" || (protocol === "http:" && (hostname === "127.0.0.1" || hostname === "localhost"));
}

const same = (a: string, b: unknown): boolean => typeof b === "string" && a.toLowerCase() === b.toLowerCase();

/** The journal record of the payment that this receipt names. */
export function journalMatchesReceipt(receipt: SafePayReceipt, journal: SafePayJournalRecord): boolean {
  const m = receipt.message;
  return journal.network === m.network && journal.resource === m.resource && journal.amount === m.amount
    && same(m.payer, journal.payer) && /^0x[0-9a-fA-F]{64}$/.test(m.txHash) && same(m.txHash, journal.txHash);
}

export const defaultHtmlName = (txHash: string): string => `purchase-${txHash.slice(2, 12).toLowerCase()}.html`;

async function readReceipt(path: string): Promise<SafePayReceipt | "too_large" | null> {
  try {
    const st = await stat(path);
    if (!st.isFile()) return null;
    if (st.size > RECEIPT_CAP) return "too_large";
    const receipt = JSON.parse(await readFile(path, "utf8")) as SafePayReceipt | null;
    const m = receipt?.message;
    return m && [m.network, m.resource, m.amount, m.payer, m.txHash].every((v) => typeof v === "string") ? receipt : null;
  } catch {
    return null;
  }
}

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error("rpc_unreadable");
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(parts).toString("utf8");
      size += value.byteLength;
      if (size > RPC_BODY_CAP) throw new Error("rpc_body_too_large");
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** JSON-RPC that only reads. Its errors never hold the URL, which can carry a key. */
export function boundedRpc(fetchFn: typeof fetch, rpcUrl: string, { callMs = RPC_CALL_MS, totalMs = RPC_TOTAL_MS } = {}): RpcCaller {
  const end = performance.now() + totalMs;
  let id = 0;
  return async (method, params) => {
    if (!RPC_METHODS.has(method)) throw new Error("rpc_method_forbidden");
    const left = Math.floor(end - performance.now());
    if (left <= 0) throw new Error("rpc_out_of_time");
    let body: { result?: unknown; error?: unknown } | null;
    try {
      const res = await fetchFn(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: (id += 1), method, params }),
        signal: AbortSignal.timeout(Math.min(callMs, left)),
        redirect: "error",
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw new Error("rpc_http_error");
      }
      body = JSON.parse(await readCapped(res)) as typeof body;
    } catch {
      throw new Error("rpc_unreadable");
    }
    if (body === null || typeof body !== "object" || body.error != null || body.result === undefined) throw new Error("rpc_unreadable");
    return body.result;
  };
}

const exists = (path: string): Promise<boolean> =>
  lstat(path).then(() => true, (e: { code?: string }) => {
    if (e.code === "ENOENT") return false;
    throw e;
  });

export async function runRecord(
  argv: string[],
  out: { write(text: string): unknown },
  err: { write(text: string): unknown },
  deps: { fetch?: typeof fetch; cwd?: string; rpcMs?: { callMs?: number; totalMs?: number } } = {},
): Promise<number> {
  const stop = (why: string): number => {
    err.write(`vet402: ${why}\n`);
    return 3;
  };
  const flags = parseRecordArgv(argv);
  if (flags === null) {
    err.write(`${RECORD_USAGE}\n`);
    return 3;
  }
  if (flags.rpc !== undefined && !rpcUrlAllowed(flags.rpc)) return stop("--rpc takes an https URL, or http on 127.0.0.1 or localhost.");
  const cwd = deps.cwd ?? process.cwd();

  let sdk: typeof import("@vet402/sdk/purchase-record");
  try {
    sdk = await import("@vet402/sdk/purchase-record");
  } catch {
    return stop("this command needs a newer @vet402/sdk. Update @vet402/sdk and run it again.");
  }

  const receipt = await readReceipt(resolve(cwd, flags.receipt));
  if (receipt === "too_large") return stop("the receipt file is larger than 1 MB.");
  if (receipt === null) return stop("the receipt file could not be read. Save the `receipt` of a safePay result as JSON.");

  const folder = resolve(cwd, flags.journal);
  let matches: SafePayJournalRecord[];
  try {
    if (!(await stat(folder)).isDirectory()) throw new Error("not_a_folder");
    matches = (await createFilePaymentJournal(folder).list!()).filter((j) => journalMatchesReceipt(receipt, j));
  } catch {
    return stop("the journal folder could not be read.");
  }
  if (matches.length === 0) return stop("no journal record matches this receipt. A payment made without an idempotencyKey is removed from the journal when it is delivered, so it cannot be found. A delivered payment stays in the journal only when safePay was called with an idempotencyKey.");
  // One payment can be kept under two keys. It has one nonce.
  if (new Set(matches.map((j) => j.nonce.toLowerCase())).size > 1) return stop("more than one payment in the journal matches this receipt.");

  const html = flags.out ?? (flags.json ? undefined : defaultHtmlName(receipt.message.txHash));
  const path = html === undefined ? undefined : resolve(cwd, html);
  const taken = "the output file is already there. It was left as it is.";
  try {
    if (path !== undefined && (await exists(path))) return stop(taken);
  } catch {
    return stop("the output file could not be written.");
  }

  const gathered = await sdk.gatherPurchase(
    { receipt, journal: matches[0], lookForRefund: true },
    { rpc: flags.rpc === undefined ? null : boundedRpc(deps.fetch ?? fetch, flags.rpc, deps.rpcMs), nowMs: () => Date.now() },
  );
  if (!gathered.ok) return stop(`the records could not be compared (${gathered.problems.join(", ")}).`);
  const compared = sdk.purchaseSheet(gathered.parts);
  const page = sdk.purchasePage(gathered.parts, gathered.notes);
  if (!compared.ok || !page.ok) return stop("the records could not be compared.");

  if (path !== undefined) {
    try {
      writeWhole(path, page.html, { replace: false, mode: 0o600 });
    } catch (e) {
      return stop((e as { code?: string } | null)?.code === "EEXIST" ? taken : "the output file could not be written.");
    }
  }
  const { sheet } = compared;
  if (flags.json) {
    const answer: RecordJson = { sheet, notes: gathered.notes, ...(path === undefined ? {} : { html: path }) };
    out.write(`${JSON.stringify(answer, null, 2)}\n`);
  } else {
    const units = (label: string, n: string | null): string[] => (n === null ? [] : [`${label}: ${n} smallest units of the token`]);
    out.write(`${[
      sdk.OUTCOME_SENTENCE[sheet.outcome],
      ...units("Paid", sheet.paid_units), ...units("Came back", sheet.returned_units), ...units("Kept by the shop", sheet.kept_by_shop_units),
      ...gathered.notes.map((n) => sdk.NOTE_SENTENCE[n] ?? n),
      path,
    ].join("\n")}\n`);
  }
  return EXIT[sheet.outcome];
}
