import { type AuditSeverity } from "./catalog.js";
export type RawFinding = {
    id: string;
    line: number;
    excerpt: string;
};
export declare function scanFileContent(relativePath: string, content: string): RawFinding[];
export declare function worstSeverity(ids: {
    id: string;
}[]): AuditSeverity | null;
