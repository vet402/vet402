import { AUTHORIZATION_USED_TOPIC, checkJournalRecord, recordIsWellFormed, rpcCaller, } from "./safe-pay-journal.js";
import { sellerBodyBytes } from "./seller-request.js";
/** Public JSON-RPC endpoints of the chain operator, read only after a payment whose result is unclear. */
export const DEFAULT_PAYMENT_RPC_URLS = {
    base: "https://mainnet.base.org",
    "base-sepolia": "https://sepolia.base.org",
};
const RPC_TIMEOUT_MS = 5_000;
const KEEP_MS = 24 * 60 * 60 * 1000;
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
    return `vet402:request:${await sha256Hex(new TextEncoder().encode(`${head}\n${body}`))}`;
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
/**
 * Reads whether a signed Solana transaction landed. The memo is a value only this SDK made. The blockhash is read
 * first: once it is too old, a transaction that has not landed can never land.
 */
async function checkSvmPayment(row, fetchFn) {
    try {
        const rpc = rpcCaller(fetchFn, row.rpcUrl, RPC_TIMEOUT_MS);
        const valid = (await rpc("isBlockhashValid", [row.recentBlockhash, { commitment: "confirmed" }]));
        if (typeof valid?.value !== "boolean")
            return { kind: "unverified", reason: "journal_rpc_unreadable" };
        const rows = (await rpc("getSignaturesForAddress", [row.payer, { limit: 1000, commitment: "confirmed" }]));
        if (!Array.isArray(rows))
            return { kind: "unverified", reason: "journal_rpc_unreadable" };
        const hit = rows.find((r) => typeof r?.memo === "string" && r.memo.includes(row.memo));
        if (hit)
            return hit.err == null ? { kind: "used", txHash: typeof hit.signature === "string" ? hit.signature : null } : { kind: "expired_unused" };
        if (valid.value)
            return { kind: "unexpired_unused" };
        // The list must reach back past the signature before "not there" means anything.
        const oldest = rows.at(-1)?.blockTime;
        const reachesBack = rows.length < 1000 || (typeof oldest === "number" && oldest * 1000 < row.signedAtMs - 60_000);
        return reachesBack ? { kind: "expired_unused" } : { kind: "unverified", reason: "journal_rpc_unreadable" };
    }
    catch {
        return { kind: "unverified", reason: "journal_rpc_unreadable" };
    }
}
function isJournalRecord(v) {
    return recordIsWellFormed(v);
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
/** Looks at one earlier payment. Never signs, never reserves. */
export async function readEarlierPayment(ctx) {
    const own = memoryKey(ctx);
    const alias = aliases.get(own);
    if (alias !== undefined && !live.has(own)) {
        const row = live.get(alias);
        if (row === undefined)
            aliases.delete(own);
        else
            return readRow(ctx, alias);
    }
    return readRow(ctx, own);
}
async function readRow(ctx, memory) {
    const row = live.get(memory);
    if (row !== undefined && Date.now() - row.atMs > KEEP_MS && !row.inFlight)
        live.delete(memory);
    else if (row !== undefined) {
        if (row.inFlight)
            return { ok: false, reason: "previous_payment_pending", detail: "in_progress", record: row.record };
        if (row.settled) {
            if (!ctx.allowRepeatPayment)
                return { ok: false, reason: "previous_payment_settled", detail: "journal_authorization_used", record: row.record };
            live.delete(memory);
            return { ok: true, clearedExpired: false };
        }
        const check = row.svm !== null ? await checkSvmPayment(row.svm, ctx.fetch)
            : row.record !== null ? await checkEvmPayment({ record: row.record, profile: ctx.profile, rpcUrl: ctx.rpcUrl, fetch: ctx.fetch })
                : { kind: "unverified", reason: "journal_record_invalid" };
        if (live.get(memory) !== row)
            return readRow(ctx, memory);
        if (check.kind === "used") {
            row.settled = true;
            if (row.record !== null && check.txHash !== null)
                row.record = { ...row.record, txHash: check.txHash };
        }
        const seen = judge(check, row.record, ctx, row.svm !== null ? row.svm.signedAtMs + 180_000 : null);
        if (seen.ok)
            live.delete(memory);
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
    if (stored === null || stored === undefined)
        return { ok: true, clearedExpired: false };
    const record = isJournalRecord(stored) ? stored : null;
    // A request the caller did not name is held as long as this process would hold it.
    if (record !== null && !ctx.named && Date.now() - Date.parse(record.recordedAt) > KEEP_MS && Number(record.validBefore) * 1000 < Date.now()) {
        return { ok: true, clearedExpired: false };
    }
    if (record !== null && record.state === "paid" && record.delivered === true && !ctx.named)
        return { ok: true, clearedExpired: false };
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
        return { ok: false, reason: "previous_payment_settled", detail: "journal_authorization_used", record: seen };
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
/** Checks the earlier payment and takes the request in one step, so two calls cannot both sign. */
export async function claimPayment(ctx) {
    const earlier = await readEarlierPayment(ctx);
    if (!earlier.ok)
        return { earlier, claim: null };
    // No await between this check and the set below.
    if (live.has(memoryKey(ctx)))
        return claimPayment(ctx);
    const row = { inFlight: true, atMs: Date.now(), record: null, svm: null, settled: false };
    live.set(memoryKey(ctx), row);
    for (const [k, r] of live)
        if (!r.inFlight && Date.now() - r.atMs > KEEP_MS)
            live.delete(k);
    const save = async (patch) => {
        if (row.record === null)
            return;
        row.record = { ...row.record, ...patch };
        // After the signature the record in memory still guards this process, so a failed update does not hide the result.
        if (ctx.journal !== null)
            await Promise.resolve(ctx.journal.put(ctx.key, row.record)).catch(() => undefined);
    };
    const claim = {
        signingEvm: async (input) => {
            const record = {
                ...input, idempotencyKey: ctx.key, recordedAt: new Date().toISOString(), state: "signing", txHash: null,
            };
            if (ctx.journal !== null) {
                try {
                    await ctx.journal.put(ctx.key, record);
                }
                catch (err) {
                    throw new Error(`payment_journal_unwritable: ${err instanceof Error ? err.message : String(err)}`);
                }
            }
            row.record = record;
        },
        signedSvm: (info) => {
            row.svm = { ...info, signedAtMs: Date.now() };
        },
        release: () => {
            if (live.get(memoryKey(ctx)) === row)
                live.delete(memoryKey(ctx));
        },
        complete: async (txHash) => {
            await save({ state: "paid", delivered: true, ...(txHash === null ? {} : { txHash }) });
            if (ctx.named) {
                row.inFlight = false;
                row.settled = true;
            }
            else
                live.delete(memoryKey(ctx));
        },
        hold: async ({ settled, txHash }) => {
            row.inFlight = false;
            row.settled = settled;
            await save({ state: "failed", ...(txHash === null ? {} : { txHash }) });
        },
        dead: async () => {
            await save({ state: "failed" });
            live.delete(memoryKey(ctx));
        },
        record: () => row.record,
    };
    return { earlier, claim };
}
/**
 * A call can be refused before it reaches the guard: the seller is down, or the verdict changed. "Not paid" would
 * then hide an earlier payment for the same request, so the earlier one is looked up and reported. The reasons
 * stay as they are. The wallet's address is read only when there is something to look up.
 */
export async function reportEarlierPayment(result, journal, context) {
    if (result.status !== "refused" || result.paymentState !== "not_paid" || (live.size === 0 && journal === null))
        return result;
    let earlier;
    try {
        earlier = await readEarlierPayment({ ...(await context()), allowRepeatPayment: false });
    }
    catch {
        return result;
    }
    if (earlier.ok)
        return result;
    return {
        ...result,
        paymentState: earlier.reason === "previous_payment_settled" ? "paid" : "may_have_paid",
        previousPayment: earlier.record,
    };
}
/** For tests: forget every payment this process remembers. */
export function resetPaymentGuardForTests() {
    live.clear();
    aliases.clear();
}
