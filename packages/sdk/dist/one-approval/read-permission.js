function permit2Remaining(amount, expiration, nowMs) {
    const expMs = Number(expiration) * 1000;
    if (nowMs >= expMs)
        return 0n;
    return amount;
}
function firstShortfall(needed, balance, erc20Allowance, permit2Amount, permit2Expiration, nowMs) {
    if (balance < needed)
        return "owner_balance";
    if (erc20Allowance < needed)
        return "erc20_approve_permit2";
    const remaining = permit2Remaining(permit2Amount, permit2Expiration, nowMs);
    if (remaining < needed)
        return "permit2_allowance";
    return null;
}
export async function readPermission(input) {
    const { terms, neededUnits, nowMs, readers } = input;
    if (!Number.isSafeInteger(nowMs) || neededUnits <= 0n)
        return { status: "unknown" };
    // A reader that throws is a read that failed.
    const read = (fn) => Promise.resolve().then(fn).catch(() => ({ ok: false }));
    const [balanceRes, erc20Res, permit2Res] = await Promise.all([
        read(() => readers.readOwnerBalance(terms.owner, terms.token)),
        read(() => readers.readErc20AllowanceToPermit2(terms.owner, terms.token)),
        read(() => readers.readPermit2Allowance(terms.owner, terms.token, terms.spender)),
    ]);
    if (!balanceRes.ok || !erc20Res.ok || !permit2Res.ok)
        return { status: "unknown" };
    const permit2Rem = permit2Remaining(permit2Res.amount, permit2Res.expiration, nowMs);
    const usable = [balanceRes.amount, erc20Res.amount, permit2Rem].reduce((a, b) => (a < b ? a : b));
    const shortfall = firstShortfall(neededUnits, balanceRes.amount, erc20Res.amount, permit2Res.amount, permit2Res.expiration, nowMs);
    return { status: "ok", usableUnits: usable, shortfall };
}
