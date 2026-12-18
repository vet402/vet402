export type AuditSeverity = "high" | "medium" | "low";
export type AuditRuleMeta = {
    id: string;
    severity: AuditSeverity;
    /** One line: what to change. */
    fix: string;
    learnMoreUrl: string;
    /** Key on /sellers/fix-first when vet402 purchase failures align with this static rule. */
    fixFirstKey?: string;
    /** Retired id kept for SARIF history; findings use supersededBy rules instead. */
    supersededBy?: readonly string[];
};
export declare const AUDIT_RULES: readonly AuditRuleMeta[];
export declare function ruleMeta(id: string): AuditRuleMeta | undefined;
export declare const SELLER_CI_LINT_DOC = "https://vet402.com/docs/seller-ci";
