import { PERMIT2_UNLIMITED, clockOk, finiteLiveAmount, remainingUnits, } from "./permit2-allowance.js";
import { revalidateTerms } from "./terms.js";
function asUnits(v) {
    return typeof v === "bigint" && v >= 0n ? v : null;
}
function firstShortfall(needed, cap, balance, erc20Allowance, permit2Live) {
    if (cap < needed)
        return "permit2_above_terms";
    if (balance < needed)
        return "owner_balance";
    if (erc20Allowance < needed)
        return "erc20_approve_permit2";
    if (permit2Live < needed)
        return "permit2_allowance";
    return null;
}
export async function readPermission(input) {
    const { terms, neededUnits, nowMs, readers, spentUnits } = input;
    if (!clockOk(nowMs) || neededUnits <= 0n || spentUnits === "unknown")
        return { status: "unknown" };
    if (nowMs >= terms.expires_at_ms) {
        return { status: "ok", usableUnits: 0n, shortfall: "terms_expired" };
    }
    const again = revalidateTerms(terms, nowMs);
    if (!again.ok)
        return { status: "unknown" };
    const cap = remainingUnits(again.terms.totalUnits, spentUnits);
    if (cap === null)
        return { status: "unknown" };
    const read = (fn) => Promise.resolve().then(fn).catch(() => ({ ok: false }));
    const [balanceRes, erc20Res, permit2Res] = await Promise.all([
        read(() => readers.readOwnerBalance(terms.owner, terms.token)),
        read(() => readers.readErc20AllowanceToPermit2(terms.owner, terms.token)),
        read(() => readers.readPermit2Allowance(terms.owner, terms.token, terms.spender)),
    ]);
    if (!balanceRes.ok || !erc20Res.ok || !permit2Res.ok)
        return { status: "unknown" };
    const balance = asUnits(balanceRes.amount);
    const erc20 = asUnits(erc20Res.amount);
    const p2amount = asUnits(permit2Res.amount);
    const p2exp = asUnits(permit2Res.expiration);
    if (balance === null || erc20 === null || p2amount === null || p2exp === null) {
        return { status: "unknown" };
    }
    if (p2amount >= PERMIT2_UNLIMITED) {
        return { status: "ok", usableUnits: 0n, shortfall: "permit2_unlimited" };
    }
    const live = finiteLiveAmount(p2amount, p2exp, nowMs) ?? 0n;
    if (live > cap) {
        return { status: "ok", usableUnits: cap, shortfall: "permit2_above_terms" };
    }
    const usable = [balance, erc20, live, cap].reduce((a, b) => (a < b ? a : b));
    const shortfall = firstShortfall(neededUnits, cap, balance, erc20, live);
    return { status: "ok", usableUnits: usable, shortfall };
}
