/**
 * One request, one live payment (0.13.0).
 *
 * A signed payment can settle after the call that signed it has given up: the connection was cut, the seller
 * answered 500 after settling, or the answer carried no receipt. Signing again for the same request would pay
 * twice. So every signature is remembered against its request, and the next call for that request signs only
 * when the earlier payment is known to be unable to settle.
 *
 * What it covers:
 * - Always: calls in this process, for 24 hours, through a record in memory.
 * - With `paymentJournal` (for example {@link createFilePaymentJournal}): calls in other processes too, because the record is written before the wallet signs.
 *   Two processes that start at the same moment can both read an empty journal, so the journal needs one writer
 *   at a time per job.
 * - With a spend ledger: a row whose result is unclear holds the request in every process that shares the ledger, and
 *   a call that stops before it signs reads the row to say what happened to the money.
 * - Solana payments are remembered in memory and on the spend ledger, not in the journal.
 *
 * A payment counts as answered only when the whole body arrived (`paid-answer.ts`). After an answer that was cut,
 * late, too large or empty the request stays held, and `allowRepeatPayment` is the way to buy it again.
 *
 * "The same request" is the wallet, chain, method, URL and body, or `idempotencyKey` when the caller gives one.
 * No signing happens here.
 */
import { CHAIN_PROFILES, profileForCaip2 } from "./chain-profile.js";
import { AUTHORIZATION_USED_TOPIC, checkJournalRecord, HOLD_UNNAMED_MS, recordIsWellFormed, REQUEST_KEY_PREFIX, rpcCaller, } from "./safe-pay-journal.js";
import { sellerBodyBytes } from "./seller-request.js";
import { SpendLedgerRefusal, } from "./spend-ledger.js";
import { SOLANA_MAINNET_NETWORK } from "./terms-match.js";
import { BALANCE_CHECK_MS, BALANCE_UNCHECKED, balanceShortfall, isGenesisOf, readUsdcBalance, } from "./wallet-balance.js";
import { waitBeforeReadingPaymentStores } from "./answer-ack-clearing.js";
export { SpendLedgerRefusal };
/** Public JSON-RPC endpoints of the chain operator, read only after a payment whose result is unclear. */
export const DEFAULT_PAYMENT_RPC_URLS = {
    base: "https://mainnet.base.org",
    "base-sepolia": "https://sepolia.base.org",
};
const RPC_TIMEOUT_MS = 5_000;
const KEEP_MS = HOLD_UNNAMED_MS;
/** How long the chain is read after a lost answer. A settlement made while the answer was in flight shows up within a few blocks. */
export const DEFAULT_CHAIN_CHECK_MS = 4_000;
const CHAIN_CHECK_STEP_MS = 1_500;
const live = new Map();
/** A journal is a namespace for names: the same `idempotencyKey` in two journals is two jobs. */
const journalIds = new WeakMap();
let nextJournalId = 1;
function memoryKey(ctx) {
    const owner = ctx.scope ?? ctx.journal;
    if (owner === null)
        return ctx.key;
    let id = journalIds.get(owner);
    if (id === undefined) {
        id = nextJournalId;
        nextJournalId += 1;
        journalIds.set(owner, id);
    }
    return `${id}:${ctx.key}`;
}
async function sha256Hex(bytes) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
export async function paymentRequestKey(input) {
    if (input.idempotencyKey !== undefined)
        return input.idempotencyKey;
    const url = new URL(input.resource);
    url.hash = "";
    const head = [input.network, input.payer.startsWith("0x") ? input.payer.toLowerCase() : input.payer, input.request.method, url.href].join("\n");
    const body = await sha256Hex(sellerBodyBytes(input.request));
    return `${REQUEST_KEY_PREFIX}${await sha256Hex(new TextEncoder().encode(`${head}\n${body}`))}`;
}
/** The key of one request on the spend ledger. A name is one job per wallet and chain. */
export async function spendLedgerRequestKey(key, named, network, payer) {
    const hash = (text) => sha256Hex(new TextEncoder().encode(text));
    if (named)
        return hash(`named\n${network}\n${payer.startsWith("0x") ? payer.toLowerCase() : payer}\n${key}`);
    if (key.startsWith(REQUEST_KEY_PREFIX))
        return key.slice(REQUEST_KEY_PREFIX.length).toLowerCase();
    if (/^[0-9a-f]{64}$/i.test(key))
        return key.toLowerCase();
    return hash(key);
}
/** Best effort: the transaction that used this authorization. Null when the RPC does not serve the logs. */
async function findSettlementTx(rpc, record) {
    try {
        const head = Number(BigInt(String(await rpc("eth_blockNumber", []))));
        const ageSec = Math.max(0, (Date.now() - Date.parse(record.recordedAt)) / 1000);
        const from = Math.max(0, head - Math.min(9_000, Math.ceil(ageSec / 2) + 150));
        const logs = await rpc("eth_getLogs", [{
                address: record.asset,
                fromBlock: `0x${from.toString(16)}`,
                toBlock: "latest",
                topics: [AUTHORIZATION_USED_TOPIC, `0x${record.payer.slice(2).toLowerCase().padStart(64, "0")}`, record.nonce.toLowerCase()],
            }]);
        const tx = Array.isArray(logs) ? logs[0]?.transactionHash : undefined;
        return typeof tx === "string" && /^0x[0-9a-fA-F]{64}$/.test(tx) ? tx : null;
    }
    catch {
        return null;
    }
}
/** Reads whether one EIP-3009 authorization was used. Sends nothing but reads. */
export async function checkEvmPayment(args) {
    const rpc = args.rpcUrl === null ? null : rpcCaller(args.fetch, args.rpcUrl, RPC_TIMEOUT_MS);
    let check = await checkJournalRecord(args.record, { network: args.profile.name, rpc });
    let left = args.waitMs ?? 0;
    while (check.kind === "unexpired_unused" && left > 0) {
        const step = Math.min(CHAIN_CHECK_STEP_MS, left);
        await new Promise((r) => setTimeout(r, step));
        left -= step;
        check = await checkJournalRecord(args.record, { network: args.profile.name, rpc });
    }
    if (check.kind === "used" && check.txHash === null && rpc !== null) {
        return { kind: "used", txHash: await findSettlementTx(rpc, args.record) };
    }
    return check;
}
const SVM_HISTORY_LIMIT = 1_000;
const SVM_HISTORY_PAGES = 10;
/** The longest that one Solana payment is looked up, all its reads together. */
const SVM_CHECK_TOTAL_MS = 20_000;
/** Transactions opened to compare their bytes. More look-alikes than this leaves the answer open. */
const SVM_MAX_OPENED = 20;
/** The message bytes of a serialized Solana transaction: what is left after the signature count and the signatures. */
function svmMessageB64(transactionB64) {
    const bytes = Uint8Array.from(atob(transactionB64), (c) => c.charCodeAt(0));
    let count = 0;
    let at = 0;
    for (let shift = 0; shift <= 14; shift += 7) {
        const b = bytes[at];
        if (b === undefined)
            return null;
        at += 1;
        count |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0)
            break;
    }
    const from = at + count * 64;
    if (count === 0 || from >= bytes.length)
        return null;
    let binary = "";
    for (const b of bytes.subarray(from))
        binary += String.fromCharCode(b);
    return btoa(binary);
}
/**
 * Reads whether a signed Solana transaction landed.
 *
 * Anyone can put a transaction that names the payer and copies the memo on chain, because the seller has seen the
 * memo. So two things decide, and neither can be made by someone else:
 * - Paid: a successful transaction whose message is byte for byte the one that was signed.
 * - Not paid: the finalized chain is past the last block the blockhash was good for, and the payer's history, read
 *   from a node at least that far along, holds no such transaction. The history must reach back past the signature:
 *   nodes drop old records, and one that dropped them answers with an empty list. So the same answer must show an
 *   older transaction of the payer, because a second request can be served by another node. A long history is read in
 *   pages, each one starting where the page before it ended. After it, the RPC must name the chain of the payment and
 *   still hold the block it was signed at.
 * A failed transaction says nothing. Anything unreadable, and a lookup that takes longer than `totalMs`, is
 * unverified, which holds the next payment.
 */
