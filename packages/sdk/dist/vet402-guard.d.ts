export declare class Vet402GuardBlockedError extends Error {
    readonly verdict: string;
    readonly host: string;
    readonly reasonCode: string;
    constructor(details: {
        verdict: string;
        host: string;
        reasonCode: string;
    });
}
export declare function isVet402GuardEnabled(): boolean;
export declare function installVet402Guard(): void;
export declare function maybeInstallVet402GuardFromEnv(): void;
/** @internal Resets module state for unit tests only. */
export declare function __vet402GuardTestReset(): void;
