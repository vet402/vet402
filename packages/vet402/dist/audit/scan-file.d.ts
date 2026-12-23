import { type AuditSeverity } from "./catalog.js";
export type RawFinding = {
    id: string;
    line: number;
    excerpt: string;
};
export type FileScan = {
    findings: RawFinding[];
    /** True when a rule had more matches in this file than maxPerRule. The rest of its matches are not counted. */
    cut: boolean;
};
export declare function scanFile(relativePath: string, content: string, maxPerRule?: number): FileScan;
export declare function scanFileContent(relativePath: string, content: string): RawFinding[];
export declare function worstSeverity(ids: {
    id: string;
}[]): AuditSeverity | null;
