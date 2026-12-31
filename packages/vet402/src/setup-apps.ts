// The AI apps that `vet402 setup` can register the wallet server in.
// How each app takes a local (stdio) server, read in its own documentation on 2026-12-29:
//   Claude Code     https://code.claude.com/docs/en/mcp        claude mcp add --env K=V --scope user --transport stdio <name> -- <command>
//   Codex           https://learn.chatgpt.com/docs/extend/mcp  codex mcp add <name> --env K=V -- <command>
//   Cursor          https://cursor.com/docs/mcp                ~/.cursor/mcp.json
//                   That address now leads to https://docs.grok.com/build/agents-window/mcp, which names the same file.
//   Claude Desktop  https://modelcontextprotocol.io/docs/develop/connect-local-servers   claude_desktop_config.json, macOS and Linux
//   VS Code         https://code.visualstudio.com/docs/copilot/reference/mcp-configuration   ~/.copilot/mcp-config.json
// An app with a command line is asked to add the server itself. For the others one entry is added to the JSON file,
// and a file that cannot be edited without a risk is left alone and the text to paste is printed.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  chmodSync,
  chownSync,
  closeSync,
  constants,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

export const SERVER_NAME = "vet402-wallet";
/** The server is started at fixed versions. A newer server arrives when the user runs a newer setup. */
export const MCP_SERVER_VERSION = "0.6.0";
/**
 * The entry runs npx in ~/.vet402/npx. VET402_START_DIR tells the server where the app started it.
 */
const START = 'export VET402_START_DIR="$PWD" && cd "$1" && shift && exec "$@"';
export const npxFolder = (rulesFile: string) => join(dirname(rulesFile), "npx");
const WALLET_ENV = "VET402_WALLET_FILE";
const KEY_NAMES = ["VOUCH_PAYER_PRIVATE_KEY", "VOUCH_SOLANA_PAYER_SECRET_KEY"];

export type ServerEntry = { command: string; args: string[]; env: Record<string, string> };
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
export type FileRecord = { path: string; wrote: string; before: { copy: string; sha256: string } | null; madeFolder: boolean };
export type AppResult =
  | { state: "added" | "updated" | "already" | "removed" | "absent" | "edited" }
  | { state: "other_name"; name: string }
  | { state: "by_hand"; why: string }
  | { state: "failed"; why: string };
type Found = { entry: ServerEntry; extras: boolean; off: boolean } | "other" | null;

export const APP_NAMES: Record<AppId, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  "claude-desktop": "Claude Desktop",
  vscode: "VS Code",
};
export const APP_IDS = Object.keys(APP_NAMES) as AppId[];

const isErrno = (e: unknown, ...codes: string[]) => codes.includes((e as NodeJS.ErrnoException)?.code ?? "");
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function kindOf(path: string): "none" | "link" | "file" | "folder" | "other" {
  try {
    const st = lstatSync(path);
    return st.isSymbolicLink() ? "link" : st.isFile() ? "file" : st.isDirectory() ? "folder" : "other";
  } catch (e) {
    if (isErrno(e, "ENOENT", "ENOTDIR")) return "none";
    throw e;
  }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The first program of that name in the absolute folders of a PATH. */
export function findProgram(name: string, path: string, skip?: RegExp): string | null {
  for (const dir of path.split(delimiter)) {
    if (!isAbsolute(dir) || skip?.test(dir)) continue;
    const file = join(dir, name);
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // Not here.
    }
  }
  return null;
}

