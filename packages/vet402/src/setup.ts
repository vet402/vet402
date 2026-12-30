// cd ~ && npx -y vet402@latest setup: a wallet on this computer, spending limits, and the MCP server registered in the AI apps.
// cd ~ && npx -y vet402@latest wallet: what the wallet holds and what it may still spend.
// The key and the recovery words are made and read in other files. Nothing in this file opens them.
// Each step can be cut off and run again: a finished step is recognised and left alone.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, linkSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { printable } from "./init-note.js";
import {
  APP_IDS,
  APP_NAMES,
  SERVER_NAME,
  byHand,
  changeApp,
  childEnv,
  approvalLinkEnvForSetup,
  detectApps,
  keysInSettings,
  kindOf,
  npxFolder,
  peek,
  serverEntry,
  shellWord,
  sweep,
  writeWhole,
  type AppContext,
  type AppId,
  type AppResult,
  type FileRecord,
  type ServerEntry,
} from "./setup-apps.js";

// Both commands start in the home folder, also in every sentence that a user copies.
const SETUP = "cd ~ && npx -y vet402@latest setup";
const WALLET = "cd ~ && npx -y vet402@latest wallet";
export const SETUP_USAGE =
  `usage: ${SETUP} [--yes | --dry-run] [--app <name>] [--per-payment <usd>] [--per-day <usd>] [--allow-host <host>] [--no-approval-link]\n` +
  `       ${SETUP} --remove [--yes | --dry-run] [--app <name>]\n       apps: ${APP_IDS.join(", ")}`;
export const WALLET_USAGE = `usage: ${WALLET} [--json]\n       ${WALLET} backup\n       ${WALLET} restore`;

const FIRST_LIMITS = { perPayment: "0.50", perDay: "2.00" };
const TOP_LIMITS = { perPayment: 1, perDay: 10 };
const LOCK_OLD_MS = 15 * 60_000;
const CHECK_TIMEOUT_MS = 180_000;

// ---------------------------------------------------------------- the parts made elsewhere

/** From @vet402/sdk/wallet: the places of the files and what the wallet holds. */
type WalletReader = Pick<typeof import("@vet402/sdk/wallet"), "walletPaths" | "readWalletKeyFile" | "readWalletStatus" | "formatWalletStatus">;
/** From wallet-cli.ts: the wallet itself. */
type WalletMaker = Pick<typeof import("./wallet-cli.js"), "createWallet" | "walletBackup" | "walletRestore">;

// Both are loaded when a command needs them. The other commands start without viem and work with an older @vet402/sdk.
const loadReader = (): Promise<WalletReader> => import("@vet402/sdk/wallet");
const loadMaker = (): Promise<WalletMaker> => import("./wallet-cli.js");

export type SetupDeps = {
  home?: string;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  nodeVersion?: string;
  /** true when a person can answer: input and output are both a terminal. */
  interactive?: boolean;
  ask?: (question: string) => Promise<string>;
  maker?: WalletMaker;
  entry?: ServerEntry;
  checkTimeoutMs?: number;
  /** Tests stop the process at a step. */
  step?: (name: string) => void | Promise<void>;
};

// ---------------------------------------------------------------- flags

type Flags = {
  yes: boolean;
  dryRun: boolean;
  remove: boolean;
  help: boolean;
  apps: AppId[];
  perPayment?: string;
  perDay?: string;
  allowHosts: string[];
  noApprovalLink: boolean;
};

/** What was typed, when it looks like the name of an app. Anything else, such as a key put there by mistake, is not repeated. */
const typedName = (v: string) => (/^[a-z][a-z0-9 ._-]{0,23}$/i.test(v) ? `: ${v}` : "");

/** null: not a use of this command. A text: what is wrong with it. */
function parseFlags(argv: string[]): Flags | string | null {
  const f: Flags = { yes: false, dryRun: false, remove: false, help: false, apps: [], allowHosts: [], noApprovalLink: false };
  for (let i = 0; i < argv.length; i++) {
    const [name, inline] = argv[i].startsWith("--") && argv[i].includes("=") ? [argv[i].slice(0, argv[i].indexOf("=")), argv[i].slice(argv[i].indexOf("=") + 1)] : [argv[i]];
    if (name === "--app" || name === "--per-payment" || name === "--per-day" || name === "--allow-host") {
      const v = inline ?? argv[++i];
      if (v === undefined) return null;
      if (name === "--app") {
        const app = APP_IDS.find((id) => id === v);
        if (!app) return `Unknown app${typedName(v)}. Choose one of: ${APP_IDS.join(", ")}`;
        if (!f.apps.includes(app)) f.apps.push(app);
      } else if (name === "--per-payment" && f.perPayment === undefined) f.perPayment = v;
      else if (name === "--per-day" && f.perDay === undefined) f.perDay = v;
      else if (name === "--allow-host") f.allowHosts.push(v);
      else return null;
    } else if (inline !== undefined) return null;
    else if (name === "--yes") f.yes = true;
    else if (name === "--dry-run") f.dryRun = true;
    else if (name === "--remove") f.remove = true;
    else if (name === "--no-approval-link") f.noApprovalLink = true;
    else if (name === "--help" || name === "-h") f.help = true;
    else return null;
  }
  if (f.yes && f.dryRun) return null;
  if (f.remove && (f.perPayment !== undefined || f.perDay !== undefined || f.allowHosts.length > 0 || f.noApprovalLink)) return null;
  return f;
}

