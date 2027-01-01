/**
 * Runs `@vet402/protect` as a child process and speaks MCP to it over stdio. No tool calls it yet.
 *
 * The child may be holding money for an order while this server ends, so this module never sends it a signal: closing
 * its stdin is the only way to say that it is not needed any more. It then finishes what is running and leaves by itself.
 * (`StdioClientTransport` of the MCP SDK sends SIGTERM and SIGKILL within seconds, so it is not used.) The child has a
 * process group of its own, so a signal to the group of this server does not reach it either.
 *
 * An answer that does not come, cannot be read, or is cut off by the end of the child is {@link NO_ANSWER}. The readers in
 * `buy-route.ts` turn it into "may_have_paid", "unread" and "unclear".
 */
import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { WALLET_FILE_ENV } from "./payer.js";
import { SPEND_DIR_ENV, SPEND_RULES_ENV, SPEND_TEST_HOME_ENV } from "./spend-ledger-env.js";

export const BUY_ENTRY_ENV = "VET402_BUY_ENTRY";
/** Off unless the owner turns it on. */
export const buyEntryOn = (env: Record<string, string | undefined>): boolean => env[BUY_ENTRY_ENV]?.trim().toLowerCase() === "on";

const PACKAGE_NAME = "@vet402/protect";
const PROGRAM = "vet402-protect";
const SERVER_NAME = "vet402-protect-buyer";
const TOOLS = ["protect_pay", "protect_status", "protect_quote", "protect_order"] as const;
export type ProtectTool = (typeof TOOLS)[number];

/** How long a caller waits for an answer. The child is not told when it is over, and goes on. */
export const PROTECT_CALL_TIMEOUT_MS = 50_000;
export const PROTECT_START_TIMEOUT_MS = 10_000;
/** After the child ended, for what it wrote last. */
const DRAIN_MS = 1_000;
/** A longer line is dropped. Protect shows at most 4,000 characters of content. */
const MAX_LINE_CHARS = 8_000_000;
const MIN_NODE = [22, 13] as const;

/** The key of the wallet is never in it: the config names its file, and the child reads the file. */
export const PROTECT_CHILD_ENV = [
  "HOME", "PATH", SPEND_DIR_ENV, SPEND_RULES_ENV, "VOUCH_MAX_PER_TX_USD", "NODE_EXTRA_CA_CERTS", "NODE_USE_SYSTEM_CA",
] as const;
const ENV_PROXY = "NODE_USE_ENV_PROXY";
/** Node reads them only with `NODE_USE_ENV_PROXY=1`. A value can hold a password, so none goes into an answer or a log. */
export const PROTECT_CHILD_PROXY_ENV = [ENV_PROXY, "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy"] as const;

export function protectChildEnv(env: Record<string, string | undefined>): Record<string, string> {
  const names = [...PROTECT_CHILD_ENV, ...(env[ENV_PROXY] === "1" ? PROTECT_CHILD_PROXY_ENV : [])];
  return Object.fromEntries(names.flatMap((k) => (env[k] === undefined ? [] : [[k, env[k]]])));
}

/** What stands in for an answer of any tool when there is none. */
export const NO_ANSWER = Object.freeze({ authorizationUncertain: true as const });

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

export type ProtectStartProblem =
  | "off" | "node_unusable" | "config_unusable" | "other_wallet" | "wrong_version" | "missing_tools" | "not_started" | "changed" | "test_ledger";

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

type Obj = Record<string, unknown>;
const asObject = (v: unknown): Obj | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : null);

function readJson(path: string): Obj | null {
  try {
    return asObject(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return null;
  }
}

function sameFile(a: string, b: string): boolean {
  try {
    const [x, y] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })];
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

/** Which files these are and when they were last written. Null when one of them cannot be read. */
function stampOf(files: readonly string[]): string | null {
  try {
    return files.map((f) => {
      const s = statSync(f, { bigint: true });
      return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
    }).join("|");
  } catch {
    return null;
  }
}

const filesOf = (o: ProtectChildOptions): string[] => [o.env[WALLET_FILE_ENV]?.trim() ?? "", o.configFile, o.entry, join(dirname(o.entry), "package.json")];
/** The child trims the paths it reads, so a path with a space at an end would name another file there. */
const isFullPath = (v: unknown): v is string => typeof v === "string" && isAbsolute(v) && v === v.trim();

