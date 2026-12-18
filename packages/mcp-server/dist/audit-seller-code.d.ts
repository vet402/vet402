import { type AuditResult, type LintResult } from "vet402";
export type AuditSellerCodeInput = {
    path: string;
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