/** The command an app runs: npx by its absolute path in its own folder, a fixed version, and the places of the files. No key and no words. */
export function serverEntry(
  paths: { keyFile: string; rulesFile: string; spendDir: string },
  env: Record<string, string | undefined>,
  execPath = process.execPath,
  extraEnv: Record<string, string> = {},
): ServerEntry | null {
  // npx puts its own cache folders on the PATH, and fnm makes a folder for each shell. Both go away.
  const passing = /[\\/](?:node_modules|_npx|fnm_multishells)(?:[\\/]|$)/;
  const search = [env["PATH"] ?? "", dirname(execPath)].join(delimiter);
  const npx = findProgram("npx", search, passing);
  if (!npx) return null;
  const folder = npxFolder(paths.rulesFile);
  const node = findProgram("node", [dirname(npx), search].join(delimiter), passing) ?? execPath;
  return {
    command: "/bin/sh",
    args: ["-c", START, "vet402", folder, npx, "--prefix", folder, "--script-shell", "/bin/sh", "-y", "-p", `@vet402/mcp-server@${MCP_SERVER_VERSION}`, "vet402-mcp"],
    env: {
      [WALLET_ENV]: paths.keyFile,
      VET402_SPEND_RULES: paths.rulesFile,
      VET402_SPEND_DIR: paths.spendDir,
      PATH: [...new Set([dirname(node), dirname(npx), "/usr/local/bin", "/usr/bin", "/bin"])].join(":"),
      ...extraEnv,
    },
  };
}

// ---------------------------------------------------------------- JSON with the smallest change

type Member = { key: string; keyStart: number; valueStart: number; valueEnd: number };
type Braces = { open: number; close: number; members: Member[] };

function skipSpace(s: string, i: number): number {
  while (/\s/.test(s[i] ?? "")) i++;
  return i;
}
function stringEnd(s: string, i: number): number {
  for (i++; s[i] !== '"'; i++) if (s[i] === "\\") i++;
  return i + 1;
}
function valueEnd(s: string, i: number): number {
  if (s[i] === '"') return stringEnd(s, i);
  if (s[i] !== "{" && s[i] !== "[") {
    while (i < s.length && !/[\s,}\]]/.test(s[i])) i++;
    return i;
  }
  let depth = 0;
  do {
    if (s[i] === '"') {
      i = stringEnd(s, i);
      continue;
    }
    if (s[i] === "{" || s[i] === "[") depth++;
    if (s[i] === "}" || s[i] === "]") depth--;
    i++;
  } while (depth > 0);
  return i;
}
/** Reads the members of an object. The text has already passed JSON.parse. */
function braces(s: string, open: number): Braces {
  const members: Member[] = [];
  let i = skipSpace(s, open + 1);
  while (s[i] !== "}") {
    if (s[i] === ",") i = skipSpace(s, i + 1);
    const keyStart = i;
    const keyEnd = stringEnd(s, i);
    const valueStart = skipSpace(s, skipSpace(s, keyEnd) + 1);
    const end = valueEnd(s, valueStart);
    members.push({ key: JSON.parse(s.slice(keyStart, keyEnd)) as string, keyStart, valueStart, valueEnd: end });
    i = skipSpace(s, end);
  }
  return { open, close: i, members };
}

function parseSettings(text: string): { root: Braces; servers: Braces | null; value: Record<string, unknown> } | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  const root = braces(text, skipSpace(text, 0));
  const all = root.members.filter((m) => m.key === "mcpServers");
  if (all.length > 1) return null; // Which one counts depends on the reader.
  if (all.length === 0) return { root, servers: null, value };
  if (text[all[0].valueStart] !== "{") return null;
  const servers = braces(text, all[0].valueStart);
  if (servers.members.filter((m) => m.key === SERVER_NAME).length > 1) return null;
  return { root, servers, value };
}

const lineIndent = (s: string, at: number) => /^[ \t]*/.exec(s.slice(s.lastIndexOf("\n", at - 1) + 1, at))?.[0] ?? "";
const ownLine = (s: string, at: number) => /(?:^|\n)[ \t]*$/.test(s.slice(0, at));