export async function checkSvmPayment(row, fetchFn, totalMs = SVM_CHECK_TOTAL_MS) {
    const unread = { kind: "unverified", reason: "journal_rpc_unreadable" };
    const endsAt = performance.now() + totalMs;
    let timer;
    const outOfTime = new Promise((resolve) => {
        timer = setTimeout(() => resolve(unread), totalMs);
    });
    const read = readSvmPayment(row, (method, params) => {
        const left = Math.ceil(endsAt - performance.now());
        if (left <= 0)
            throw new Error("rpc_out_of_time");
        return rpcCaller(fetchFn, row.rpcUrl, Math.min(RPC_TIMEOUT_MS, left))(method, params);
    }).catch(() => unread);
    try {
        return await Promise.race([read, outOfTime]);
    }
    finally {
        clearTimeout(timer);
    }
}
/** The reads of {@link checkSvmPayment}. Throws when one of them fails. */
async function readSvmPayment(row, rpc) {
    const unread = { kind: "unverified", reason: "journal_rpc_unreadable" };
    // The height comes first, so a transaction that landed before it is in the history read after it.
    const epoch = (await rpc("getEpochInfo", [{ commitment: "finalized" }]));
    const height = epoch?.blockHeight;
    const slot = epoch?.absoluteSlot;
    if (!Number.isSafeInteger(height) || !Number.isSafeInteger(slot))
        return unread;
    const mine = (r) => typeof r.memo === "string" && r.memo.includes(row.memo);
    const beforeSigning = (r) => typeof r.slot === "number" && row.signedSlot !== null && r.slot < row.signedSlot;
    // Newest first. A busy wallet needs more than one page to reach back past the signature.
    const rows = [];
    for (let page = 0; page < SVM_HISTORY_PAGES; page += 1) {
        const before = rows.at(-1)?.signature;
        if (page > 0 && typeof before !== "string")
            return unread;
        const next = (await rpc("getSignaturesForAddress", [
            row.payer,
            { limit: SVM_HISTORY_LIMIT, commitment: "confirmed", minContextSlot: slot, ...(page === 0 ? {} : { before }) },
        ]));
        if (!Array.isArray(next))
            return unread;
        rows.push(...next);
        const last = next.at(-1);
        if (next.length < SVM_HISTORY_LIMIT || (last !== undefined && beforeSigning(last)))
            break;
    }
    // A row with no memo field can still be this payment, because some nodes leave memos out.
    const candidates = rows
        .filter((r) => r?.err == null && !beforeSigning(r) && (mine(r) || typeof r.memo !== "string"))
        .sort((a, b) => Number(mine(b)) - Number(mine(a)));
    let open = candidates.length > SVM_MAX_OPENED;
    for (const r of candidates.slice(0, SVM_MAX_OPENED)) {
        const signature = typeof r.signature === "string" ? r.signature : null;
        const tx = signature === null ? null : (await rpc("getTransaction", [
            signature, { encoding: "base64", commitment: "confirmed", maxSupportedTransactionVersion: 0 },
        ]));
        const raw = Array.isArray(tx?.transaction) ? tx.transaction[0] : null;
        const message = typeof raw === "string" ? svmMessageB64(raw) : null;
        if (message === null)
            open = true;
        else if (message === row.messageB64)
            return { kind: "used", txHash: signature };
    }
    if (open || row.lastValidBlockHeight === null)
        return unread;
    if (height <= row.lastValidBlockHeight)
        return { kind: "unexpired_unused" };
    const oldest = rows.at(-1);
    if (oldest === undefined || !beforeSigning(oldest))
        return unread;
    // Read after the history: a node only ever forgets more, so what it holds now it also held then.
    const genesis = await rpc("getGenesisHash", []);
    const first = await rpc("getFirstAvailableBlock", []);
    if (!isGenesisOf(genesis, row.network) || row.signedSlot === null)
        return unread;
    return Number.isSafeInteger(first) && first <= row.signedSlot ? { kind: "expired_unused" } : unread;
}
/**
 * Reads the chain for a signed Solana transaction that was written down, for example in a receipt. Unverified when the
 * record does not say when the transaction stops being valid and the chain does not hold it.
 */
