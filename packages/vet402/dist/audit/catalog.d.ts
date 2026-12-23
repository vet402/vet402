export type AuditSeverity = "high" | "medium" | "low";
export type AuditRuleMeta = {
    id: string;
    severity: AuditSeverity;
    /** One line: what goes wrong for the buyer or the seller when the rule is right. */
    whatHappens: string;
    /** One line: what to change. */
    fix: string;
    learnMoreUrl: string;
    /** Key on /sellers/fix-first when vet402 purchase failures align with this static rule. */
    fixFirstKey?: string;
    /** Retired id kept for SARIF history; findings use supersededBy rules instead. */
    supersededBy?: readonly string[];
};
export declare const AUDIT_RULES: readonly AuditRuleMeta[];
/** Expand a configured rule id (ignore list, fail-on, SARIF filters) to ids used by the scanner. */
export declare function expandAuditRuleFilter(ruleId: string): readonly string[];
/** True when a finding satisfies a configured rule id, including the retired pricing alias. */
export declare function auditFindingMatchesRule(findingId: string, filterRuleId: string): boolean;
export declare function legacyPricingRuleId(): string;
export declare function ruleMeta(id: string): AuditRuleMeta | undefined;
export declare const SELLER_CI_LINT_DOC = "https://vet402.com/docs/seller-ci";