function addMember(text: string, into: Braces, root: Braces, key: string, value: unknown): string {
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const first = root.members[0];
  const unit = (first && ownLine(text, first.keyStart) && lineIndent(text, first.keyStart)) || "  ";
  const short = `${JSON.stringify(key)}: ${JSON.stringify(value)}`;
  const long = (indent: string) => `${JSON.stringify(key)}: ${JSON.stringify(value, null, unit).split("\n").join(nl + indent)}`;
  const last = into.members.at(-1);
  if (last) {
    const indent = lineIndent(text, last.keyStart);
    const added = ownLine(text, last.keyStart) ? `,${nl}${indent}${long(indent)}` : `, ${short}`;
    return text.slice(0, last.valueEnd) + added + text.slice(last.valueEnd);
  }
  const before = text.slice(0, into.open + 1);
  const after = text.slice(into.close);
  if (first !== undefined && !ownLine(text, first.keyStart)) return before + short + after; // the whole file is on one line
  const outer = lineIndent(text, into.open);
  return `${before}${nl}${outer}${unit}${long(outer + unit)}${nl}${outer}${after}`;
}

/** The same text with one more server. null when the text is not plain JSON or the name is taken. */
export function withServer(text: string, value: Record<string, unknown>): string | null {
  const p = parseSettings(text);
  if (!p || p.servers?.members.some((m) => m.key === SERVER_NAME)) return null;
  const after = p.servers
    ? addMember(text, p.servers, p.root, SERVER_NAME, value)
    : addMember(text, p.root, p.root, "mcpServers", { [SERVER_NAME]: value });
  const wanted = { ...p.value, mcpServers: { ...(p.value["mcpServers"] as object | undefined), [SERVER_NAME]: value } };
  return isDeepStrictEqual(JSON.parse(after), wanted) ? after : null;
}

/** The same text without the server. null when it is not there or the text is not plain JSON. */
export function withoutServer(text: string): string | null {
  const s = parseSettings(text)?.servers;
  const i = s ? s.members.findIndex((m) => m.key === SERVER_NAME) : -1;
  if (!s || i === -1) return null;
  let from = s.open + 1;
  let to = s.close;
  if (i > 0) [from, to] = [s.members[i - 1].valueEnd, s.members[i].valueEnd];
  else if (s.members.length > 1) [from, to] = [s.members[0].keyStart, s.members[1].keyStart];
  const after = text.slice(0, from) + text.slice(to);
  const wanted = JSON.parse(text) as { mcpServers: Record<string, unknown> };
  delete wanted.mcpServers[SERVER_NAME];
  return isDeepStrictEqual(JSON.parse(after), wanted) ? after : null;
}

// ---------------------------------------------------------------- files

/**
 * A complete temporary file, then one step into place: a crash leaves the old file or the new one.
 * onlyIf is asked right before that step. When it says no, nothing is replaced and the answer is false.
 */
export function writeWhole(
  path: string,
  data: string | Buffer,
  how: { replace: boolean; mode: number; owner?: { uid: number; gid: number }; onlyIf?: () => boolean },
): boolean {
  const tmp = join(dirname(path), `.${basename(path)}.vet402-${randomBytes(6).toString("hex")}.tmp`);
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (how.owner) {
      const st = statSync(tmp);
      if (st.uid !== how.owner.uid || st.gid !== how.owner.gid) chownSync(tmp, how.owner.uid, how.owner.gid);
    }
    chmodSync(tmp, how.mode);
    if (how.onlyIf && !how.onlyIf()) return false;
    // A link fails when the name is taken, so a file made in the meantime is kept.
    if (how.replace) renameSync(tmp, path);
    else linkSync(tmp, path);
    return true;
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      // Renamed, so it is not here any more.
    }
  }
}

