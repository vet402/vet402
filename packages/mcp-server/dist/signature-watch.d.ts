/**
 * Watches the wallet from outside the SDK. If anything throws around a payment, this says whether a signature had
 * already been made, so a tool never reports a plain error for money that may be gone, and never gives the amount
 * back to the session cap.
 */
import type { PayIfTrustedSvmSigner } from "./pay-if-trusted.js";
import type { SafePaySigner } from "./safe-pay-tool.js";
type Signs = SafePaySigner;
type SignsSvm = PayIfTrustedSvmSigner;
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
export declare function watchSignatures(): SignatureWatch;
export {};
