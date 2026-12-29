import { type AuditResult, type LintResult } from "vet402";
/** The folder the AI app started this server in, when the entry of `vet402 setup` moved the process to an empty one. */
export declare const START_DIR_ENV = "VET402_START_DIR";
export type AuditSellerCodeInput = {
    path: string;
    /** Where a relative path starts. Default: the folder of this process. */
    startDir?: string;
    liveUrl?: string;
    lint?: (opts: {
        url: string;
    }) => Promise<LintResult>;
};
export declare function runAuditSellerCode(input: AuditSellerCodeInput): Promise<{
    exitCode: number;
    result: AuditResult;
    text: string;
}>;