export async function checkSvmTransaction(args) {
    let messageB64;
    try {
        messageB64 = svmMessageB64(args.transactionB64);
    }
    catch {
        messageB64 = null;
    }
    if (messageB64 === null)
        return { kind: "unverified", reason: "journal_record_invalid" };
    const { memo, lastValidBlockHeight, signedSlot, payer, rpcUrl } = args;
    const network = args.network ?? SOLANA_MAINNET_NETWORK;
    return checkSvmPayment({ resource: "", network, memo, messageB64, lastValidBlockHeight, signedSlot, payer, rpcUrl, signedAtMs: 0 }, args.fetch);
}
/**
 * An earlier payment that went through is open in one of two ways. The seller gave no complete answer: no extra code.
 * The seller answered and the answer did not reach the caller: this code, on every path that stops for that payment.
 */
export const ANSWER_NOT_DELIVERED = "answer_not_delivered";
export function answerNotDeliveredCodes(record) {
    return record?.answerPending === true ? [ANSWER_NOT_DELIVERED] : [];
}
export function settledDetail(record) {
    return ["journal_authorization_used", ...answerNotDeliveredCodes(record)].join(":");
}
const ledgerKeyOf = (ctx) => spendLedgerRequestKey(ctx.key, ctx.named, ctx.network, ctx.payer);
function isJournalRecord(v) {
    return recordIsWellFormed(v);
}
/** The wallet was asked and did not sign, so no payment exists behind this record. */
export function isUnsigned(stored) {
    return isJournalRecord(stored) && stored.state === "unsigned";
}
/** A job that ended up paying another URL (safePay's alternative) is still the same job. */
const aliases = new Map();
export function linkRequest(ctx, paidKey) {
    const from = memoryKey(ctx);
    const to = memoryKey({ ...ctx, key: paidKey });
    if (from !== to && live.has(to))
        aliases.set(from, to);
}
/** Drops what this process remembers, once the caller's own journal has settled the question. An in-flight payment stays. */
export function forgetPayment(ctx) {
    const key = memoryKey(ctx);
    if (live.get(key)?.inFlight === false)
        live.delete(key);
}
/**
 * Looks at one earlier payment. Never signs, never reserves. With `peek` a payment that the caller chose to repeat stays
 * remembered: a call that is refused later must leave it as it was.
 */
