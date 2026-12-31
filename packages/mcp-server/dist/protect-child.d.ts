export declare const BUY_ENTRY_ENV = "VET402_BUY_ENTRY";
/** Off unless the owner turns it on. */
export declare const buyEntryOn: (env: Record<string, string | undefined>) => boolean;
declare const TOOLS: readonly ["protect_pay", "protect_status", "protect_quote", "protect_order"];
export type ProtectTool = (typeof TOOLS)[number];
/** How long a caller waits for an answer. The child is not told when it is over, and goes on. */
export declare const PROTECT_CALL_TIMEOUT_MS = 50000;
export declare const PROTECT_START_TIMEOUT_MS = 10000;
/** The key of the wallet is never in it: the config names its file, and the child reads the file. */
export declare const PROTECT_CHILD_ENV: readonly ["HOME", "PATH", "VET402_SPEND_DIR", "VET402_SPEND_RULES", "VOUCH_MAX_PER_TX_USD", "NODE_EXTRA_CA_CERTS", "NODE_USE_SYSTEM_CA"];
/** Node reads them only with `NODE_USE_ENV_PROXY=1`. A value can hold a password, so none goes into an answer or a log. */
export declare const PROTECT_CHILD_PROXY_ENV: readonly ["NODE_USE_ENV_PROXY", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy"];
export declare function protectChildEnv(env: Record<string, string | undefined>): Record<string, string>;
/** What stands in for an answer of any tool when there is none. */
export declare const NO_ANSWER: Readonly<{
    authorizationUncertain: true;
}>;
export type ProtectFault = "timeout" | "exited" | "rpc_error" | "unreadable" | "changed";
export type ProtectCallResult = {
    /** The JSON of the tool, not checked here, or {@link NO_ANSWER}. */
    answer: unknown;
    /** Why there is no answer. */
    fault: ProtectFault | null;
    /** After a timeout only: the answer when it still comes, or {@link NO_ANSWER} when the child ends without one. */
    late: Promise<ProtectCallResult> | null;
};
export type ProtectChild = {
    pid: number;
    alive(): boolean;
    /**
     * The wallet, the config and the program are the files the child was started with. The child reads its wallet once,
     * and this server reads it for every payment: with two wallets the spend ledger cannot see that a purchase is the
     * same. Look before every payment on any way. When it is false, close this child and decide again with a new one.
     */
    unchanged(): boolean;
    /** Never throws. Nothing is sent when {@link unchanged} is false. */
    call(tool: ProtectTool, args: Record<string, unknown>, timeoutMs?: number): Promise<ProtectCallResult>;
    /** Closes stdin. Calls that are running still get their answer, and new ones do not start. */
    close(): void;
};
export type ProtectStartProblem = "off" | "node_unusable" | "config_unusable" | "other_wallet" | "wrong_version" | "missing_tools" | "not_started" | "changed" | "test_ledger";
export type ProtectChildOptions = {
    env: Record<string, string | undefined>;
    /** Full path of the program inside the installed package. Its package.json is next to it. */
    entry: string;
    /** The one version this server was tested with. */
    version: string;
    /** Full path of the Protect config of the owner. */
    configFile: string;
    startTimeoutMs?: number;
};
export declare function startProtectChild(o: ProtectChildOptions): Promise<{
    ok: true;
    child: ProtectChild;
} | {
    ok: false;
    reason: ProtectStartProblem;
}>;
export {};
