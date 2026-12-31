export declare const PROTECT_USED_NAME = "protect-used";
export declare function protectUsedMarkPath(env: Record<string, string | undefined>): string;
/** Whether the mark is there. `unknown` when the directory could not be read. */
export declare function protectUsedMarkStatus(env: Record<string, string | undefined>): Promise<boolean | "unknown">;
/** Creates the mark with mode 600. Returns false when it cannot be written (Protect must not pay). */
export declare function ensureProtectUsedMark(env: Record<string, string | undefined>): Promise<boolean>;
