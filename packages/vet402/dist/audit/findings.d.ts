import { type AuditSeverity } from "./catalog.js";
export type AuditFinding = {
    id: string;
    severity: AuditSeverity;
    file: string;
    line: number;
    excerpt: string;
    /** What a buyer or the seller sees when the rule is right about this line. */
    whatHappens: string;
    fix: string;
    learnMoreUrl: string;
    purchaseEvidence?: string;
};
export declare function findingsForText(relFile: string, text: string): AuditFinding[];
export declare function compareFindings(a: AuditFinding, b: AuditFinding): number;
/** True when the text has a word x402 code uses. A file without one is unlikely to be the receiving code. */
export declare function mentionsX402(text: string): boolean;