/** Everything that can be known before a process starts. A Protect that starts takes up its open orders at once. */
function problemBeforeStart(o: ProtectChildOptions): ProtectStartProblem | null {
  if (!buyEntryOn(o.env)) return "off";
  const [major, minor] = process.versions.node.split(".").map(Number) as [number, number];
  // In an Electron app the path of "node" is the app itself.
  if (process.versions.electron !== undefined || major < MIN_NODE[0] || (major === MIN_NODE[0] && minor < MIN_NODE[1])) return "node_unusable";
  // The child is not told of it, so it would write to the real ledger of this computer.
  if ((o.env[SPEND_TEST_HOME_ENV]?.trim() ?? "") !== "") return "test_ledger";
  if (!isFullPath(o.entry) || !isFullPath(o.configFile)) return "config_unusable";
  const pkg = readJson(join(dirname(o.entry), "package.json"));
  if (pkg?.name !== PACKAGE_NAME || pkg.version !== o.version) return "wrong_version";
  // The package has other programs too.
  const program = asObject(pkg.bin)?.[PROGRAM];
  if (typeof program !== "string" || resolve(dirname(o.entry), program) !== resolve(o.entry)) return "wrong_version";
  const config = readJson(o.configFile);
  // A relative folder would be another one for another server, and its orders would not be seen.
  if (config === null || !isFullPath(config.payerKeyFile) || !isFullPath(config.orderLedgerDir)) return "config_unusable";
  // With two wallets the spend ledger could not tell that a purchase is the same.
  return sameFile(config.payerKeyFile, o.env[WALLET_FILE_ENV]?.trim() ?? "") ? null : "other_wallet";
}

const failed = (fault: ProtectFault): ProtectCallResult => ({ answer: NO_ANSWER, fault, late: null });

/** More than one JSON-RPC result for the same id, or a call after the child was poisoned. */
const POISON: Obj = { __protectPoison: true };

type Wait = {
  got: Obj[];
  resolve: ((message: Obj | null) => void) | null;
  timer: ReturnType<typeof setImmediate> | null;
  settled: boolean;
};

function settle(wait: Wait, fallback: Obj | null): void {
  if (wait.resolve === null) return;
  if (wait.timer !== null) clearImmediate(wait.timer);
  wait.timer = null;
  wait.settled = true;
  const resolve = wait.resolve;
  wait.resolve = null;
  resolve(wait.got.length > 1 ? POISON : wait.got.length === 1 ? wait.got[0]! : fallback);
}

/** The JSON that a tool put into its one text block. */
function toolAnswer(message: Obj): ProtectCallResult {
  if (message === POISON) return failed("unreadable");
  const result = asObject(message.result);
  if (message.error !== undefined || (result?.isError !== undefined && result.isError !== false)) return failed("rpc_error");
  const content = result?.content;
  const block = Array.isArray(content) && content.length === 1 ? asObject(content[0]) : null;
  if (block?.type !== "text" || typeof block.text !== "string") return failed("unreadable");
  try {
    const answer = asObject(JSON.parse(block.text));
    return answer === null ? failed("unreadable") : { answer, fault: null, late: null };
  } catch {
    return failed("unreadable");
  }
}

/** Gives each whole line to `onLine`, whatever the chunks are. */
function lineReader(onLine: (line: string) => void): (chunk: Buffer) => void {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  let dropping = false;
  return (chunk) => {
    const parts = decoder.write(chunk).split("\n");
    for (const [i, part] of parts.entries()) {
      if (!dropping) rest += part;
      if (rest.length > MAX_LINE_CHARS) {
        rest = "";
        dropping = true;
      }
      if (i === parts.length - 1) break;
      if (!dropping) onLine(rest);
      rest = "";
      dropping = false;
    }
  };
}