export async function readEarlierPayment(ctx, peek = false) {
    await waitBeforeReadingPaymentStores();
    const own = memoryKey(ctx);
    const alias = aliases.get(own);
    if (alias !== undefined && !live.has(own)) {
        const row = live.get(alias);
        if (row === undefined)
            aliases.delete(own);
        else
            return readRow(ctx, alias, peek);
    }
    return readRow(ctx, own, peek);
}
async function readRow(ctx, memory, peek = false) {
    const row = live.get(memory);
    if (row !== undefined && Date.now() - row.atMs > KEEP_MS && !row.inFlight)
        live.delete(memory);
    else if (row !== undefined) {
        if (row.inFlight)
            return { ok: false, reason: "previous_payment_pending", detail: "in_progress", record: row.record };
        if (row.settled) {
            if (!ctx.allowRepeatPayment) {
                return { ok: false, reason: "previous_payment_settled", detail: settledDetail(row.record), record: row.record };
            }
            if (!peek)
                live.delete(memory);
            return { ok: true, clearedExpired: false };
        }
        const check = row.svm !== null ? await checkSvmPayment(row.svm, ctx.fetch)
            : row.record !== null ? await checkEvmPayment({ record: row.record, profile: ctx.profile, rpcUrl: ctx.rpcUrl, fetch: ctx.fetch })
                : { kind: "unverified", reason: "journal_record_invalid" };
        if (live.get(memory) !== row)
            return readRow(ctx, memory, peek);
        if (check.kind === "used") {
            row.settled = true;
            if (row.record !== null && check.txHash !== null)
                row.record = { ...row.record, txHash: check.txHash };
        }
        const seen = judge(check, row.record, ctx, row.svm !== null ? row.svm.signedAtMs + 180_000 : null);
        if (seen.ok && !(peek && !seen.clearedExpired))
            live.delete(memory);
        const outcome = ledgerOutcomeOf(check);
        if (outcome !== null)
            await correctLedgerRow(row, outcome);
        return seen;
    }
    if (ctx.journal === null)
        return { ok: true, clearedExpired: false };
    let stored;
    try {
        stored = await ctx.journal.get(ctx.key);
    }
    catch {
        // A journal that cannot be read may hold a live payment.
        return { ok: false, reason: "previous_payment_pending", detail: "journal_unreadable", record: null };
    }
    if (stored === null || stored === undefined || isUnsigned(stored))
        return { ok: true, clearedExpired: false };
    const record = isJournalRecord(stored) ? stored : null;
    // A request the caller did not name is held as long as this process would hold it.
    if (record !== null && !ctx.named && Date.now() - Date.parse(record.recordedAt) > KEEP_MS && Number(record.validBefore) * 1000 < Date.now()) {
        return { ok: true, clearedExpired: false };
    }
    if (record !== null &&
        record.state === "paid" &&
        record.delivered === true &&
        record.answerPending !== true &&
        !ctx.named) {
        return { ok: true, clearedExpired: false };
    }
    if (record !== null && record.state === "paid" && record.delivered === true && record.answerPending === true && !ctx.allowRepeatPayment) {
        return { ok: false, reason: "previous_payment_settled", detail: settledDetail(record), record };
    }
    const check = record === null ? { kind: "unverified", reason: "journal_record_invalid" }
        : await checkEvmPayment({ record, profile: ctx.profile, rpcUrl: ctx.rpcUrl, fetch: ctx.fetch });
    return judge(check, record, ctx, null);
}
function judge(check, record, ctx, svmDeadMs) {
    if (check.kind === "expired_unused")
        return { ok: true, clearedExpired: true };
    if (check.kind === "used") {
        if (ctx.allowRepeatPayment)
            return { ok: true, clearedExpired: false };
        const seen = record === null || check.txHash === null ? record : { ...record, txHash: check.txHash };
        return { ok: false, reason: "previous_payment_settled", detail: settledDetail(seen), record: seen };
    }
    if (check.kind === "unexpired_unused")
        return { ok: false, reason: "previous_payment_pending", detail: "journal_authorization_unexpired", record };
    // The chain could not be read. Past validBefore the earlier payment cannot settle any more, so the only open
    // question is whether it already did, and the caller may answer it with allowRepeatPayment.
    const deadMs = svmDeadMs ?? (record === null ? null : Number(record.validBefore) * 1000 + 60_000);
    if (ctx.allowRepeatPayment && deadMs !== null && Date.now() > deadMs)
        return { ok: true, clearedExpired: false };
    return { ok: false, reason: "previous_payment_pending", detail: check.reason, record };
}
/** What a chain read says about a ledger row. Null when it settles nothing. */
function ledgerOutcomeOf(check) {
    if (check.kind === "expired_unused")
        return "released";
    if (check.kind === "used")
        return { kind: "settled", delivered: false };
    return null;
}
/**
 * Writes what the chain showed to the ledger row of a payment this process remembers. A row that changed since is left
 * as it is, and a write that fails is left to the next reservation, which reads the chain itself.
 */
async function correctLedgerRow(liveRow, outcome) {
    const kept = liveRow.ledgerRow;
    if (kept === null || (kept.state !== "reserved" && kept.state !== "unknown"))
        return;
    liveRow.ledgerRow = null;
    try {
        await kept.ledger.finishPaymentIfUnchanged({
            nowMs: Date.now(), rowId: kept.id, expectedState: kept.state, expectedUpdatedAt: kept.updatedAt, outcome,
        });
    }
    catch {
        // The row stays as it was.
    }
}
async function finishLedgerRow(ctx, liveRow, outcome) {
    const rowId = liveRow.ledgerRowId;
    if (rowId === null || ctx.spendLedger === null)
        return;
    const nowMs = Date.now();
    const result = await ctx.spendLedger.finishPayment({ nowMs, rowId, outcome });
    if (!result.ok) {
        liveRow.ledgerNotices.push(result.refusal.code);
        return;
    }
    liveRow.ledgerRowId = null;
    if (liveRow.ledgerRow !== null) {
        const state = typeof outcome === "string" ? outcome : outcome.kind === "settled" ? "settled" : "unknown";
        liveRow.ledgerRow = { ...liveRow.ledgerRow, state, updatedAt: nowMs };
    }
}
function reconcileProfileAndRpc(ctx, pending) {
    // The row decides which chain is read, not the call. The check compares the RPC's genesis hash with the row's network.
    if (pending.svm !== null)
        return { profile: ctx.profile, rpcUrl: ctx.svmRpcUrl ?? null };
    const callNetwork = ctx.ledgerFacts?.network ?? ctx.profile.network;
    if (pending.network === callNetwork) {
        return { profile: ctx.profile, rpcUrl: ctx.rpcUrl };
    }
    const rowProfile = profileForCaip2(pending.network);
    if (rowProfile !== null) {
        return { profile: rowProfile, rpcUrl: DEFAULT_PAYMENT_RPC_URLS[rowProfile.name] ?? null };
    }
    return null;
}
/** EVM facts from a spend-ledger row, for `previousPayment` and chain checks. No signature fields. */
export function journalRecordFromSpendLedgerRow(row, profile) {
    if (row.evm === null)
        return null;
    const state = row.state === "settled" ? (row.delivered === true ? "paid" : "failed") : "signing";
    return {
        idempotencyKey: row.requestKey,
        resource: "",
        network: row.network,
        chainId: profile.chainId,
        payer: row.payer,
        payTo: row.payTo,
        asset: row.asset,
        amount: row.amountMicros,
        nonce: row.evm.nonce,
        validAfter: row.evm.validAfter,
        validBefore: row.evm.validBefore,
        recordedAt: new Date(row.at).toISOString(),
        state,
        txHash: row.txHash,
        ...(row.delivered === null || row.delivered === undefined ? {} : { delivered: row.delivered }),
        ...(row.answerPending === true ? { answerPending: true } : {}),
        ...(row.answerSavedPath === undefined ? {} : { answerSavedPath: row.answerSavedPath }),
    };
}
/** Reads the chain for one ledger row. Null when this call has no way to read that chain. */
async function checkLedgerRow(ctx, row) {
    const rail = reconcileProfileAndRpc(ctx, row);
    if (rail === null)
        return null;
    const base = journalRecordFromSpendLedgerRow(row, rail.profile);
    if (base !== null) {
        const record = { ...base, state: "signing", txHash: null };
        return checkEvmPayment({ record, profile: rail.profile, rpcUrl: rail.rpcUrl, fetch: ctx.fetch });
    }
    if (row.svm === null || rail.rpcUrl === null)
        return null;
    return checkSvmPayment({
        resource: "",
        network: row.network,
        memo: row.svm.memo,
        messageB64: row.svm.messageB64,
        lastValidBlockHeight: row.svm.lastValidBlockHeight,
        signedSlot: row.svm.signedSlot,
        payer: row.payer,
        rpcUrl: rail.rpcUrl,
        signedAtMs: row.at,
    }, ctx.fetch);
}
async function chainOutcomeForPendingRow(ctx, pending) {
    const check = await checkLedgerRow(ctx, pending);
    return check === null ? null : ledgerOutcomeOf(check);
}
async function tryReconcileLedgerPending(ctx, pending) {
    if (ctx.spendLedger === null)
        return false;
    const outcome = await chainOutcomeForPendingRow(ctx, pending);
    if (outcome === null)
        return false;
    const nowMs = Date.now();
    const result = await ctx.spendLedger.finishPaymentIfUnchanged({
        nowMs,
        rowId: pending.id,
        expectedState: pending.state,
        expectedUpdatedAt: pending.updatedAt,
        outcome,
    });
    return result.ok;
}
/**
 * Reads the chain once for a ledger row whose result is unclear, and writes what it shows to that row. For a caller that
 * stops at the ledger before a payment starts. True when the row was corrected. Signs nothing.
 */
