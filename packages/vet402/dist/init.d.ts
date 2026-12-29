export declare const INIT_USAGE = "usage: npx vet402 init [--yes | --dry-run] [--file <path>] [--remove]\n       npx vet402 init --mcp";
export type InitDeps = {
    cwd?: string;
    homes?: string[];
    /** true when a person can answer: input and output are both a terminal. */
    interactive?: boolean;
    ask?: (question: string) => Promise<string>;
};
/** Exit code: 0 written, nothing to change or --dry-run. 2 not written because nobody agreed. 3 refused, usage or file error. */
export declare function runInit(argv: string[], out: NodeJS.WritableStream, err: NodeJS.WritableStream, deps?: InitDeps): Promise<number>;