type AllowHostEntryValid = (entry: string) => boolean;

async function loadAllowHostEntryValid(): Promise<AllowHostEntryValid | null> {
  const sdk = await import("@vet402/sdk");
  return typeof sdk.isAllowHostEntryValid === "function" ? sdk.isAllowHostEntryValid : null;
}

async function assertAllowHostsValid(hosts: string[], isValid: AllowHostEntryValid | null): Promise<void> {
  if (hosts.length === 0) return;
  if (isValid === null) {
    throw new Error(
      "This vet402 build cannot check --allow-host entries because @vet402/sdk here is too old. Upgrade vet402 on this computer and run setup again.",
    );
  }
  for (const host of hosts) {
    if (!isValid(host)) {
      throw new Error(
        `--allow-host${typedName(host)} is not a valid hostname or wildcard. That value is not written to your limits. Use a hostname such as api.example.com or a wildcard such as *.example.com.`,
      );
    }
  }
}

/** Dollars and cents as they are typed. Signs, exponents and more decimals are refused, so the screen shows what is written. */
function readUsd(raw: string, flag: string, top: number): string {
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(raw) || Number(raw) <= 0 || Number(raw) > top) {
    throw new Error(`${flag} takes an amount in dollars, more than 0 and up to ${top}, such as ${top === 1 ? "0.50" : "2.00"}.`);
  }
  return Number(raw).toFixed(2);
}

// ---------------------------------------------------------------- the folder, the lock, the limits

/** ~/.vet402 is a real folder of this user, or it is not there yet. */
function assertRoot(root: string): void {
  const kind = kindOf(root);
  if (kind === "none") return;
  if (kind !== "folder") throw new Error("~/.vet402 is a link or a file. Setup needs a folder there.");
  if (process.getuid && statSync(root).uid !== process.getuid()) throw new Error("~/.vet402 belongs to another user.");
}