export async function reconcileSpendLedgerRow(args) {
    if (args.row.state !== "reserved" && args.row.state !== "unknown")
        return false;
    return tryReconcileLedgerPending({ profile: args.profile, rpcUrl: args.rpcUrl, fetch: args.fetch, spendLedger: args.ledger, ledgerFacts: null }, args.row);
}
const SPEND_LEDGER_INFRA_FAILURES = new Set([
    "spend_ledger_unreadable",
    "spend_ledger_unwritable",
    "spend_ledger_busy",
]);
function ledgerInfraBlocksSigning(refusal) {
    if (!SPEND_LEDGER_INFRA_FAILURES.has(refusal.code))
        return true;
    return refusal.rulesActive !== false;
}
async function reserveOnSpendLedger(ctx, liveRow, railFacts, payerBalance) {
    const facts = ctx.ledgerFacts;
    const ledger = ctx.spendLedger;
    if (facts === null || ledger === null) {
        throw new SpendLedgerRefusal("spend_ledger_unreadable");
    }
    const input = {
        nowMs: facts.nowMs,
        amountMicros: facts.amountMicros,
        network: facts.network,
        testnet: facts.testnet,
        payer: facts.payer,
        payTo: facts.payTo,
        asset: facts.asset,
        host: facts.host,
        resourceId: facts.resourceId,
        requestKey: facts.requestKey,
        named: facts.named,
        jobKeys: facts.jobKeys,
        evm: railFacts.evm,
        svm: railFacts.svm,
        tool: facts.tool,
        intent: facts.intent,
        allowRepeatPayment: ctx.allowRepeatPayment,
        ...(facts.findBuy === undefined ? {} : { findBuy: facts.findBuy }),
        ...(facts.callStart === undefined ? {} : { callStart: facts.callStart }),
        ...(payerBalance === null ? {} : { payerBalance }),
    };
    const reconcileExpired = (row) => chainOutcomeForPendingRow(ctx, row);
    for (let attempt = 0; attempt < 2; attempt++) {
        const reserved = await ledger.reservePayment(input, { reconcileExpiredPending: reconcileExpired });
        if (reserved.ok) {
            liveRow.ledgerRow = { ledger, id: reserved.rowId, state: "reserved", updatedAt: facts.nowMs };
            return reserved.rowId;
        }
        if (reserved.refusal.code === "previous_payment_pending" &&
            reserved.refusal.pendingRow !== undefined &&
            attempt === 0 &&
            (await tryReconcileLedgerPending(ctx, reserved.refusal.pendingRow))) {
            continue;
        }
        if (!ledgerInfraBlocksSigning(reserved.refusal)) {
            liveRow.ledgerNotices.push(reserved.refusal.code);
            return null;
        }
        throw reserved.refusal;
    }
    throw new SpendLedgerRefusal("previous_payment_pending");
}
/** Null when the caller did not ask for the check, or the balance could not be read. The payment then goes on, and the result says so. */
async function readPayerBalance(ctx, row, source, rpcUrl) {
    if (ctx.checkBalance !== true)
        return null;
    const readAtMs = Date.now();
    const micros = rpcUrl === null ? null : await readUsdcBalance(source, rpcUrl, ctx.fetch, BALANCE_CHECK_MS);
    if (micros !== null)
        return { micros, readAtMs };
    row.ledgerNotices.push(BALANCE_UNCHECKED);
    return null;
}
/** For a payment that no spend ledger compared with the balance. The shared ledger refuses before it adds a row. */
function refuseShortBalance(pays, balance) {
    if (balance === null)
        return;
    const { network, asset, payer, amount } = pays;
    const shortfall = balanceShortfall({ network, asset, address: payer, amountMicros: BigInt(amount) }, balance.micros, 0n);
    if (shortfall !== null)
        throw new SpendLedgerRefusal("payer_insufficient_balance", { shortfall });
}
/** Checks the earlier payment and takes the request in one step, so two calls cannot both sign. */
export async function claimPayment(ctx) {
    const own = memoryKey(ctx);
    const beforeKey = live.has(own) ? own : aliases.get(own) ?? own;
    const before = live.get(beforeKey);
    const earlier = await readEarlierPayment(ctx);
    if (!earlier.ok)
        return { earlier, claim: null };
    // No await between this check and the set below.
    if (live.has(memoryKey(ctx)))
        return claimPayment(ctx);
    const row = {
        inFlight: true,
        atMs: Date.now(),
        record: null,
        svm: null,
        svmAnswerPending: false,
        settled: false,
        ledgerRowId: null,
        ledgerRow: null,
        ledgerNotices: [],
    };
    live.set(memoryKey(ctx), row);
    for (const [k, r] of live)
        if (!r.inFlight && Date.now() - r.atMs > KEEP_MS)
            live.delete(k);
    const memoryRelease = () => {
        if (live.get(memoryKey(ctx)) === row)
            live.delete(memoryKey(ctx));
        if (before !== undefined && !live.has(beforeKey))
            live.set(beforeKey, before);
    };
    const save = async (patch) => {
        if (row.record === null)
            return;
        row.record = { ...row.record, ...patch };
        // After the signature the record in memory still guards this process, so a failed update does not hide the result.
        try {
            await ctx.journal?.put(ctx.key, row.record);
        }
        catch {
            // Memory holds it.
        }
    };
    /** The record this claim replaced: an earlier purchase the caller chose to repeat, or one that expired unused. */
    let replaced = null;
    const claim = {
        signingEvm: async (input) => {
            const { chainId, asset, payer } = input;
            const balance = await readPayerBalance(ctx, row, { chainId, asset, address: payer }, ctx.rpcUrl);
            if (ctx.spendLedger !== null && ctx.ledgerFacts !== null) {
                const evm = {
                    nonce: input.nonce,
                    validAfter: input.validAfter,
                    validBefore: input.validBefore,
                };
                row.ledgerRowId = await reserveOnSpendLedger(ctx, row, { evm, svm: null }, balance);
            }
            refuseShortBalance(input, balance);
            const record = {
                ...input, idempotencyKey: ctx.key, recordedAt: new Date().toISOString(), state: "signing", txHash: null,
            };
            if (ctx.journal !== null) {
                try {
                    const stored = await ctx.journal.get(ctx.key);
                    replaced = isJournalRecord(stored) ? stored : null;
                    await ctx.journal.put(ctx.key, record);
                }
                catch (err) {
                    if (row.ledgerRowId !== null)
                        await finishLedgerRow(ctx, row, "released");
                    throw new Error(`payment_journal_unwritable: ${err instanceof Error ? err.message : String(err)}`);
                }
            }
            row.record = record;
        },
        signingSvm: async (info, pays) => {
            const balance = await readPayerBalance(ctx, row, { solanaNetwork: info.network, tokenAccount: pays.tokenAccount }, info.rpcUrl);
            if (ctx.spendLedger !== null && ctx.ledgerFacts !== null) {
                const svm = {
                    memo: info.memo,
                    messageB64: info.messageB64,
                    lastValidBlockHeight: info.lastValidBlockHeight,
                    signedSlot: info.signedSlot,
                };
                row.ledgerRowId = await reserveOnSpendLedger(ctx, row, { evm: null, svm }, balance);
            }
            refuseShortBalance({ ...pays, network: info.network, payer: info.payer }, balance);
        },
        signedSvm: (info) => {
            row.svm = { ...info, signedAtMs: Date.now() };
        },
        release: async () => {
            memoryRelease();
            await finishLedgerRow(ctx, row, "released");
            // A failed write leaves the "signing" record, which holds the next call until it expires. That errs on the safe side.
            if (row.record !== null && ctx.journal !== null) {
                try {
                    await ctx.journal.put(ctx.key, replaced ?? { ...row.record, state: "unsigned" });
                }
                catch {
                    // See above.
                }
            }
        },
        releaseUnsent: async () => {
            memoryRelease();
            await finishLedgerRow(ctx, row, { kind: "hold_unknown", sent: false });
            if (row.record !== null && ctx.journal !== null) {
                try {
                    await ctx.journal.put(ctx.key, replaced ?? { ...row.record, state: "unsigned" });
                }
                catch {
                    // See above.
                }
            }
        },
        complete: async (txHash) => {
            const holdAck = ctx.holdUntilAcknowledged === true;
            await save({
                state: "paid",
                delivered: true,
                ...(holdAck ? { answerPending: true } : { answerPending: false }),
                ...(txHash === null ? {} : { txHash }),
            });
            await finishLedgerRow(ctx, row, holdAck ? { kind: "settled", delivered: true, answerPending: true } : { kind: "settled", delivered: true });
            row.inFlight = false;
            row.settled = true;
            // A named job stays remembered after the answer is delivered, so only an unnamed one waits to be cleared.
            row.svmAnswerPending = holdAck && !ctx.named && row.svm !== null;
            if (!holdAck && !ctx.named)
                live.delete(memoryKey(ctx));
        },
        hold: async ({ settled, txHash }) => {
            row.inFlight = false;
            row.settled = settled;
            await save({ state: "failed", ...(txHash === null ? {} : { txHash }) });
            await finishLedgerRow(ctx, row, settled ? { kind: "settled", delivered: false } : "unknown");
        },
        dead: async () => {
            await save({ state: "failed" });
            await finishLedgerRow(ctx, row, "released");
            live.delete(memoryKey(ctx));
        },
        record: () => row.record,
        ledgerNotices: () => row.ledgerNotices,
    };
    return { earlier, claim };
}
const NO_EARLIER = { paymentState: "not_paid", previousPayment: null, unreadable: false };
const UNREAD_EARLIER = {
    paymentState: "may_have_paid", previousPayment: null, unreadable: true, unreadableReason: "journal_unreadable",
};
/**
 * The state of the money for a call that stopped before it signed. Every such call ends here, because the reason for
 * the stop (the seller is down, the verdict changed, a limit is used up) says nothing about an earlier payment for the
 * same request. "not_paid" comes back only when the records were read and hold none. Never throws, never signs.
 */