/** Removes the temporary files that a killed setup left for this name. The caller holds the lock. */
export function sweep(dir: string, name: string): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const start = `.${name}.vet402-`;
  for (const n of names) {
    if (!n.startsWith(start) || !/^[0-9a-f]{12}\.tmp$/.test(n.slice(start.length))) continue;
    try {
      unlinkSync(join(dir, n));
    } catch {
      // It stays. Nothing reads it.
    }
  }
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** Keeps a private copy of these settings. Returns its name. */
function backUp(ctx: AppContext, app: AppId, path: string, data: string | Buffer): string {
  mkdirSync(ctx.backupDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const name = `${stamp}-${randomBytes(3).toString("hex")}-${app}-${basename(path).replace(/^\./, "")}`;
  writeWhole(join(ctx.backupDir, name), data, { replace: false, mode: 0o600 });
  return name;
}

/** null: not UTF-8. A byte order mark stays, so that JSON.parse refuses it. */
function readText(path: string): string | null {
  const bytes = readFileSync(path);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the entry of an app

function toFound(raw: unknown): Found {
  if (raw === undefined) return null;
  if (!isObject(raw)) return "other";
  const { type, command, args, env, ...rest } = raw;
  if (typeof command !== "string" || (type !== undefined && type !== "stdio")) return "other";
  return {
    entry: { command, args: (args ?? []) as string[], env: (env ?? {}) as Record<string, string> },
    extras: Object.values(rest).some((v) => v !== null && !(Array.isArray(v) && v.length === 0)),
    off: rest["disabled"] === true || rest["enabled"] === false,
  };
}
const isCurrent = (ctx: AppContext, f: Found) => f !== null && f !== "other" && !f.off && isDeepStrictEqual(f.entry, ctx.entry);
/** Exactly what setup wrote, now or earlier. An entry with any other change belongs to the user. */
const isOurs = (ctx: AppContext, f: Found) =>
  f !== null && f !== "other" && !f.off && !f.extras && [ctx.entry, ...ctx.written].some((e) => isDeepStrictEqual(e, f.entry));

/** Another name under which these servers already hold this wallet. A second server with it would do the same work twice. */
function otherName(ctx: AppContext, servers: unknown): string | null {
  if (!isObject(servers)) return null;
  const same = (s: unknown) =>
    isObject(s) && isObject(s["env"]) && s["env"][WALLET_ENV] === ctx.entry.env[WALLET_ENV] && s["disabled"] !== true && s["enabled"] !== false;
  return Object.keys(servers).find((name) => name !== SERVER_NAME && same(servers[name])) ?? null;
}
/** The same for config.toml, read line by line. */
function otherNameInToml(ctx: AppContext, text: string): string | null {
  const place = ctx.entry.env[WALLET_ENV];
  const [found, off] = [new Set<string>(), new Set<string>()];
  let table: string | null = null;
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      const m = /^\[\s*mcp_servers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([\w-]+))/.exec(line);
      table = m ? (m[1] ?? m[2] ?? m[3]) : null;
    } else if (table === null) continue;
    else if (/^enabled\s*=\s*false\b/.test(line)) off.add(table);
    else if (place && line.includes(WALLET_ENV) && [place, JSON.stringify(place).slice(1, -1)].some((p) => line.includes(p))) found.add(table);
  }
  return [...found].find((name) => name !== SERVER_NAME && !off.has(name)) ?? null;
}

type JsonSpot = { path: string; value: Record<string, unknown> };
const desktopFolder = (ctx: AppContext) => (ctx.platform === "darwin" ? ["Library", "Application Support", "Claude"] : [".config", "Claude"]);
function jsonSpot(ctx: AppContext, app: AppId): JsonSpot | null {
  const { command, args, env } = ctx.entry;
  if (app === "cursor") return { path: join(ctx.home, ".cursor", "mcp.json"), value: { type: "stdio", command, args, env } };
  if (app === "claude-desktop") return { path: join(ctx.home, ...desktopFolder(ctx), "claude_desktop_config.json"), value: { command, args, env } };
  return null;
}

const claudeFile = (ctx: AppContext) => join(ctx.env["CLAUDE_CONFIG_DIR"]?.trim() || ctx.home, ".claude.json");
const codexFile = (ctx: AppContext) => join(ctx.env["CODEX_HOME"]?.trim() || join(ctx.home, ".codex"), "config.toml");

