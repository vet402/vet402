export declare const SERVER_NAME = "vet402-wallet";
/** The server is started at fixed versions. A newer server arrives when the user runs a newer setup. */
export declare const MCP_SERVER_VERSION = "0.6.0";
export declare const npxFolder: (rulesFile: string) => string;
export type ServerEntry = {
    command: string;
    args: string[];
    env: Record<string, string>;
};
export type AppId = "claude-code" | "codex" | "cursor" | "claude-desktop" | "vscode";
export type AppContext = {
    home: string;
    platform: NodeJS.Platform;
    env: Record<string, string | undefined>;
    /** What setup registers now. */
    entry: ServerEntry;
    /** Entries that setup wrote earlier on this computer. */
    written: ServerEntry[];
    backupDir: string;
    /** What setup did to the settings file of an app, so that --remove can bring back the old bytes. */
    files: Partial<Record<AppId, FileRecord>>;
    /** Saves that. Called before the settings file changes. */
    remember: (app: AppId, record: FileRecord | undefined) => void;
};
/** before: the copy of the file from before setup. null: there was no file, so setup made it. */
export type FileRecord = {
    path: string;
    wrote: string;
    before: {
        copy: string;
        sha256: string;
    } | null;
    madeFolder: boolean;
};
export type AppResult = {
    state: "added" | "updated" | "already" | "removed" | "absent" | "edited";
} | {
    state: "other_name";
    name: string;
} | {
    state: "by_hand";
    why: string;
} | {
    state: "failed";
    why: string;
};
export declare const APP_NAMES: Record<AppId, string>;
export declare const APP_IDS: AppId[];
export declare function kindOf(path: string): "none" | "link" | "file" | "folder" | "other";
/** The first program of that name in the absolute folders of a PATH. */
export declare function findProgram(name: string, path: string, skip?: RegExp): string | null;
/** The command an app runs: npx by its absolute path in its own folder, a fixed version, and the places of the files. No key and no words. */
export declare function serverEntry(paths: {
    keyFile: string;
    rulesFile: string;
    spendDir: string;
}, env: Record<string, string | undefined>, execPath?: string, extraEnv?: Record<string, string>): ServerEntry | null;
/** The same text with one more server. null when the text is not plain JSON or the name is taken. */
export declare function withServer(text: string, value: Record<string, unknown>): string | null;
/** The same text without the server. null when it is not there or the text is not plain JSON. */
export declare function withoutServer(text: string): string | null;
/**
 * A complete temporary file, then one step into place: a crash leaves the old file or the new one.
 * onlyIf is asked right before that step. When it says no, nothing is replaced and the answer is false.
 */
export declare function writeWhole(path: string, data: string | Buffer, how: {
    replace: boolean;
    mode: number;
    owner?: {
        uid: number;
        gid: number;
    };
    onlyIf?: () => boolean;
}): boolean;
/** Removes the temporary files that a killed setup left for this name. The caller holds the lock. */
export declare function sweep(dir: string, name: string): void;
/** Installed: the command is on the PATH, or the settings folder that the app makes when it first runs is there. */
export declare function detectApps(ctx: AppContext): AppId[];
/** Keeps approval links off across setup runs unless the owner turns them back on by hand. */
export declare function approvalLinkEnvForSetup(ctx: AppContext, noApprovalLink: boolean): Record<string, string>;
/** Only the text of the settings is read here, so this is allowed before the user agrees. No app is started. */
export declare function peek(ctx: AppContext, app: AppId): "there" | "other_name" | "not_there" | "by_hand";
/** The apps that already start a server with a payer key in its settings, and the name of that setting. The value is not read out. */
export declare function keysInSettings(ctx: AppContext): {
    app: AppId;
    path: string;
    key: string;
}[];
/** What a child gets from the environment. Keys, tokens and everything unknown stay here. */
export declare function childEnv(env: Record<string, string | undefined>, home: string, more?: string[]): Record<string, string>;
export declare function changeApp(ctx: AppContext, app: AppId, remove: boolean): Promise<AppResult>;
export declare const shellWord: (s: string) => string;
/** Where the entry goes, what to paste there, and a hint about a file that has servers already. */
export declare function byHand(ctx: AppContext, app: AppId | null, remove?: boolean): {
    where: string;
    text: string;
    hint?: string;
};