async function reportOf(reads) {
    let found = NO_EARLIER;
    try {
        for (const read of await reads()) {
            const earlier = await read();
            if (earlier.ok)
                continue;
            const codes = earlier.ledgerCodes === undefined ? {} : { reasonCodes: earlier.ledgerCodes };
            if (earlier.reason === "previous_payment_settled")
                return { paymentState: "paid", previousPayment: earlier.record, unreadable: false, ...codes };
            if (found === NO_EARLIER) {
                const unread = earlier.detail === "journal_unreadable" || earlier.detail === "spend_ledger_unreadable" ? earlier.detail : null;
                found = {
                    paymentState: "may_have_paid", previousPayment: earlier.record, unreadable: unread !== null,
                    ...(unread === null ? {} : { unreadableReason: unread }),
                    ...codes,
                };
            }
        }
        return found;
    }
    catch {
        return UNREAD_EARLIER;
    }
}
const UNREAD_LEDGER = {
    ok: false, reason: "previous_payment_pending", detail: "spend_ledger_unreadable", record: null, ledgerCodes: ["spend_ledger_unreadable"],
};
/** Open rows of one request that one call reads on the chain. */
const MAX_LEDGER_ROWS_READ = 5;
/**
 * What the spend ledger knows about earlier payments, for a call that stopped before it reserved. It reads the ledger,
 * and the chain once for each open row that matches, and it writes nothing: the next reservation corrects the rows.
 * A ledger that cannot be read, or has no {@link SpendLedger.listOpenPayments}, leaves the question open.
 */
