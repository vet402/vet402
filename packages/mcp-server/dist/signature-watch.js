const PAYMENT_TYPES = new Set(["TransferWithAuthorization", "ReceiveWithAuthorization"]);
export function watchSignatures() {
    let asked = false;
    let count = 0;
    let micros = 0;
    return {
        evm: (signer) => ({
            get address() {
                return signer.address;
            },
            signTypedData: async (typed) => {
                const payment = PAYMENT_TYPES.has(typed.primaryType);
                if (payment)
                    asked = true;
                const signature = await signer.signTypedData(typed);
                if (payment) {
                    count += 1;
                    const value = Number(typed.message.value);
                    micros = micros === null || !Number.isSafeInteger(value) ? null : micros + value;
                }
                return signature;
            },
        }),
        svm: (signer) => ({
            get address() {
                return signer.address;
            },
            signTransaction: async (tx) => {
                asked = true;
                const out = await signer.signTransaction(tx);
                count += 1;
                micros = null;
                return out;
            },
        }),
        asked: () => asked,
        signed: () => count > 0,
        signedUsd: () => (micros === null ? null : micros / 1_000_000),
    };
}