function connect(o: ProtectChildOptions): { rpc: (method: string, params: Obj) => Promise<Obj | null>; notify: (method: string) => void; poisoned: () => boolean; child: Omit<ProtectChild, "call" | "unchanged"> } {
  const proc = spawn(process.execPath, [o.entry, "--config", o.configFile], {
    detached: true,
    env: protectChildEnv(o.env),
    // Nobody reads stderr. A pipe would break when this server ends first.
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const waiting = new Map<number, Wait>();
  let nextId = 1;
  let over = false;
  let closing = false;
  let childPoisoned = false;
  const poisonChild = (): void => {
    childPoisoned = true;
  };
  const end = (): void => {
    over = true;
    for (const wait of waiting.values()) settle(wait, null);
    waiting.clear();
    // A child that closed only its stdout can still be there. This lets it finish and leave.
    proc.stdin.end();
  };
  proc.on("error", end);
  proc.on("exit", () => { setTimeout(end, DRAIN_MS); });
  proc.stdout.on("close", end);
  proc.stdout.on("error", () => {});
  proc.stdin.on("error", () => {});
  // Other lines, notifications and answers to nothing are passed over: a call without its answer ends in a timeout.
  proc.stdout.on("data", lineReader((line) => {
    let message: Obj | null;
    try {
      message = asObject(JSON.parse(line));
    } catch {
      return;
    }
    if (message === null || message.jsonrpc !== "2.0" || typeof message.id !== "number" || message.method !== undefined) return;
    const wait = waiting.get(message.id);
    if (wait === undefined) return;
    if (wait.settled) {
      poisonChild();
      return;
    }
    wait.got.push(message);
    if (wait.got.length > 1) {
      poisonChild();
      settle(wait, POISON);
      return;
    }
    if (wait.timer !== null) return;
    wait.timer = setImmediate(() => settle(wait, null));
  }));
  // The child does not keep this server alive. The timer of a running call does.
  proc.unref();
  for (const s of [proc.stdin, proc.stdout]) (s as unknown as { unref?: () => void }).unref?.();

  const write = (message: Obj): boolean => {
    try {
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      return true;
    } catch {
      return false;
    }
  };
  return {
    rpc: (method, params) =>
      new Promise((resolve) => {
        if (childPoisoned) return resolve(POISON);
        if (over || closing) return resolve(null);
        const id = nextId++;
        const wait: Wait = { got: [], resolve, timer: null, settled: false };
        waiting.set(id, wait);
        if (!write({ id, method, params })) settle(wait, POISON);
      }),
    notify: (method) => { write({ method }); },
    poisoned: () => childPoisoned,
    child: {
      pid: proc.pid ?? 0,
      alive: () => !over && !closing,
      close: () => {
        closing = true;
        proc.stdin.end();
      },
    },
  };
}

/** `null` when the time is over first. */
function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    void work.then((v) => {
      clearTimeout(timer);
      resolve(v);
    });
  });
}

export async function startProtectChild(o: ProtectChildOptions): Promise<{ ok: true; child: ProtectChild } | { ok: false; reason: ProtectStartProblem }> {
  // Before anything is read from them, so that a change during the start is seen.
  const stamp = stampOf(filesOf(o));
  const problem = problemBeforeStart(o) ?? (stamp === null ? "not_started" : null);
  if (problem !== null) return { ok: false, reason: problem };
  const unchanged = (): boolean => stampOf(filesOf(o)) === stamp;
  let link: ReturnType<typeof connect>;
  try {
    link = connect(o);
  } catch {
    return { ok: false, reason: "not_started" };
  }
  const refuse = (reason: ProtectStartProblem): { ok: false; reason: ProtectStartProblem } => {
    link.child.close();
    return { ok: false, reason };
  };
  const startMs = o.startTimeoutMs ?? PROTECT_START_TIMEOUT_MS;
  const hello = await within(startMs, link.rpc("initialize", {
    protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "vet402-mcp", version: "buy" },
  }));
  const info = asObject(asObject(hello?.result)?.serverInfo);
  if (info === null) return refuse("not_started");
  if (info.name !== SERVER_NAME || info.version !== o.version) return refuse("wrong_version");
  // It has read its wallet and its config by now.
  if (!unchanged()) return refuse("changed");
  link.notify("notifications/initialized");
  const list = asObject((await within(startMs, link.rpc("tools/list", {})))?.result)?.tools;
  const names = Array.isArray(list) ? list.map((t) => asObject(t)?.name) : [];
  if (!TOOLS.every((t) => names.includes(t))) return refuse("missing_tools");
  // A version without this input would tell earlier payments by the clock.
  const payTool = (list as unknown[]).map((t) => asObject(t)).find((t) => t?.name === "protect_pay");
  if (!asObject(asObject(payTool?.inputSchema)?.properties)?.call_finished_ids) return refuse("missing_tools");

  const answerOf = (m: Obj | null): ProtectCallResult => {
    if (link.poisoned()) return failed("unreadable");
    return m === null ? failed("exited") : toolAnswer(m);
  };
  const call: ProtectChild["call"] = async (tool, args, timeoutMs = PROTECT_CALL_TIMEOUT_MS) => {
    if (!unchanged()) return failed("changed");
    if (link.poisoned()) return failed("unreadable");
    const answered = link.rpc("tools/call", { name: tool, arguments: args }).then(answerOf).catch(() => failed("unreadable"));
    return (await within(timeoutMs, answered)) ?? { ...failed("timeout"), late: answered };
  };
  return { ok: true, child: { ...link.child, unchanged, call } };
}