/** The folder the server entry runs npx in: this user's, closed to others, and empty. */
function prepareNpxFolder(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (kindOf(dir) !== "folder") throw new Error("~/.vet402/npx is a link or a file. Setup needs a folder there.");
  if (process.getuid && statSync(dir).uid !== process.getuid()) throw new Error("~/.vet402/npx belongs to another user.");
  chmodSync(dir, 0o700);
  const extra = [".npmrc", "node_modules", "package.json"].find((name) => kindOf(join(dir, name)) !== "none");
  if (extra) throw new Error(`~/.vet402/npx/${extra} was not made by setup. Move it away, then run setup again.`);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readLock(path: string): { raw: string; stale: boolean } | null {
  try {
    const raw = readFileSync(path, "utf8");
    const old = Date.now() - statSync(path).mtimeMs > LOCK_OLD_MS;
    let row: { pid?: unknown; host?: unknown } = {};
    try {
      row = JSON.parse(raw) as typeof row;
    } catch {
      // The file is put in place whole, so an unreadable one was not made by setup. It counts as old after a while.
    }
    return { raw, stale: old || (row.host === hostname() && typeof row.pid === "number" && !pidAlive(row.pid)) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** One setup at a time. The lock of a killed setup is taken over. Returns the way to give it back. */
function takeLock(root: string): () => void {
  const path = join(root, "setup.lock");
  const mine = JSON.stringify({ pid: process.pid, host: hostname(), token: randomBytes(8).toString("hex") });
  for (let i = 0; i < 5; i++) {
    try {
      writeWhole(path, mine, { replace: false, mode: 0o600 });
      return () => {
        if (readLock(path)?.raw === mine) unlinkSync(path);
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const held = readLock(path);
    if (held === null) continue;
    if (!held.stale) break;
    // Moved aside first and read again: if another setup took over in between, its lock goes back.
    const aside = `${path}.${randomBytes(6).toString("hex")}.old`;
    try {
      renameSync(path, aside);
    } catch {
      continue;
    }
    if (readFileSync(aside, "utf8") !== held.raw) {
      try {
        linkSync(aside, path);
      } catch {
        // A third setup holds the name now.
      }
    }
    unlinkSync(aside);
  }
  throw new Error("another setup is running. Wait until it ends, then run setup again.");
}

type Limits = { perPayment: string | null; perDay: string };

/** The limits in the file. null: there is no file. The server reads the file itself and is stricter. */
function readLimits(path: string): Limits | null {
  if (kindOf(path) === "none") return null;
  const usd = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? (Number(v.toFixed(2)) === v ? v.toFixed(2) : String(v)) : null);
  try {
    const { version, rules } = JSON.parse(readFileSync(path, "utf8")) as { version: unknown; rules: Record<string, unknown> };
    const perDay = usd(rules["maxPerDayUsd"]);
    if (version === 1 && perDay !== null) return { perPayment: usd(rules["maxPerTxUsd"]), perDay };
  } catch {
    // Reported below.
  }
  throw new Error("the limits file ~/.vet402/spend-rules.json cannot be read. Repair it or move it away, then run setup again.");
}

const showLimits = (l: Limits) => `${l.perPayment === null ? "" : `$${l.perPayment} per payment, `}$${l.perDay} per 24 hours`;

type AllowHostsRead = { state: "no_file" } | { state: "any" } | { state: "list"; hosts: string[] } | { state: "unreadable" };

function readAllowHostsField(path: string, isValid: AllowHostEntryValid | null): AllowHostsRead {
  if (kindOf(path) === "none") return { state: "no_file" };
  if (isValid === null) return { state: "unreadable" };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown; rules?: unknown };
    if (parsed.version !== 1 || typeof parsed.rules !== "object" || parsed.rules === null) return { state: "unreadable" };
    const raw = (parsed.rules as Record<string, unknown>)["allowHosts"];
    if (raw === undefined) return { state: "any" };
    if (!Array.isArray(raw) || raw.some((v) => typeof v !== "string" || !isValid(v))) return { state: "unreadable" };
    return { state: "list", hosts: raw };
  } catch {
    return { state: "unreadable" };
  }
}

function showAllowedSellers(read: AllowHostsRead): string {
  if (read.state === "unreadable") return "could not be read";
  if (read.state === "no_file" || read.state === "any") return "Any seller";
  if (read.hosts.length === 0) return "(none)";
  return read.hosts.join(", ");
}

function rulesPathLabel(home: string, rulesFile: string): string {
  return rulesFile.startsWith(`${home}/`) ? `~${rulesFile.slice(home.length)}` : rulesFile;
}

/** Before consent: existing limits keep allowHosts; flags only apply on the first write. */
function sayAllowHostsNotMerged(
  say: (line: string) => void,
  home: string,
  rulesFile: string,
  allowHosts: string[],
): void {
  say(`     --allow-host does not change allowHosts in an existing limits file.`);
  say(`     Add under "rules" in ${rulesPathLabel(home, rulesFile)}:`);
  say(`       "allowHosts": ${JSON.stringify(allowHosts)}`);
}

type Written = { entries: ServerEntry[]; files: Partial<Record<AppId, FileRecord>> };
/** What setup wrote. With it an older entry of setup can be told from one that the user changed. */
function readWritten(path: string): Written {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as Partial<Written>;
    return { entries: Array.isArray(v.entries) ? v.entries : [], files: typeof v.files === "object" && v.files !== null ? v.files : {} };
  } catch {
    return { entries: [], files: {} };
  }
}

// ---------------------------------------------------------------- what stops setup

const CANNOT_WRITE = "Setup cannot write to your home folder. Check that your user owns it and can write there, then run setup again.";
const isPermission = (e: unknown) => ["EACCES", "EPERM", "EROFS"].includes((e as NodeJS.ErrnoException)?.code ?? "");

/** An error that comes with its own next step. */
class Stopped extends Error {
  constructor(message: string, readonly next: string) {
    super(message);
  }
}

/** Why a wallet that is there cannot be used, and what repairs it. */
async function walletRefused(w: { message: string; reason: string }, reader: WalletReader, keyFile: string, command: string): Promise<Error> {
  if (w.reason === "cannot_write") return new Error(CANNOT_WRITE);
  if (w.reason === "write_failed" || w.reason === "windows") return new Error(w.message);
  const again = `Then run setup again: ${command}`;
  const same = "Setup stopped. Running it again will not fix this.";
  if (w.reason === "place") return new Stopped(w.message, same);
  const key = await reader.readWalletKeyFile(keyFile);
  if (w.reason === "unsafe") return new Stopped(w.message, `${key.ok ? FOLDER_FIX : KEY_FILE_FIXES[key.reason]}\n${again}`);
  return new Stopped(w.message, key.ok ? `${same} ${INFO_FIX}` : `${same} To see what to repair, run: ${WALLET}`);
}

// ---------------------------------------------------------------- the check: start the server the way an app does

type Check = { ok: true } | { ok: false; why: string; /** The limits stop every payment, and setup does not change them. */ limits?: boolean };

/** Runs the registered command itself and calls wallet_status, a tool that reads and signs nothing. */
export function checkServer(entry: ServerEntry, home: string, env: Record<string, string | undefined>, address: string, timeoutMs: number, onStart?: (stop: () => void) => void): Promise<Check> {
  return new Promise((resolve) => {
    const child = spawn(entry.command, entry.args, {
      cwd: home,
      env: { ...childEnv(env, home), ...entry.env },
      stdio: ["pipe", "pipe", "pipe"],
      detached: true, // its own group, so that npx and the server below it end together
    });
    let buffer = "";
    let errors = "";
    let done = false;
    const stopGroup = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {
        // Already gone.
      }
    };
    onStart?.(() => stopGroup("SIGKILL"));
    const finish = (result: Check) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdin.end();
      const late = setTimeout(() => stopGroup("SIGKILL"), 2_000);
      const end = () => {
        clearTimeout(late);
        stopGroup("SIGKILL");
        resolve(result);
      };
      if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) end();
      else child.once("exit", end);
    };
    const timer = setTimeout(() => finish({ ok: false, why: `The server did not answer within ${Math.round(timeoutMs / 1000)} seconds.` }), timeoutMs);
    const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    child.stdin.on("error", () => undefined);
    child.on("error", () => finish({ ok: false, why: "The server command could not be started." }));
    child.on("close", () => {
      const why = /\bE404\b|\bETARGET\b/.test(errors)
        ? "npm did not find the server package."
        : /\b(?:ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET)\b/.test(errors)
          ? "npm could not reach the package registry."
          : "The server stopped before it answered.";
      finish({ ok: false, why });
    });
    child.stderr.on("data", (d) => (errors = (errors + d).slice(-20_000)));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      buffer += d;
      for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let m: { id?: unknown; result?: Record<string, unknown>; method?: unknown };
        try {
          m = JSON.parse(line) as typeof m;
        } catch {
          continue;
        }
        if (m === null || typeof m !== "object" || m.method !== undefined) continue;
        if (m.id === 1 && m.result) {
          send({ method: "notifications/initialized" });
          send({ id: 2, method: "tools/call", params: { name: "wallet_status", arguments: {} } });
        } else if (m.id === 1 || m.id === 2) finish(judge(m.result, address));
      }
    });
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "vet402-setup", version: "1" } } });
  });
}

