import { type AuditSeverity } from "./catalog.js";
export type RawFinding = {
    id: string;
    line: number;
    excerpt: string;
};
/**
 * The text comes from strangers, so the work is bounded here and handed out in small steps:
 *   one line        a pattern sees at most MAX_LINE_CHARS of it. That is what bounds the patterns that go over a line twice.
 *   joined lines    at most MAX_JOINED_CHARS. Longer ones are left alone.
 *   whole file      only patterns that go over it once.
 * A rule is a generator. It yields after a few lines, so a server can stop between two steps and serve others.
 */
export declare const MAX_LINE_CHARS = 2000;
type Steps<T = void> = Generator<void, T, void>;
export type FileScan = {
    findings: RawFinding[];
    /** True when a rule had more matches in this file than maxPerRule. The rest of its matches are not counted. */
    cut: boolean;
    /** True when a line is longer than MAX_LINE_CHARS. The line rules saw its start and nothing after it. */
    longLines: boolean;
};
/** The scan in small steps. scanFile runs them all at once. */
export declare function scanFileSteps(relativePath: string, content: string, maxPerRule?: number): Steps<FileScan>;
/** Runs every step without a pause. */
export declare function runSteps<T>(steps: Generator<void, T, void>): T;
export declare function scanFile(relativePath: string, content: string, maxPerRule?: number): FileScan;
export declare function scanFileContent(relativePath: string, content: string): RawFinding[];
export declare function worstSeverity(ids: {
    id: string;
}[]): AuditSeverity | null;
export {};
