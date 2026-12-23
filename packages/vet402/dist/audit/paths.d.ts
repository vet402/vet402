export declare const SOURCE_EXT: ReadonlySet<string>;
export declare const SKIP_DIR: ReadonlySet<string>;
export type SourcePathKind = "source" | "skipped_directory" | "unsupported_language" | "other";
export declare function extensionOf(path: string): string;
/** rel uses "/" separators and is relative to the scanned root. */
export declare function classifySourcePath(rel: string): SourcePathKind;
export declare function inSkippedDirectory(rel: string): boolean;
/** Test files describe wrong input on purpose, so a hit there says nothing about the running seller. */
export declare function isTestPath(rel: string): boolean;
