import type { LintResult } from "../lint.js";
import { type SdkAdvisoryRead } from "./advisories.js";
import { type CollectSkip } from "./collect.js";
import { type AuditFinding } from "./findings.js";
export type { AuditFinding };
export declare const MAX_LOCKFILE_BYTES: number;
export type AuditSdkReport = {
    /** Lockfiles read, relative to the audit root. */
    lockfiles: string[];
    /** Lockfiles found and not read (format not supported, too large, or a shape that did not parse). */
    lockfilesNotRead: string[];
    packages: SdkAdvisoryRead[];
    /** x402 packages from a workspace, git or file source. They have no published version to compare. */
    notPublished: string[];
    /** Lockfiles with more x402 versions than are kept from one file. Their other versions were not compared. */
    lockfilesCut: string[];
};
export type AuditResult = {
    path: string;
    filesScanned: number;
    skipped: CollectSkip[];
    findings: AuditFinding[];
    /** Files with a line over 2,000 characters. The rules read the start of such a line. */
    filesWithLongLines: string[];
    live: LintResult | null;
    liveUrl: string | null;
    /** Present when advisories was asked for. */
    sdk?: AuditSdkReport;
};
export type AuditOptions = {
    path: string;
    liveUrl?: string;
    lint?: (opts: {
        url: string;
    }) => Promise<LintResult>;
    /** Read lockfiles and compare x402 package versions with published advisories. Sends package names and versions to api.osv.dev. */
    advisories?: boolean;
};
export declare function auditExitCode(findings: readonly AuditFinding[], sdk?: AuditSdkReport): number;
export declare function renderAuditTable(result: AuditResult): string;
export declare function audit(opts: AuditOptions): Promise<AuditResult>;