async function readLedgerPayments(ctx, matches) {
    if (ctx.spendLedger === null)
        return { ok: true, clearedExpired: false };
    let rows;
    try {
        const listed = await ctx.spendLedger.listOpenPayments?.();
        if (listed?.ok !== true)
            return UNREAD_LEDGER;
        rows = [];
        for (const row of listed.rows)
            if (await matches(row))
                rows.push(row);
    }
    catch {
        return UNREAD_LEDGER;
    }
    // Side by side, so several open rows take as long as one.
    const checks = await Promise.all(rows.map((row, i) => row.state === "settled" || i >= MAX_LEDGER_ROWS_READ ? null : checkLedgerRow(ctx, row)));
    let pending = null;
    for (const [i, row] of rows.entries()) {
        const profile = profileForCaip2(row.network) ?? ctx.profile;
        const record = journalRecordFromSpendLedgerRow(row, profile);
        const settled = (txHash) => ({
            ok: false, reason: "previous_payment_settled", detail: settledDetail(row), ledgerCodes: ["previous_payment_settled", settledDetail(row)],
            record: record === null || txHash === null ? record : { ...record, txHash },
        });
        if (row.state === "settled")
            return settled(null);
        const check = checks[i] ?? null;
        if (check?.kind === "used")
            return settled(check.txHash);
        if (check?.kind !== "expired_unused") {
            const detail = check?.kind === "unexpired_unused" ? "journal_authorization_unexpired" : check?.reason ?? "journal_rpc_unreadable";
            pending ??= { ok: false, reason: "previous_payment_pending", detail, record, ledgerCodes: ["previous_payment_pending", detail] };
        }
    }
    return pending ?? { ok: true, clearedExpired: rows.length > 0 };
}
const rowHasKey = (keys) => (row) => keys.has(row.requestKey) || row.jobKeys.some((k) => keys.has(k));
/** False only when the ledger was read and holds no open payment at all. Then there is nothing to look up. */
async function ledgerMayHoldPayment(ledger) {
    if (ledger === null)
        return false;
    try {
        const listed = await ledger.listOpenPayments?.();
        return listed?.ok !== true || listed.rows.length > 0;
    }
    catch {
        return true;
    }
}
/** What the spend ledger knows about a job that is not one request, for example a find-and-buy job. Never throws. */
export function reportLedgerJob(args) {
    const profile = CHAIN_PROFILES.base;
    return reportOf(async () => [() => readLedgerPayments({
            profile, rpcUrl: args.rpcUrl === undefined ? DEFAULT_PAYMENT_RPC_URLS[profile.name] : args.rpcUrl,
            fetch: args.fetch, spendLedger: args.ledger, ledgerFacts: null,
        }, rowHasKey(new Set(args.jobKeys)))]);
}
/**
 * {@link reportOf} for the functions of this package. A result that carries a signature of this call is left alone.
 * The wallet's address is read only when there is something to look up. `explain` adds reasons to the result.
 * `jobKeys` are the other keys the payment would have had on the spend ledger.
 */