function cliOf(ctx: AppContext, app: AppId): string | null {
  const own = [join(ctx.home, ".local", "bin"), join(ctx.home, ".claude", "local")];
  return findProgram(app === "codex" ? "codex" : "claude", [ctx.env["PATH"] ?? "", ...own].join(delimiter));
}

/** Installed: the command is on the PATH, or the settings folder that the app makes when it first runs is there. */
export function detectApps(ctx: AppContext): AppId[] {
  const there: Record<AppId, boolean> = {
    "claude-code": cliOf(ctx, "claude-code") !== null,
    codex: cliOf(ctx, "codex") !== null,
    cursor: isFolder(join(ctx.home, ".cursor")),
    "claude-desktop": isFolder(join(ctx.home, ...desktopFolder(ctx))),
    vscode: false, // It keeps servers in more than one place, so it is served on request: --app vscode
  };
  return APP_IDS.filter((id) => there[id]);
}

/** Keeps approval links off across setup runs unless the owner turns them back on by hand. */
export function approvalLinkEnvForSetup(ctx: AppContext, noApprovalLink: boolean): Record<string, string> {
  if (noApprovalLink) return { VET402_APPROVAL_LINK: "off" };
  if ([ctx.entry, ...ctx.written].some((entry) => entry.env.VET402_APPROVAL_LINK === "off")) {
    return { VET402_APPROVAL_LINK: "off" };
  }
  return {};
}

