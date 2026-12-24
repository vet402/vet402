export function createSessionSpendReserve(capUsd) {
    let held = 0;
    const cap = Number.isFinite(capUsd) && capUsd > 0 ? capUsd : 10;
    return {
        tryReserve(amountUsd) {
            if (!Number.isFinite(amountUsd) || amountUsd <= 0)
                return false;
            if (held + amountUsd > cap + 1e-9)
                return false;
            held += amountUsd;
            return true;
        },
        release(amountUsd) {
            if (!Number.isFinite(amountUsd) || amountUsd <= 0)
                return;
            held = Math.max(0, held - amountUsd);
        },
    };
}
