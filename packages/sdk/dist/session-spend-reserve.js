import { usdToMicrosFloor } from "./find-buy-ceiling.js";
export function createSessionSpendReserve(capUsd) {
    const capMicros = usdToMicrosFloor(capUsd);
    if (capMicros === null) {
        return {
            tryReserve() {
                return false;
            },
            release() { },
        };
    }
    let held = 0n;
    return {
        tryReserve(amountMicros) {
            if (amountMicros <= 0n)
                return false;
            if (held + amountMicros > capMicros)
                return false;
            held += amountMicros;
            return true;
        },
        release(amountMicros) {
            if (amountMicros <= 0n)
                return;
            held = held > amountMicros ? held - amountMicros : 0n;
        },
    };
}