/** Only the text of the settings is read here, so this is allowed before the user agrees. No app is started. */
export function peek(ctx: AppContext, app: AppId): "there" | "other_name" | "not_there" | "by_hand" {
  const path = app === "codex" ? codexFile(ctx) : app === "claude-code" ? claudeFile(ctx) : jsonSpot(ctx, app)?.path;
  if (path === undefined) return "by_hand";
  const kind = kindOf(path);
  const text = kind === "none" ? "" : (readText(path) ?? "");
  const parsed = app === "codex" ? null : parseSettings(text);
  const there =
    app === "codex"
      ? /^\s*\[\s*mcp_servers\s*\.\s*["']?vet402-wallet["']?\s*[\].]/m.test(text)
      : parsed?.servers?.members.some((m) => m.key === SERVER_NAME);
  if (there) return "there";
  if ((app === "codex" ? otherNameInToml(ctx, text) : otherName(ctx, parsed?.value["mcpServers"])) !== null) return "other_name";
  if (app === "codex" || app === "claude-code") return cliOf(ctx, app) === null ? "by_hand" : "not_there";
  return kind === "link" || (kind !== "none" && parsed === null) ? "by_hand" : "not_there";
}

/** The apps that already start a server with a payer key in its settings, and the name of that setting. The value is not read out. */
export function keysInSettings(ctx: AppContext): { app: AppId; path: string; key: string }[] {
  const search = (v: unknown, key: string): boolean => {
    const holds = (server: unknown) => isObject(server) && isObject(server["env"]) && key in server["env"];
    return (
      isObject(v) &&
      ((isObject(v["mcpServers"]) && Object.values(v["mcpServers"]).some(holds)) ||
        (isObject(v["projects"]) && Object.values(v["projects"]).some((p) => search(p, key))))
    );
  };
  const places: [AppId, string | undefined][] = [
    ["claude-code", claudeFile(ctx)],
    ["codex", codexFile(ctx)],
    ["cursor", jsonSpot(ctx, "cursor")?.path],
    ["claude-desktop", jsonSpot(ctx, "claude-desktop")?.path],
  ];
  return places.flatMap(([app, path]) => {
    if (path === undefined || kindOf(path) === "none") return [];
    const text = readText(path) ?? "";
    let holds = (key: string) => text.split("\n").some((l) => !l.trimStart().startsWith("#") && l.includes(key));
    if (app !== "codex") {
      try {
        const v: unknown = JSON.parse(text);
        holds = (key) => search(v, key);
      } catch {
        // Not plain JSON: its text is searched.
      }
    }
    const key = KEY_NAMES.find(holds);
    return key === undefined ? [] : [{ app, path, key }];
  });
}

// ---------------------------------------------------------------- apps with a command line

/** What a child gets from the environment. Keys, tokens and everything unknown stay here. */
export function childEnv(env: Record<string, string | undefined>, home: string, more: string[] = []): Record<string, string> {
  const out: Record<string, string> = { HOME: home };
  for (const name of ["PATH", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TERM", ...more]) {
    const v = env[name];
    if (v !== undefined) out[name] = v;
  }
  return out;
}

function run(ctx: AppContext, program: string, args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    // No shell: a space or a quote in the home folder stays part of its argument.
    const child = spawn(program, args, {
      cwd: ctx.home,
      env: childEnv(ctx.env, ctx.home, ["CLAUDE_CONFIG_DIR", "CODEX_HOME"]),
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", () => resolve({ code: null, out, err }));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

async function readCli(ctx: AppContext, app: AppId, cli: string): Promise<Found | "unreadable"> {
  try {
    if (app === "claude-code") {
      const path = claudeFile(ctx);
      if (kindOf(path) === "none") return null;
      const v = JSON.parse(readText(path) ?? "") as { mcpServers?: Record<string, unknown> };
      return toFound(v.mcpServers?.[SERVER_NAME]);
    }
    const r = await run(ctx, cli, ["mcp", "get", SERVER_NAME, "--json"]);
    if (r.code !== 0) return /No MCP server named/i.test(r.err + r.out) ? null : "unreadable";
    const { name: _name, transport, ...rest } = JSON.parse(r.out) as Record<string, unknown>;
    if (rest["enabled"] === true) delete rest["enabled"];
    return toFound({ ...rest, ...(transport as object) });
  } catch {
    return "unreadable";
  }
}

function cliAddArgs(ctx: AppContext, app: AppId): string[] {
  const env = Object.entries(ctx.entry.env).flatMap(([k, v]) => ["--env", `${k}=${v}`]);
  const command = ["--", ctx.entry.command, ...ctx.entry.args];
  // Claude Code reads a name right after --env as one more pair, so the other options stand between them.
  return app === "codex"
    ? ["mcp", "add", SERVER_NAME, ...env, ...command]
    : ["mcp", "add", ...env, "--scope", "user", "--transport", "stdio", SERVER_NAME, ...command];
}
const cliRemoveArgs = (app: AppId) => (app === "codex" ? ["mcp", "remove", SERVER_NAME] : ["mcp", "remove", "--scope", "user", SERVER_NAME]);

async function changeCli(ctx: AppContext, app: AppId, remove: boolean): Promise<AppResult> {
  const cli = cliOf(ctx, app);
  const command = app === "codex" ? "codex" : "claude";
  if (!cli) return { state: "by_hand", why: `The ${command} command was not found.` };
  const now = await readCli(ctx, app, cli);
  if (now === "unreadable") return { state: "failed", why: "Its settings could not be read." };
  if (now === null && remove) return { state: "absent" };
  if (!remove && isCurrent(ctx, now)) return { state: "already" };
  if (now !== null && !isOurs(ctx, now)) return { state: "edited" };
  const settings = app === "codex" ? codexFile(ctx) : claudeFile(ctx);
  if (now === null) {
    const text = kindOf(settings) === "none" ? "" : (readText(settings) ?? "");
    const name = app === "codex" ? otherNameInToml(ctx, text) : otherName(ctx, parseSettings(text)?.value["mcpServers"]);
    if (name !== null) return { state: "other_name", name };
  }
  if (kindOf(settings) !== "none") backUp(ctx, app, settings, readFileSync(settings));
  if (now !== null) {
    await run(ctx, cli, cliRemoveArgs(app));
    if ((await readCli(ctx, app, cli)) !== null) return { state: "failed", why: `The ${command} command did not remove the old entry.` };
    if (remove) return { state: "removed" };
  }
  const r = await run(ctx, cli, cliAddArgs(ctx, app));
  // The answer of the command is not enough: the entry is read back.
  const after = await readCli(ctx, app, cli);
  if (after === "unreadable" || !isCurrent(ctx, after)) {
    return { state: "failed", why: r.code === 0 ? "The new entry was not found afterwards." : `The ${command} command did not add the entry.` };
  }
  return { state: now === null ? "added" : "updated" };
}

// ---------------------------------------------------------------- apps with a JSON file

const BY_HAND = {
  link: "Setup did not change the file, because it is a link.",
  kind: "Setup did not change the file, because it is not a regular file.",
  readOnly: "Setup did not change the file, because it is read-only.",
  json: "Setup did not change the file, because it has comments or is not valid JSON.",
};
const CHANGED = "The file changed at the same time. Run setup again.";

/** The bytes from before setup, when the file is still exactly what setup wrote. undefined: not known. null: there was no file. */
function originalOf(ctx: AppContext, record: FileRecord | undefined, path: string, text: string): string | null | undefined {
  if (!record || record.path !== path || record.wrote !== sha256(text)) return undefined;
  if (record.before === null) return null;
  try {
    const old = readText(join(ctx.backupDir, basename(record.before.copy)));
    return old !== null && sha256(old) === record.before.sha256 ? old : undefined;
  } catch {
    return undefined;
  }
}

function changeJson(ctx: AppContext, spot: JsonSpot, app: AppId, remove: boolean): AppResult {
  const { path, value } = spot;
  const dir = dirname(path);
  const dirKind = kindOf(dir);
  const kind = kindOf(path);
  if (dirKind === "link" || kind === "link") return { state: "by_hand", why: BY_HAND.link };
  if (kind === "none" && remove) return { state: "absent" };
  if (dirKind === "none") mkdirSync(dir, { recursive: true, mode: 0o700 });
  else if (dirKind !== "folder" || kind === "folder" || kind === "other") return { state: "by_hand", why: BY_HAND.kind };
  const st = kind === "file" ? statSync(path) : null;
  try {
    accessSync(dir, constants.W_OK);
    if (st) accessSync(path, constants.R_OK | constants.W_OK);
  } catch {
    return { state: "by_hand", why: BY_HAND.readOnly };
  }
  if (st && (st.mode & 0o222) === 0) return { state: "by_hand", why: BY_HAND.readOnly };
  sweep(dir, basename(path));
  /** Read back from the disk: another program may have written its own version right after. */
  const entryNow = () => (kindOf(path) === "none" ? null : toFound((parseSettings(readText(path) ?? "")?.value["mcpServers"] as Record<string, unknown> | undefined)?.[SERVER_NAME]));
  if (!st) {
    const made = `${JSON.stringify({ mcpServers: { [SERVER_NAME]: value } }, null, 2)}\n`;
    ctx.remember(app, { path, wrote: sha256(made), before: null, madeFolder: dirKind === "none" });
    try {
      writeWhole(path, made, { replace: false, mode: 0o600 });
    } catch (e) {
      if (isErrno(e, "EEXIST")) return { state: "failed", why: CHANGED };
      throw e;
    }
    return isCurrent(ctx, entryNow()) ? { state: "added" } : { state: "failed", why: CHANGED };
  }
  const text = readText(path);
  const parsed = text === null ? null : parseSettings(text);
  // JSON.parse refuses comments too. A file with comments is left to its owner.
  if (text === null || parsed === null) return { state: "by_hand", why: BY_HAND.json };
  const now = toFound((parsed.value["mcpServers"] as Record<string, unknown> | undefined)?.[SERVER_NAME]);
  if (now === null && remove) return { state: "absent" };
  if (!remove && isCurrent(ctx, now)) return { state: "already" };
  if (now !== null && !isOurs(ctx, now)) return { state: "edited" };
  const other = now === null ? otherName(ctx, parsed.value["mcpServers"]) : null;
  if (other !== null) return { state: "other_name", name: other };

  const unchanged = () => kindOf(path) === "file" && readText(path) === text;
  const record = ctx.files[app];
  const original = originalOf(ctx, record, path, text);
  if (remove && original === null) {
    // Setup made this file and nobody wrote to it since.
    backUp(ctx, app, path, text);
    if (!unchanged()) return { state: "failed", why: CHANGED };
    unlinkSync(path);
    if (record?.madeFolder) {
      try {
        rmdirSync(dir);
      } catch {
        // Something else is in it now.
      }
    }
    return { state: "removed" };
  }
  const without = now === null ? text : remove && typeof original === "string" ? original : withoutServer(text);
  const after = remove || without === null ? without : withServer(without, value);
  if (after === null) return { state: "by_hand", why: BY_HAND.json };
  const copy = backUp(ctx, app, path, text);
  if (!remove) {
    // An update keeps what is known about the file from before the first setup.
    const before = now === null ? { copy, sha256: sha256(text) } : original === undefined ? undefined : record?.before;
    ctx.remember(app, before === undefined ? undefined : { path, wrote: sha256(after), before, madeFolder: now !== null && record?.madeFolder === true });
  }
  if (!writeWhole(path, after, { replace: true, mode: st.mode & 0o7777, owner: { uid: st.uid, gid: st.gid }, onlyIf: unchanged })) {
    return { state: "failed", why: CHANGED };
  }
  const found = entryNow();
  if (remove ? found !== null : !isCurrent(ctx, found)) return { state: "failed", why: CHANGED };
  return { state: remove ? "removed" : now === null ? "added" : "updated" };
}

export async function changeApp(ctx: AppContext, app: AppId, remove: boolean): Promise<AppResult> {
  try {
    if (app === "claude-code" || app === "codex") return await changeCli(ctx, app, remove);
    const spot = jsonSpot(ctx, app);
    return spot ? changeJson(ctx, spot, app, remove) : { state: "by_hand", why: `Setup does not edit ${APP_NAMES[app]} settings.` };
  } catch (e) {
    return { state: "failed", why: `The change stopped with an error (${(e as NodeJS.ErrnoException).code ?? "unknown"}).` };
  }
}

// ---------------------------------------------------------------- text to paste

export const shellWord = (s: string) => (/^[\w./:=@-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

/** Where the entry goes, what to paste there, and a hint about a file that has servers already. */
export function byHand(ctx: AppContext, app: AppId | null, remove = false): { where: string; text: string; hint?: string } {
  if (app === "claude-code" || app === "codex") {
    const args = remove ? cliRemoveArgs(app) : cliAddArgs(ctx, app);
    return { where: "Run this in a terminal", text: [app === "codex" ? "codex" : "claude", ...args].map(shellWord).join(" ") };
  }
  const file = {
    vscode: "~/.copilot/mcp-config.json",
    cursor: "~/.cursor/mcp.json",
    "claude-desktop": `~/${desktopFolder(ctx).join("/")}/claude_desktop_config.json (in Claude Desktop: Settings, Developer, Edit Config)`,
    any: "the MCP settings of your app",
  }[app ?? "any"];
  if (remove) return { where: `Delete this entry from ${file}`, text: `"${SERVER_NAME}"` };
  const { command, args, env } = ctx.entry;
  return {
    where: `Add this to ${file}`,
    text: JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: "stdio", command, args, env } } }, null, 2),
    hint: `If the file is not there, create it. If the file already has "mcpServers", add only the "${SERVER_NAME}" part inside it.`,
  };
}