/** payer_ready does not look at the balance, so an RPC that cannot be read does not fail the check. */
function judge(result: Record<string, unknown> | undefined, address: string): Check {
  const no = (why: string): Check => ({ ok: false, why });
  const status = result?.["structuredContent"] as { payer_ready?: unknown; reason?: unknown; how_to_fix?: unknown; address?: unknown } | undefined;
  if (!status || result?.["isError"] === true) return no("The server started and could not read the wallet.");
  if (typeof status.address === "string" && status.address.toLowerCase() !== address.toLowerCase()) return no("The server read a different wallet.");
  if (status.payer_ready !== true) {
    const [reason, fix] = [status.reason, status.how_to_fix].map((v) => (typeof v === "string" ? printable(v) : ""));
    return { ok: false, why: `The server started and cannot pay yet${reason && ` (${reason})`}.${fix && ` ${fix}`}`, limits: reason === "spend_rules_expired" || reason === "spend_rules_zero" };
  }
  return typeof status.address === "string" ? { ok: true } : no("The server started and could not read the wallet.");
}

// ---------------------------------------------------------------- the command

function askInTerminal(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answer = "";
    rl.on("close", () => resolve(answer)); // Ctrl-C and Ctrl-D arrive here and count as no
    rl.question(question, (a) => {
      answer = a;
      rl.close();
    });
  });
}

const names = (apps: AppId[]) => apps.map((a) => APP_NAMES[a]).join(", ");

function appLine(app: AppId, r: AppResult): string {
  if (r.state === "other_name") return `${APP_NAMES[app]}: already has this server under the name "${printable(r.name).slice(0, 40)}", nothing was added.`;
  const text = {
    added: "added",
    updated: "updated",
    already: "already set up",
    removed: "removed",
    absent: "not there",
    edited: `has other settings under "${SERVER_NAME}", not changed`,
    by_hand: "add it by hand, see below",
    failed: "not set up, see below",
  }[r.state];
  return `${APP_NAMES[app]}: ${text}.`;
}