export async function reportEarlierPayment(result, kept, context, explain) {
    if (result.signed || result.paymentState !== "not_paid")
        return result;
    if (live.size === 0 && kept.journal === null && !(await ledgerMayHoldPayment(kept.spendLedger)))
        return result;
    const report = await reportOf(async () => {
        const ctx = { ...(await context()), allowRepeatPayment: false };
        return [() => readEarlierPayment(ctx), async () => readLedgerPayments(ctx, rowHasKey(new Set([await ledgerKeyOf(ctx), ...kept.jobKeys])))];
    });
    if (report.paymentState === "not_paid")
        return result;
    const told = { ...result, paymentState: report.paymentState, previousPayment: report.previousPayment };
    const reasons = report.reasonCodes ?? (report.unreadableReason === undefined ? [] : [report.unreadableReason]);
    return reasons.length === 0 ? told : explain(told, reasons);
}
/**
 * For a tool that stops a request before it calls a paying function: what happened to earlier payments for it.
 * Say what this returns instead of "not paid". Never throws, never signs.
 */
export function findEarlierPayment(query) {
    const journal = query.paymentJournal ?? null;
    const base = (profile) => ({
        profile,
        rpcUrl: query.rpcUrl === undefined ? DEFAULT_PAYMENT_RPC_URLS[profile.name] : query.rpcUrl,
        fetch: query.fetch ?? globalThis.fetch,
        scope: query.journalScope ?? null,
        named: query.idempotencyKey !== undefined,
        allowRepeatPayment: false,
        svmRpcUrl: query.svmRpcUrl ?? null,
        spendLedger: query.spendLedger ?? null,
        ledgerFacts: null,
    });
    const jobKeys = query.jobKeys ?? [];
    return reportOf(async () => {
        const { url, payer } = query;
        const keyOf = (network, wallet, resource) => paymentRequestKey({
            ...(query.idempotencyKey === undefined ? {} : { idempotencyKey: query.idempotencyKey }),
            network, payer: wallet, resource,
            request: { method: (query.method ?? "GET").toUpperCase(), body: query.body ?? null },
        });
        if (typeof url === "string" && payer !== null) {
            const of = async (network, profile, kept) => ({
                ...base(profile), network, payer,
                journal: kept,
                key: await keyOf(network, payer, url),
            });
            const profiles = query.network === undefined ? Object.values(CHAIN_PROFILES) : [CHAIN_PROFILES[query.network]];
            const contexts = payer.startsWith("0x")
                ? await Promise.all(profiles.map((p) => of(p.network, p, journal)))
                : [await of(SOLANA_MAINNET_NETWORK, CHAIN_PROFILES.base, null)];
            const keys = new Set([...(await Promise.all(contexts.map(ledgerKeyOf))), ...jobKeys]);
            return [...contexts.map((ctx) => () => readEarlierPayment(ctx)), () => readLedgerPayments(contexts[0], rowHasKey(keys))];
        }
        const same = typeof url === "function" ? url : sameUrl(url);
        // A journal that cannot list its records cannot answer this question.
        if (journal !== null && typeof journal.list !== "function")
            throw new Error("journal_cannot_list");
        const stored = journal === null ? [] : await journal.list();
        const profileOf = (network) => Object.values(CHAIN_PROFILES).find((p) => p.network === network) ?? CHAIN_PROFILES.base;
        const inMemory = [...live].filter(([, r]) => {
            const resource = r.record?.resource ?? r.svm?.resource;
            return resource !== undefined && same(resource);
        });
        return [
            ...inMemory.map(([key, r]) => () => readRow({ ...base(profileOf(r.record?.network ?? "")), journal: null, key }, key)),
            ...stored.filter((r) => same(r.resource)).map((r) => () => readRow({ ...base(profileOf(r.network)), journal, key: r.idempotencyKey, named: false }, NO_MEMORY)),
            ...(typeof url === "string"
                ? [() => readLedgerPayments(base(CHAIN_PROFILES.base), async (row) => rowHasKey(new Set([
                        await spendLedgerRequestKey(await keyOf(row.network, row.payer, url), query.idempotencyKey !== undefined, row.network, row.payer),
                        ...jobKeys,
                    ]))(row))]
                : [async () => ((await ledgerMayHoldPayment(query.spendLedger ?? null)) ? UNREAD_LEDGER : { ok: true, clearedExpired: false })]),
        ];
    });
}
/** Not the key of any row in memory, so only the journal is read. */
const NO_MEMORY = "";
/** Clears in-process memory for a payment whose answer was acknowledged (by authorization nonce, or by memo on Solana). */
export function acknowledgeLiveByNonce(nonce) {
    let cleared = false;
    for (const [key, row] of live) {
        const evm = row.record?.answerPending === true && row.record.nonce === nonce;
        const svm = row.svmAnswerPending && row.svm?.memo === nonce;
        if (!evm && !svm)
            continue;
        live.delete(key);
        cleared = true;
    }
    return cleared;
}
function sameUrl(wanted) {
    const plain = (raw) => {
        const u = new URL(raw);
        u.hash = "";
        return u.href;
    };
    const want = plain(wanted);
    return (url) => plain(url) === want;
}
/** For tests: forget every payment this process remembers. */
export function resetPaymentGuardForTests() {
    live.clear();
    aliases.clear();
}
