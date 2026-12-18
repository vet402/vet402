/** Default cap per source file (bytes). */
export declare const DEFAULT_MAX_FILE_BYTES: number;
/** Default cap on how many source files are scanned per audit run. */
export declare const DEFAULT_MAX_FILES = 10000;
export type CollectSkipReason = "symlink" | "outside_root" | "file_too_large" | "file_count_limit";
export type CollectSkip = {
    /** Path relative to the audit root. */
    rel: string;
    reason: CollectSkipReason;
};
export type CollectOptions = {
    maxFileBytes?: number;
    maxFiles?: number;
};
export type CollectResult = {
    files: string[];
    skipped: CollectSkip[];
};
export declare function collectSourceFiles(root: string, opts?: CollectOptions): CollectResult;
