/**
 * Watches the wallet from outside the SDK. If anything throws around a payment, this says whether a signature had
 * already been made, so a tool never reports a plain error for money that may be gone, and never gives the amount
 * back to the session cap.
 */
import type { PayIfTrustedSvmSigner } from "./pay-if-trusted.js";
import type { SafePaySigner } from "./safe-pay-tool.js";

type Signs = SafePaySigner;
type SignsSvm = PayIfTrustedSvmSigner;

const PAYMENT_TYPES = new Set(["TransferWithAuthorization", "ReceiveWithAuthorization"]);

export type SignatureWatch = {
  /** The wallet itself is read only when a payment asks for it, so a refusal still never touches it. */
  evm(signer: Signs): SafePaySigner;
  svm(signer: SignsSvm): SignsSvm;
  /** The wallet was asked to sign a payment. */
  asked(): boolean;
  /** The wallet signed a payment. */
  signed(): boolean;
  /** USD signed so far. Null when an amount could not be read. */
  signedUsd(): number | null;
};

export function watchSignatures(): SignatureWatch {
  let asked = false;
  let count = 0;
  let micros: number | null = 0;
  return {
    evm: (signer) => ({
      get address() {
        return signer.address;
      },
      signTypedData: async (typed) => {
        const payment = PAYMENT_TYPES.has(typed.primaryType);
        if (payment) asked = true;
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
