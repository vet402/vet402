/**
 * Shared spend ledger (pure logic). No filesystem imports.
 *
 * Rows record public payment facts only. Totals use micro-dollar bigints.
 * Rolling windows match {@link evaluateSpendRules} in spend-rules.ts.
 */
import { profileForCaip2 } from "./chain-profile.js";
import { evaluateSpendRules, } from "./spend-rules.js";
export const LEDGER_VERSION = 1;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const PRUNE_AFTER_MS = 7 * DAY_MS;
const MICROS_PER_USD = 1000000n;
export const SPEND_LEDGER_FAILURES = [
    "spend_ledger_unreadable",
    "spend_ledger_unwritable",
    "spend_ledger_busy",
    "spend_rules_unreadable",
    "spend_rules_invalid",
    "spend_rules_missing",
    "spend_rule_refused",
    "previous_payment_pending",
];
const ROW_STRING_FIELDS = [
    "id",
    "state",
    "kind",
    "amountMicros",
    "network",
    "payer",
    "payTo",
    "asset",
    "host",
    "resourceId",
    "requestKey",
    "tool",
    "txHash",
];
const ROW_ALLOWED = new Set([
    ...ROW_STRING_FIELDS,
    "at",
    "updatedAt",
    "testnet",
    "named",
    "jobKeys",
    "evm",
    "svm",
    "delivered",
    "sent",
    "approvalUrl",
]);
const FORBIDDEN_ROW_KEYS = new Set([
    "signature",
    "privateKey",
    "secret",
    "apiKey",
    "body",
    "headers",
    "retrieval_token",
    "retrievalToken",
    "payment_header",
    "url",
]);
export class SpendLedgerRefusal extends Error {
    code;
    spendRule;
    /** When {@link SpendLedgerRefusal.code} is spend_ledger_busy, paths the operator may remove after stopping MCP. */
    busyFiles;
    constructor(code, opts) {
        super(code);
        this.name = "SpendLedgerRefusal";
        this.code = code;
        if (opts?.spendRule !== undefined)
            this.spendRule = opts.spendRule;
        if (opts?.busyFiles !== undefined)
            this.busyFiles = opts.busyFiles;
    }
}
function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parseMicrosString(raw) {
    if (typeof raw !== "string" || raw === "" || !/^\d+$/.test(raw))
        return null;
    try {
        return BigInt(raw);
    }
    catch {
        return null;
    }
}
function parseEvm(raw) {
    if (raw === null)
        return null;
    if (!isPlainObject(raw))
        return null;
    if (typeof raw.nonce !== "string" || typeof raw.validAfter !== "string" || typeof raw.validBefore !== "string")
        return null;
    return { nonce: raw.nonce, validAfter: raw.validAfter, validBefore: raw.validBefore };
}
function parseSvm(raw) {
    if (raw === null)
        return null;
    if (!isPlainObject(raw))
        return null;
    if (typeof raw.memo !== "string" || typeof raw.messageB64 !== "string")
        return null;
    const lvb = raw.lastValidBlockHeight;
    const slot = raw.signedSlot;
    if (lvb !== null && (typeof lvb !== "number" || !Number.isFinite(lvb)))
        return null;
    if (slot !== null && (typeof slot !== "number" || !Number.isFinite(slot)))
        return null;
    return {
        memo: raw.memo,
        messageB64: raw.messageB64,
        lastValidBlockHeight: lvb === null ? null : lvb,
        signedSlot: slot === null ? null : slot,
    };
}
/** Reject extra or secret-shaped fields on one ledger row. */
export function validateSpendLedgerRow(raw) {
    if (!isPlainObject(raw))
        return null;
    for (const key of Object.keys(raw)) {
        if (FORBIDDEN_ROW_KEYS.has(key))
            return null;
        if (!ROW_ALLOWED.has(key))
            return null;
    }
    const state = raw.state;
    const kind = raw.kind;
    if (state !== "reserved" && state !== "settled" && state !== "unknown" && state !== "released")
        return null;
    if (kind !== "payment" && kind !== "approval_hold")
        return null;
    if (typeof raw.id !== "string" || raw.id === "")
        return null;
    if (typeof raw.at !== "number" || !Number.isFinite(raw.at))
        return null;
    if (typeof raw.updatedAt !== "number" || !Number.isFinite(raw.updatedAt))
        return null;
    if (parseMicrosString(raw.amountMicros) === null)
        return null;
    for (const field of ROW_STRING_FIELDS) {
        const v = raw[field];
        if (field === "tool" || field === "txHash") {
            if (v !== null && typeof v !== "string")
                return null;
        }
        else if (typeof v !== "string")
            return null;
    }
    if (typeof raw.testnet !== "boolean")
        return null;
    if (typeof raw.named !== "boolean")
        return null;
    if (!Array.isArray(raw.jobKeys) || raw.jobKeys.some((k) => typeof k !== "string"))
        return null;
    const evm = parseEvm(raw.evm);
    if (raw.evm !== undefined && raw.evm !== null && evm === null)
        return null;
    const svm = parseSvm(raw.svm);
    if (raw.svm !== undefined && raw.svm !== null && svm === null)
        return null;
    if (raw.delivered !== undefined && raw.delivered !== null && typeof raw.delivered !== "boolean")
        return null;
    if (raw.sent !== undefined && typeof raw.sent !== "boolean")
        return null;
    if (raw.approvalUrl !== undefined && typeof raw.approvalUrl !== "string")
        return null;
    const network = raw.network;
    const payer = raw.payer;
    const payTo = raw.payTo;
    const asset = raw.asset;
    const host = raw.host;
    const resourceId = raw.resourceId;
    const requestKey = raw.requestKey;
    return {
        id: raw.id,
        state,
        kind,
        at: raw.at,
        updatedAt: raw.updatedAt,
        amountMicros: raw.amountMicros,
        network,
        testnet: raw.testnet,
        payer,
        payTo,
        asset,
        host,
        resourceId,
        requestKey,
        named: raw.named,
        jobKeys: [...raw.jobKeys],
        evm: raw.evm === undefined ? null : evm,
        svm: raw.svm === undefined ? null : svm,
        txHash: (raw.txHash ?? null),
        delivered: raw.delivered === undefined ? null : raw.delivered,
        tool: (raw.tool ?? null),
        ...(raw.sent !== undefined ? { sent: raw.sent } : {}),
        ...(raw.approvalUrl !== undefined ? { approvalUrl: raw.approvalUrl } : {}),
    };
}
export function parseSpendLedgerFile(parsed) {
    if (!isPlainObject(parsed))
        return null;
    if (parsed.version !== LEDGER_VERSION)
        return null;
    if (typeof parsed.rulesSeen !== "boolean")
        return null;
    if (!Array.isArray(parsed.rows))
        return null;
    const rows = [];
    for (const row of parsed.rows) {
        const validated = validateSpendLedgerRow(row);
        if (validated === null)
            return null;
        rows.push(validated);
    }
    return { version: LEDGER_VERSION, rulesSeen: parsed.rulesSeen, rows };
}
export function emptySpendLedgerFile() {
    return { version: LEDGER_VERSION, rulesSeen: false, rows: [] };
}
function countsTowardMainnetTotals(row) {
    if (row.testnet)
        return false;
    const profile = profileForCaip2(row.network);
    if (profile !== null)
        return profile.name !== "base-sepolia";
    return true;
}
function rowCountsInSpendRules(row, nowMs) {
    if (row.state === "released")
        return false;
    return inRollingDay(row.at, nowMs);
}
function inRollingDay(at, nowMs) {
    return typeof at === "number" && Number.isFinite(at) && at >= nowMs - DAY_MS;
}
/** Micro-dollars to USD number for {@link evaluateSpendRules} (finite non-negative only). */
export function microsToUsd(micros) {
    return Number(micros) / Number(MICROS_PER_USD);
}
/** Rows that should feed spend-rule windows. Future-dated rows still count when the clock moves back. */
export function ledgerRowsToSpendRecords(rows, nowMs) {
    const out = [];
    for (const row of rows) {
        if (!rowCountsInSpendRules(row, nowMs))
            continue;
        if (!countsTowardMainnetTotals(row))
            continue;
        const micros = parseMicrosString(row.amountMicros);
        if (micros === null)
            continue;
        out.push({
            payTo: row.payTo,
            host: row.host,
            resourceId: row.resourceId,
            amountUsd: microsToUsd(micros),
            at: row.at,
        });
    }
    return out;
}
export function pruneSpendLedgerRows(rows, nowMs) {
    const cutoff = nowMs - PRUNE_AFTER_MS;
    return rows.filter((row) => {
        if (row.state === "reserved" || row.state === "unknown")
            return true;
        if (row.at >= cutoff || row.updatedAt >= cutoff)
            return true;
        return false;
    });
}
export function isSpendRowPending(row, nowMs) {
    if (row.state === "reserved" || row.state === "unknown")
        return true;
    if (row.state === "settled" && row.delivered === false) {
        return inRollingDay(row.at, nowMs) || inRollingDay(row.updatedAt, nowMs);
    }
    return false;
}
function keysForCollision(row) {
    const keys = [row.requestKey, ...row.jobKeys];
    return [...new Set(keys)];
}
export function findPendingCollision(rows, requestKey, jobKeys, nowMs) {
    const probe = new Set([requestKey, ...jobKeys]);
    for (const row of rows) {
        if (!isSpendRowPending(row, nowMs))
            continue;
        for (const key of keysForCollision(row)) {
            if (probe.has(key))
                return row;
        }
    }
    return null;
}
export function reservePaymentOnLedger(ledger, input) {
    if (parseMicrosString(input.amountMicros) === null) {
        return { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unreadable") };
    }
    const pruned = pruneSpendLedgerRows(ledger.rows, input.nowMs);
    const base = { ...ledger, rows: pruned };
    const collision = findPendingCollision(base.rows, input.requestKey, input.jobKeys, input.nowMs);
    if (collision !== null) {
        return { ok: false, refusal: new SpendLedgerRefusal("previous_payment_pending") };
    }
    if (input.rules !== null) {
        const history = ledgerRowsToSpendRecords(base.rows, input.nowMs);
        const decision = evaluateSpendRules(input.rules, input.intent, history, input.nowMs);
        if (!decision.allow) {
            return {
                ok: false,
                refusal: new SpendLedgerRefusal("spend_rule_refused", {
                    spendRule: decision.refusedBy === null ? "invalid_rules" : decision.refusedBy,
                }),
            };
        }
    }
    else if (input.rulesEnforced) {
        return { ok: false, refusal: new SpendLedgerRefusal("spend_rules_missing") };
    }
    const id = crypto.randomUUID();
    const row = {
        id,
        state: "reserved",
        kind: "payment",
        at: input.nowMs,
        updatedAt: input.nowMs,
        amountMicros: input.amountMicros,
        network: input.network,
        testnet: input.testnet,
        payer: input.payer,
        payTo: input.payTo,
        asset: input.asset,
        host: input.host,
        resourceId: input.resourceId,
        requestKey: input.requestKey,
        named: input.named,
        jobKeys: [...input.jobKeys],
        evm: input.evm,
        svm: input.svm,
        txHash: null,
        delivered: null,
        tool: input.tool,
    };
    return { ok: true, row, ledger: { ...base, rows: [...base.rows, row] } };
}
export function finishPaymentOnLedger(ledger, input) {
    const index = ledger.rows.findIndex((r) => r.id === input.rowId);
    if (index < 0)
        return { ok: false, refusal: new SpendLedgerRefusal("spend_ledger_unreadable") };
    const row = ledger.rows[index];
    let next;
    if (input.outcome === "released") {
        next = { ...row, state: "released", updatedAt: input.nowMs };
    }
    else if (input.outcome === "unknown") {
        next = { ...row, state: "unknown", updatedAt: input.nowMs };
    }
    else if (input.outcome.kind === "hold_unknown") {
        next = {
            ...row,
            state: "unknown",
            updatedAt: input.nowMs,
            ...(input.outcome.sent !== undefined ? { sent: input.outcome.sent } : {}),
        };
    }
    else {
        next = {
            ...row,
            state: "settled",
            delivered: input.outcome.delivered,
            updatedAt: input.nowMs,
        };
    }
    const rows = [...ledger.rows];
    rows[index] = next;
    return { ok: true, ledger: { ...ledger, rows: pruneSpendLedgerRows(rows, input.nowMs) } };
}
/** Sum micro-dollars for rows in the rolling day that count toward production totals. */
export function sumLedgerMicrosInDay(rows, nowMs) {
    let total = 0n;
    for (const row of rows) {
        if (row.state === "released")
            continue;
        if (!inRollingDay(row.at, nowMs))
            continue;
        if (!countsTowardMainnetTotals(row))
            continue;
        const micros = parseMicrosString(row.amountMicros);
        if (micros === null)
            continue;
        total += micros;
    }
    return total;
}