/** Exit code: 0 done, nothing to change or --dry-run. 2 not written because nobody agreed. 3 refused, usage error, or not finished. */
export async function runSetup(argv: string[], out: NodeJS.WritableStream, err: NodeJS.WritableStream, deps: SetupDeps = {}): Promise<number> {
  const flags = parseFlags(argv);
  if (flags === null || typeof flags === "string") {
    err.write(`${flags ?? SETUP_USAGE}\n`);
    return 3;
  }
  if (flags.help) {
    out.write(`${SETUP_USAGE}\n`);
    return 0;
  }
  const say = (line: string) => out.write(`${line}\n`);
  const platform = deps.platform ?? process.platform;
  if (platform === "win32") {
    err.write("Native Windows is not supported yet. Use WSL. Nothing was written.\n");
    return 3;
  }
  if (nodeIsOld(deps, err)) return 3;
  const env = deps.env ?? process.env;
  const interactive = deps.interactive ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
  const step = async (name: string) => deps.step?.(name);
  /** Something of this run is on the disk, so "Nothing was written" would be wrong. */
  let wrote = false;
  let giveBack: (() => void) | undefined;
  let stopCheck: (() => void) | undefined;
  let writing = false;
  let stopping = false;
  let hasWallet = () => false;
  const again = `${SETUP}${interactive ? "" : " --yes"}${repeat(flags)}`;
  const onSignal = (signal: NodeJS.Signals) => {
    // npm passes a signal on, so it can arrive twice. The second one must not cut off the message.
    if (stopping) return;
    stopping = true;
    stopCheck?.();
    try {
      giveBack?.();
    } catch {
      // The next setup takes the lock of a stopped one over.
    }
    const what = flags.remove ? "Your wallet was not deleted. Run setup again to finish" : hasWallet() ? "Your wallet was saved. Run setup again to finish" : "No wallet was created. To start over, run";
    err.write(`\nStopped. ${what}: ${again}\n`);
    for (const s of SIGNALS) process.removeListener(s, onSignal);
    process.kill(process.pid, signal);
  };
  const begin = (root: string) => {
    writing = true;
    for (const s of SIGNALS) process.on(s, onSignal);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    assertRoot(root);
    giveBack = takeLock(root);
    chmodSync(root, 0o700);
  };
  try {
    const home = deps.home ?? homedir();
    // Apps expand ${...} in their settings, and a line break would end a line of them.
    if (!isAbsolute(home) || /\$\{|[\x00-\x1f\x7f]/.test(home)) throw new Error("the path of the home folder has characters that AI apps read in their own way.");
    if (process.getuid && statSync(home).uid !== process.getuid()) throw new Error("run setup as the user who owns the home folder.");
    const reader = await loadReader();
    const paths = reader.walletPaths(home);
    hasWallet = () => kindOf(paths.dir) !== "none";
    const root = dirname(paths.rulesFile);
    assertRoot(root);
    const allowHostIsValid = await loadAllowHostEntryValid();
    await assertAllowHostsValid(flags.allowHosts, allowHostIsValid);
    const record = join(root, "setup.json");
    const written = readWritten(record);
    const saveWritten = () => writeWhole(record, `${JSON.stringify({ version: 1, ...written }, null, 2)}\n`, { replace: true, mode: 0o600 });
    const remember = (app: AppId, file: FileRecord | undefined) => {
      if (file === undefined) delete written.files[app];
      else written.files[app] = file;
      saveWritten();
    };
    const backupDir = join(root, "backup");
    const bootEntry = deps.entry ?? serverEntry(paths, env, process.execPath, {});
    if (!bootEntry) throw new Error("npx was not found next to node. Install Node.js with npm.");
    const bootCtx: AppContext = { home, platform, env, entry: bootEntry, written: written.entries, files: written.files, remember, backupDir };
    const serverExtra = approvalLinkEnvForSetup(bootCtx, flags.noApprovalLink);
    const entry = deps.entry ?? serverEntry(paths, env, process.execPath, serverExtra);
    if (!entry) throw new Error("npx was not found next to node. Install Node.js with npm.");
    const ctx: AppContext = { home, platform, env, entry, written: written.entries, files: written.files, remember, backupDir };
    const agreed = (question: string) => consent(flags, interactive, question, say, deps.ask ?? askInTerminal);

    if (flags.remove) {
      const apps = flags.apps.length > 0 ? flags.apps : APP_IDS.filter((a) => peek(ctx, a) === "there");
      if (apps.length === 0) {
        say(`No app has the server "${SERVER_NAME}". Nothing was changed.`);
        say(NOT_DELETED);
        return 0;
      }
      say(`vet402 setup --remove\n\nThis will remove the server "${SERVER_NAME}" from: ${names(apps)}`);
      say("The wallet, the limits and the payment records stay on this computer.\n");
      const answer = await agreed("Remove it? [y/N] ");
      if (answer !== null) return answer;
      begin(root);
      wrote = true;
      await step("remove");
      const results: [AppId, AppResult][] = [];
      for (const app of apps) results.push([app, await changeApp(ctx, app, true)]);
      for (const [app, r] of results) {
        say(r.state === "by_hand" || r.state === "failed" ? `${APP_NAMES[app]}: not changed.` : appLine(app, r));
        if (r.state === "by_hand" || r.state === "failed" || r.state === "edited") explain(ctx, app, r, true, say);
      }
      say(NOT_DELETED);
      return results.every(([, r]) => r.state === "removed" || r.state === "absent") ? 0 : 3;
    }

    const keys = keysInSettings(ctx);
    if (keys.length > 0) {
      const settings = keys.map((k) => k.key);
      say(
        `An app on this computer already has a wallet key in its settings (${[...new Set(settings)].join(", ")}). Setup changed nothing: no wallet was created and no limits were set. ` +
          "To use a new wallet with limits, first save a copy of that key in your password manager or on paper. If you delete the key without a copy, the money in that wallet is lost. " +
          "Then remove the key from the app settings and run setup again. Do this yourself, not through an AI agent.",
      );
      for (const k of keys) say(`  ${APP_NAMES[k.app]}: ${printable(k.path.startsWith(`${home}/`) ? `~${k.path.slice(home.length)}` : k.path)}`);
      return 3;
    }
    const wanted: Limits = {
      perPayment: flags.perPayment === undefined ? FIRST_LIMITS.perPayment : readUsd(flags.perPayment, "--per-payment", TOP_LIMITS.perPayment),
      perDay: flags.perDay === undefined ? FIRST_LIMITS.perDay : readUsd(flags.perDay, "--per-day", TOP_LIMITS.perDay),
    };
    if (Number(wanted.perPayment) > Number(wanted.perDay)) throw new Error("--per-payment is more than --per-day.");
    const raised = Number(wanted.perPayment) > Number(FIRST_LIMITS.perPayment) || Number(wanted.perDay) > Number(FIRST_LIMITS.perDay);
    // --yes skips the question, so it does not count as a person who raises the limits.
    if (raised && (!interactive || flags.yes)) {
      throw new Error(`limits above ${showLimits(FIRST_LIMITS)} need a person who answers the question in a terminal. Run setup there without --yes.`);
    }
    const limitsBefore = readLimits(paths.rulesFile);
    const rulesFileMissing = kindOf(paths.rulesFile) === "none";
    const allowHostsBefore = readAllowHostsField(paths.rulesFile, allowHostIsValid);
    const walletBefore = kindOf(paths.dir) !== "none";
    const apps = flags.apps.length > 0 ? flags.apps : detectApps(ctx);
    const seen = apps.map((app) => [app, peek(ctx, app)] as const);
    const pick = (what: string) => names(seen.filter(([, p]) => p === what).map(([app]) => app));
    const sellersPreview =
      rulesFileMissing && flags.allowHosts.length > 0 ? flags.allowHosts.join(", ") : showAllowedSellers(allowHostsBefore);
    const approvalLinksOff = approvalLinkEnvForSetup(bootCtx, flags.noApprovalLink).VET402_APPROVAL_LINK === "off";

    say("vet402 setup\n\nThis will:");
    say(walletBefore ? "  1. Keep the wallet on this computer: ~/.vet402/wallet" : "  1. Create a wallet on this computer: ~/.vet402/wallet");
    say(limitsBefore ? `  2. Keep the spending limits: ${showLimits(limitsBefore)}` : `  2. Set spending limits: ${showLimits(wanted)}`);
    say(`     Allowed sellers: ${sellersPreview}`);
    if (approvalLinksOff) say("     Approval links: off");
    if (!rulesFileMissing && flags.allowHosts.length > 0) sayAllowHostsNotMerged(say, home, paths.rulesFile, flags.allowHosts);
    if (apps.length === 0) say(`  3. Print the settings of the server "${SERVER_NAME}". No supported app was found.`);
    else {
      const lines = [
        pick("not_there") && `Add the server "${SERVER_NAME}" to: ${pick("not_there")}`,
        pick("there") && `Keep the server "${SERVER_NAME}" in: ${pick("there")}`,
        pick("other_name") && `Add nothing to: ${pick("other_name")}. This wallet is already there under another server name.`,
        pick("by_hand") && `Print the settings of the server "${SERVER_NAME}" for: ${pick("by_hand")}`,
      ].filter(Boolean);
      lines.forEach((line, i) => say(`${i === 0 ? "  3. " : "     "}${line}`));
    }
    say("  4. Download the server from npm, start it once and read the balance from a public Base RPC. The RPC operator can see the address. Nothing is signed.");
    say("The key stays on this computer. vet402 never receives it and cannot recover it.");
    say("Programs that run as your user, including AI agents, can read the key and spend without these limits.");
    say("Keep only a small amount in this wallet.\n");
    const answer = await agreed("Set this up? [y/N] ");
    if (answer !== null) return answer;

    let allowHostsConflict = false;
    begin(root);
    prepareNpxFolder(npxFolder(paths.rulesFile));
    for (const name of [basename(paths.rulesFile), basename(record)]) sweep(root, name);
    await step("locked");

    const wallet = await (deps.maker ?? (await loadMaker())).createWallet(home);
    if (wallet.status === "refused") throw await walletRefused(wallet, reader, paths.keyFile, again);
    wrote = true;
    if (wallet.status === "kept") say(`Wallet found. Address ${wallet.address} was kept.`);
    await step("wallet");

    if (kindOf(paths.rulesFile) === "none") {
      const rulesBody: Record<string, unknown> = {
        maxPerTxUsd: Number(wanted.perPayment),
        maxPerDayUsd: Number(wanted.perDay),
      };
      if (flags.allowHosts.length > 0) rulesBody.allowHosts = flags.allowHosts;
      const rules = { version: 1, rules: rulesBody };
      writeWhole(paths.rulesFile, `${JSON.stringify(rules, null, 2)}\n`, { replace: false, mode: 0o600 });
    } else {
      if (flags.allowHosts.length > 0) {
        allowHostsConflict = true;
        say("Limits found. allowHosts was not added because the limits file already exists.");
        say(`Add this under "rules" in ${rulesPathLabel(home, paths.rulesFile)}:`);
        say(`  "allowHosts": ${JSON.stringify(flags.allowHosts)}`);
      } else say("Limits found. They were not changed.");
    }
    const limits = readLimits(paths.rulesFile) ?? wanted;
    const allowHostsAfter = readAllowHostsField(paths.rulesFile, allowHostIsValid);
    await step("limits");

    // Written before the apps, so that an entry is known as setup's own also after a stop in between.
    written.entries = [entry, ...written.entries.filter((e) => JSON.stringify(e) !== JSON.stringify(entry))];
    saveWritten();
    const results: [AppId, AppResult][] = [];
    for (const app of apps) {
      results.push([app, await changeApp(ctx, app, false)]);
      await step(`app:${app}`);
    }

    // The address comes first: an agent may cut this command off while npm downloads the server.
    say(`Wallet saved. Address ${wallet.address}. Checking the server now. This can take up to 3 minutes. If this command is cut off, run it again.\n`);
    await step("check");
    const check = await checkServer(entry, home, env, wallet.address, deps.checkTimeoutMs ?? CHECK_TIMEOUT_MS, (stop) => (stopCheck = stop));
    stopCheck = undefined;
    const appsOk = results.every(([, r]) => r.state !== "failed" && r.state !== "edited");
    // An entry that the user changed may work. Everything else that is not there does not.
    const noApp = results.every(([, r]) => r.state === "failed" || r.state === "by_hand");

    say(!check.ok ? "Not ready yet. The wallet was saved, and the server did not pass the check." : noApp ? "The wallet works. No app can use it yet." : appsOk ? "Wallet ready." : "The wallet works. An app is not set up yet.");
    say(`  Address   ${wallet.address}`);
    say("  Network   Base. Send USDC on Base only.");
    say(`  Limits    ${showLimits(limits)}`);
    say(`  Sellers   ${showAllowedSellers(allowHostsAfter)}`);
    say(`  Apps      ${results.length === 0 ? "none found. Add the server by hand, see below." : results.map(([app, r]) => appLine(app, r)).join(" ")}`);
    say(`  Check     ${check.ok ? "The server started and read the wallet. Nothing was signed." : `${check.why} Nothing was signed.`}`);
    for (const [app, r] of results) if (r.state === "by_hand" || r.state === "failed" || r.state === "edited") explain(ctx, app, r, false, say);
    if (flags.noApprovalLink) {
      for (const [app, r] of results) {
        if (r.state === "edited" || r.state === "by_hand" || r.state === "failed") {
          say(
            `\n${APP_NAMES[app]}: approval links stay on because the server entry was changed by hand. Add --env VET402_APPROVAL_LINK=off to the "${SERVER_NAME}" entry in that app's MCP settings.`,
          );
        }
      }
    }
    if (results.length === 0) explain(ctx, null, null, false, say);
    if (env["VOUCH_PAYER_PRIVATE_KEY"]) say("\nVOUCH_PAYER_PRIVATE_KEY is set in this terminal. Unset it before you start an app from here, or the server finds two wallets.");
    say("\nNext:");
    if (!check.ok) {
      say("  1. Do not send money to this wallet yet.");
      if (check.limits) say("  2. Change the limits in ~/.vet402/spend-rules.json. Do this yourself, not through an AI agent.");
      say(`  ${check.limits ? 3 : 2}. Run setup again. It goes on from here: ${again}`);
      return 3;
    }
    const next = [
      ...(noApp ? ["Add the server to your app with the text above. Then restart the app."] : []),
      `Save your recovery words. Do this yourself, not through an AI agent: ${WALLET} backup`,
      ADD_MONEY,
      `${noApp ? "Ask your app" : "Restart your app and ask"}: "Use vet402 to get a quote for a weather API. Do not buy."`,
    ];
    next.forEach((line, i) => say(`  ${i + 1}. ${line}`));
    if (allowHostsConflict) return 3;
    return appsOk && !noApp ? 0 : 3;
  } catch (e) {
    const cannotWrite = writing && isPermission(e);
    err.write(`vet402: ${cannotWrite ? CANNOT_WRITE : printable(e instanceof Error ? e.message : String(e))}\n`);
    if (e instanceof Stopped) err.write(`${e.next}\n`);
    else err.write(wrote ? `Setup did not finish. What is done stays, and running setup again goes on from there: ${again}\n` : "Nothing was written.\n");
    return 3;
  } finally {
    for (const s of SIGNALS) process.removeListener(s, onSignal);
    giveBack?.();
  }
}

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const ADD_MONEY = `Add money: send USDC on the Base network to the full address above.
     In your exchange or wallet, choose "Base" as the network. Do not choose Ethereum or another network.
     Send 1 USDC first, then add more, up to 5 USDC in total. To see it arrive, run: ${WALLET}
     No ETH is needed to pay. Tokens sent on another network do not show up here and may be lost.`;

function nodeIsOld(deps: SetupDeps, err: NodeJS.WritableStream): boolean {
  const version = deps.nodeVersion ?? process.versions.node;
  if (Number.parseInt(version, 10) >= 20) return false;
  err.write(`Node.js 20 or newer is needed. This is ${version}. Nothing was written.\n`);
  return true;
}

/** The flags to repeat in the next command, in the order of the usage line. */
function repeat(f: Flags): string {
  return [
    ...(f.remove ? ["--remove"] : []),
    ...f.apps.flatMap((a) => ["--app", a]),
    ...(f.perPayment === undefined ? [] : ["--per-payment", f.perPayment]),
    ...(f.perDay === undefined ? [] : ["--per-day", f.perDay]),
    ...f.allowHosts.flatMap((h) => ["--allow-host", h]),
    ...(f.noApprovalLink ? ["--no-approval-link"] : []),
  ]
    .map((w) => ` ${shellWord(w)}`)
    .join("");
}

/** null: go on. A number: stop with this exit code, nothing was written. */
async function consent(flags: Flags, interactive: boolean, question: string, say: (line: string) => void, ask: (q: string) => Promise<string>): Promise<number | null> {
  if (flags.dryRun) {
    say("Dry run. Nothing was written.");
    return 0;
  }
  if (flags.yes) return null;
  if (!interactive) {
    say(`Nothing was written. Show this plan to your user. Once they agree, run: ${SETUP} --yes${repeat(flags)}`);
    return 2;
  }
  if (/^y(es)?$/i.test((await ask(question)).trim())) return null;
  say("Nothing was written.");
  return 2;
}

function explain(ctx: AppContext, app: AppId | null, r: AppResult | null, remove: boolean, say: (line: string) => void): void {
  const name = app === null ? "" : `${APP_NAMES[app]}: `;
  if (r?.state === "edited") {
    say(`\n${name}"${SERVER_NAME}" there is not the entry that setup wrote, so it was not ${remove ? "removed" : "changed"}. ${remove ? "Delete it by hand if you do not need it." : "Delete it by hand and run setup again to use this wallet."}`);
    return;
  }
  const { where, text, hint } = byHand(ctx, app, remove);
  say(`\n${name}${r && "why" in r ? `${printable(r.why)} ` : ""}${where}:\n${text.split("\n").map(printable).join("\n")}`);
  if (hint) say(hint);
}

// ---------------------------------------------------------------- cd ~ && npx -y vet402@latest wallet

const NO_WALLET = `No wallet on this computer. To create one, run: ${SETUP}`;
const MOVE_AWAY = `Move the folder ~/.vet402/wallet to another place, keep it, and then run: ${WALLET} restore\nIt asks for your recovery words. If you did not write them down, they are in the file "words" in that folder. A wallet made from a key has no words: enter the key from the file "base.key" there. Do this yourself, not through an AI agent.`;
const KEY_FILE_FIXES: Record<string, string> = {
  wallet_file_missing: `The key file ~/.vet402/wallet/base.key is missing. ${MOVE_AWAY}`,
  wallet_file_unsafe: "~/.vet402/wallet/base.key must be a regular file of your user, not a link, with permission 600. To set the permission, run: chmod 600 ~/.vet402/wallet/base.key",
  wallet_file_invalid: `~/.vet402/wallet/base.key does not hold one key. ${MOVE_AWAY}`,
  wallet_address_mismatch: `The key and ~/.vet402/wallet/wallet.json name different addresses. ${MOVE_AWAY}`,
};

const INFO_FIX = `~/.vet402/wallet/wallet.json is missing or cannot be read. ${MOVE_AWAY}`;
const FOLDER_FIX =
  "~/.vet402/wallet must be a folder that only your user can write to, and wallet.json in it a regular file with permission 600. " +
  "To set the permissions, run: chmod 700 ~/.vet402/wallet && chmod 600 ~/.vet402/wallet/wallet.json";
const TAKE_OUT =
  "Take out    Enter the recovery words, or the key you imported, in a wallet app that supports Base and send the USDC from there.\n" +
  `            That app needs a little ETH on Base for the network fee. To see the words, run: ${WALLET} backup`;
const NOT_DELETED = `Your wallet was not deleted. Money in it stays there. To see the balance and how to take money out, run: ${WALLET}`;

/** Exit code of the status: 0 read, 2 a part could not be read, 3 no wallet, usage or file error. Backup and restore: 2 the person stopped. */
export async function runWallet(argv: string[], out: NodeJS.WritableStream, err: NodeJS.WritableStream, deps: SetupDeps = {}): Promise<number> {
  const [sub, ...rest] = argv;
  const json = argv.length === 1 && sub === "--json";
  const action = argv.length === 0 || json ? "status" : rest.length === 0 && (sub === "backup" || sub === "restore") ? sub : null;
  if (action === null) {
    // What was typed is not repeated: somebody may have put recovery words there.
    err.write(`${WALLET_USAGE}\n`);
    return 3;
  }
  if (nodeIsOld(deps, err)) return 3;
  try {
    const home = deps.home ?? homedir();
    const env = deps.env ?? process.env;
    if (action !== "status") {
      const maker = deps.maker ?? (await loadMaker());
      const io = (await import("./wallet-terminal.js")).processWalletIo();
      return await (action === "backup" ? maker.walletBackup(home, io) : maker.walletRestore(home, io));
    }
    const reader = await loadReader();
    const paths = reader.walletPaths(home);
    const rpcUrl = env["VET402_PAYMENT_RPC_URL"]?.trim();
    let status;
    try {
      status = await reader.readWalletStatus({ keyFile: paths.keyFile, rulesPath: paths.rulesFile, spendDir: paths.spendDir, ...(rpcUrl ? { rpcUrl } : {}) });
    } catch (e) {
      const reason = (e as { reason?: unknown }).reason;
      if (typeof reason !== "string") throw e;
      const fix = reason === "wallet_file_missing" && kindOf(paths.dir) === "none" ? NO_WALLET : (KEY_FILE_FIXES[reason] ?? MOVE_AWAY);
      if (json) out.write(`${JSON.stringify({ error: reason, how_to_fix: fix })}\n`);
      else err.write(`${fix === NO_WALLET ? "" : `The wallet was not read (${reason}). The balance is not known, and this does not mean zero.\n`}${fix}\n`);
      return 3;
    }
    out.write(json ? `${JSON.stringify(status, null, 2)}\n` : `${reader.formatWalletStatus(status).trimEnd()}\n`);
    if (!json && Number(status.rails[0]?.balance ?? 0) > 0) out.write(`${TAKE_OUT}\n`);
    return status.problems.length > 0 || status.rails.some((r) => r.balance === null) ? 2 : 0;
  } catch (e) {
    err.write(`vet402: ${printable(e instanceof Error ? e.message : String(e))}\n`);
    return 3;
  }
}
