import type { LintResult } from "../lint.js";
import { type AuditSeverity } from "./catalog.js";
import { type CollectSkip } from "./collect.js";
export type AuditFinding = {
    id: string;
    severity: AuditSeverity;
    file: string;
    line: number;
    excerpt: string;
    fix: string;
    learnMoreUrl: string;
    purchaseEvidence?: string;
};
export type AuditResult = {
    path: string;
    filesScanned: number;
    skipped: CollectSkip[];
    findings: AuditFinding[];
    live: LintResult | null;
    liveUrl: string | null;
};
export type AuditOptions = {
    path: string;
    liveUrl?: string;
    lint?: (opts: {
        url: string;
    }) => Promise<LintResult>;
};
export declare function auditExitCode(findings: readonly AuditFinding[]): number;
export declare function renderAuditTable(result: AuditResult): string;
export declare function audit(opts: AuditOptions): Promise<AuditResult>;
