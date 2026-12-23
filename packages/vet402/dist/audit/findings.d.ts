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
/** cut: a rule stopped at maxPerRule. longLines: a line was too long to be read to its end. */
export type FileFindings = {
    findings: AuditFinding[];
    cut: boolean;
    longLines: boolean;
};
export declare function findingsInFile(relFile: string, text: string, maxPerRule?: number): FileFindings;
/** The same work in small steps, for a server that has others to serve. */
export declare function findingsSteps(relFile: string, text: string, maxPerRule?: number): Generator<void, FileFindings, void>;
export declare function compareFindings(a: AuditFinding, b: AuditFinding): number;
/** True when the text has a word x402 code uses. A file without one is unlikely to be the receiving code. */
export declare function mentionsX402(text: string): boolean;
