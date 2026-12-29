// The AI apps that `vet402 setup` can register the wallet server in.
// How each app takes a local (stdio) server, read in its own documentation on 2026-12-29:
//   Claude Code     https://code.claude.com/docs/en/mcp        claude mcp add --env K=V --scope user --transport stdio <name> -- <command>
//   Codex           https://learn.chatgpt.com/docs/extend/mcp  codex mcp add <name> --env K=V -- <command>
//   Cursor          https://cursor.com/docs/mcp                ~/.cursor/mcp.json
//   Claude Desktop  https://modelcontextprotocol.io/docs/develop/connect-local-servers   claude_desktop_config.json
//   VS Code         https://code.visualstudio.com/docs/copilot/reference/mcp-configuration   ~/.copilot/mcp-config.json
// An app with a command line is asked to add the server itself. For the others one entry is added to the JSON file,
// and a file that cannot be edited without a risk is left alone and the text to paste is printed.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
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
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

export const SERVER_NAME = "vet402-wallet";
/** The server is started at fixed versions. A newer server arrives when the user runs a newer setup. */
export const MCP_SERVER_VERSION = "0.6.0";
export const VIEM_VERSION = "2.58.13";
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
};
export type AppResult =
  | { state: "added" | "updated" | "already" | "removed" | "absent" | "edited" }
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

/** The command an app runs: npx by its absolute path, fixed versions, and the places of the files. No key and no words. */
export function serverEntry(
  paths: { keyFile: string; rulesFile: string; spendDir: string },
  env: Record<string, string | undefined>,
  execPath = process.execPath,
): ServerEntry | null {
  // npx puts its own cache folders on the PATH, and fnm makes a folder for each shell. Both go away.
  const passing = /[\\/](?:node_modules|_npx|fnm_multishells)(?:[\\/]|$)/;
  const search = [env["PATH"] ?? "", dirname(execPath)].join(delimiter);
  const npx = findProgram("npx", search, passing);
  if (!npx) return null;
  const node = findProgram("node", [dirname(npx), search].join(delimiter), passing) ?? execPath;
  return {
    command: npx,
    args: ["-y", "-p", `viem@${VIEM_VERSION}`, "-p", `@vet402/mcp-server@${MCP_SERVER_VERSION}`, "vet402-mcp"],
    env: {
      VET402_WALLET_FILE: paths.keyFile,
      VET402_SPEND_RULES: paths.rulesFile,
      VET402_SPEND_DIR: paths.spendDir,
      PATH: [...new Set([dirname(node), dirname(npx), "/usr/local/bin", "/usr/bin", "/bin"])].join(":"),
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

/** A complete temporary file, then one step into place: a crash leaves the old file or the new one. */
export function writeWhole(path: string, data: string | Buffer, how: { replace: boolean; mode: number; owner?: { uid: number; gid: number } }): void {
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
    // A link fails when the name is taken, so a file made in the meantime is kept.
    if (how.replace) renameSync(tmp, path);
    else linkSync(tmp, path);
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

function backUp(ctx: AppContext, app: AppId, path: string): void {
  if (kindOf(path) === "none") return;
  mkdirSync(ctx.backupDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const name = `${stamp}-${randomBytes(3).toString("hex")}-${app}-${basename(path).replace(/^\./, "")}`;
  writeWhole(join(ctx.backupDir, name), readFileSync(path), { replace: false, mode: 0o600 });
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

type JsonSpot = { path: string; value: Record<string, unknown> };
function jsonSpot(ctx: AppContext, app: AppId): JsonSpot | null {
  const { command, args, env } = ctx.entry;
  if (app === "cursor") return { path: join(ctx.home, ".cursor", "mcp.json"), value: { type: "stdio", command, args, env } };
  if (app === "claude-desktop" && ctx.platform === "darwin") {
    return { path: join(ctx.home, "Library", "Application Support", "Claude", "claude_desktop_config.json"), value: { command, args, env } };
  }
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
  const desktop = ctx.platform === "darwin" ? ["Library", "Application Support", "Claude"] : [".config", "Claude"];
  const there: Record<AppId, boolean> = {
    "claude-code": cliOf(ctx, "claude-code") !== null,
    codex: cliOf(ctx, "codex") !== null,
    cursor: isFolder(join(ctx.home, ".cursor")),
    "claude-desktop": isFolder(join(ctx.home, ...desktop)),
    vscode: false, // It keeps servers in more than one place, so it is served on request: --app vscode
  };
  return APP_IDS.filter((id) => there[id]);
}

/** Only the text of the settings is read here, so this is allowed before the user agrees. No app is started. */
export function peek(ctx: AppContext, app: AppId): "there" | "not_there" | "by_hand" {
  const path = app === "codex" ? codexFile(ctx) : app === "claude-code" ? claudeFile(ctx) : jsonSpot(ctx, app)?.path;
  if (path === undefined) return "by_hand";
  const text = kindOf(path) === "none" ? "" : (readText(path) ?? "");
  const there =
    app === "codex"
      ? /^\s*\[\s*mcp_servers\s*\.\s*["']?vet402-wallet["']?\s*[\].]/m.test(text)
      : parseSettings(text)?.servers?.members.some((m) => m.key === SERVER_NAME);
  if (there) return "there";
  return (app === "codex" || app === "claude-code") && cliOf(ctx, app) === null ? "by_hand" : "not_there";
}

/** Does an app already start a server with a payer key in its settings? The value is not read out. */
export function hasKeyInSettings(ctx: AppContext): boolean {
  const named = (server: unknown) => isObject(server) && isObject(server["env"]) && KEY_NAMES.some((n) => n in (server["env"] as object));
  const search = (v: unknown): boolean =>
    isObject(v) &&
    ((isObject(v["mcpServers"]) && Object.values(v["mcpServers"]).some(named)) ||
      (isObject(v["projects"]) && Object.values(v["projects"]).some(search)));
  for (const path of [claudeFile(ctx), jsonSpot(ctx, "cursor")?.path, jsonSpot(ctx, "claude-desktop")?.path]) {
    if (path === undefined || kindOf(path) === "none") continue;
    const text = readText(path) ?? "";
    try {
      if (search(JSON.parse(text))) return true;
    } catch {
      if (KEY_NAMES.some((n) => text.includes(n))) return true;
    }
  }
  const toml = codexFile(ctx);
  if (kindOf(toml) === "none") return false;
  const lines = (readText(toml) ?? "").split("\n").filter((l) => !l.trimStart().startsWith("#"));
  return lines.some((l) => KEY_NAMES.some((n) => l.includes(n)));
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
  if (!cli) return { state: "by_hand", why: `the ${command} command was not found` };
  const now = await readCli(ctx, app, cli);
  if (now === "unreadable") return { state: "failed", why: "its settings could not be read" };
  if (now === null && remove) return { state: "absent" };
  if (!remove && isCurrent(ctx, now)) return { state: "already" };
  if (now !== null && !isOurs(ctx, now)) return { state: "edited" };
  backUp(ctx, app, app === "codex" ? codexFile(ctx) : claudeFile(ctx));
  if (now !== null) {
    await run(ctx, cli, cliRemoveArgs(app));
    if ((await readCli(ctx, app, cli)) !== null) return { state: "failed", why: `${command} did not remove the old entry` };
    if (remove) return { state: "removed" };
  }
  const r = await run(ctx, cli, cliAddArgs(ctx, app));
  // The answer of the command is not enough: the entry is read back.
  const after = await readCli(ctx, app, cli);
  if (after === "unreadable" || !isCurrent(ctx, after)) {
    return { state: "failed", why: r.code === 0 ? "the new entry was not found afterwards" : `${command} did not add the entry` };
  }
  return { state: now === null ? "added" : "updated" };
}

// ---------------------------------------------------------------- apps with a JSON file

function changeJson(ctx: AppContext, spot: JsonSpot, app: AppId, remove: boolean): AppResult {
  const { path, value } = spot;
  const dir = dirname(path);
  const dirKind = kindOf(dir);
  const kind = kindOf(path);
  if (dirKind === "link" || kind === "link") return { state: "by_hand", why: "it is a link" };
  if (kind === "none" && remove) return { state: "absent" };
  if (dirKind === "none") mkdirSync(dir, { recursive: true, mode: 0o700 });
  else if (dirKind !== "folder" || kind === "folder" || kind === "other") return { state: "by_hand", why: "it is not a regular file" };
  const st = kind === "file" ? statSync(path) : null;
  try {
    accessSync(dir, constants.W_OK);
    if (st) accessSync(path, constants.R_OK | constants.W_OK);
  } catch {
    return { state: "by_hand", why: "it is read-only" };
  }
  if (st && (st.mode & 0o222) === 0) return { state: "by_hand", why: "it is read-only" };
  sweep(dir, basename(path));
  if (!st) {
    try {
      writeWhole(path, `${JSON.stringify({ mcpServers: { [SERVER_NAME]: value } }, null, 2)}\n`, { replace: false, mode: 0o600 });
      return { state: "added" };
    } catch (e) {
      if (isErrno(e, "EEXIST")) return { state: "failed", why: "it changed at the same time" };
      throw e;
    }
  }
  const text = readText(path);
  const parsed = text === null ? null : parseSettings(text);
  // JSON.parse refuses comments too. A file with comments is left to its owner.
  if (text === null || parsed === null) return { state: "by_hand", why: "it is not plain JSON" };
  const now = toFound((parsed.value["mcpServers"] as Record<string, unknown> | undefined)?.[SERVER_NAME]);
  if (now === null && remove) return { state: "absent" };
  if (!remove && isCurrent(ctx, now)) return { state: "already" };
  if (now !== null && !isOurs(ctx, now)) return { state: "edited" };
  const without = now === null ? text : withoutServer(text);
  const after = remove || without === null ? without : withServer(without, value);
  if (after === null) return { state: "by_hand", why: "it is not plain JSON" };
  backUp(ctx, app, path);
  if (readText(path) !== text) return { state: "failed", why: "it changed at the same time" };
  writeWhole(path, after, { replace: true, mode: st.mode & 0o7777, owner: { uid: st.uid, gid: st.gid } });
  return { state: remove ? "removed" : now === null ? "added" : "updated" };
}

export async function changeApp(ctx: AppContext, app: AppId, remove: boolean): Promise<AppResult> {
  try {
    if (app === "claude-code" || app === "codex") return await changeCli(ctx, app, remove);
    const spot = jsonSpot(ctx, app);
    return spot ? changeJson(ctx, spot, app, remove) : { state: "by_hand", why: "setup does not write its settings" };
  } catch (e) {
    return { state: "failed", why: (e as NodeJS.ErrnoException).code ?? "an unknown error" };
  }
}

// ---------------------------------------------------------------- text to paste

export const shellWord = (s: string) => (/^[\w./:=@-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

/** Where the entry goes and what to paste there. */
export function byHand(ctx: AppContext, app: AppId | null, remove = false): { where: string; text: string } {
  if (app === "claude-code" || app === "codex") {
    const args = remove ? cliRemoveArgs(app) : cliAddArgs(ctx, app);
    return { where: "Run this in a terminal", text: [app === "codex" ? "codex" : "claude", ...args].map(shellWord).join(" ") };
  }
  const file = {
    vscode: "~/.copilot/mcp-config.json",
    cursor: "~/.cursor/mcp.json",
    "claude-desktop": "claude_desktop_config.json (in Claude Desktop: Settings, Developer, Edit Config)",
    any: "the MCP settings of your app",
  }[app ?? "any"];
  if (remove) return { where: `Delete this entry from ${file}`, text: `"${SERVER_NAME}"` };
  const { command, args, env } = ctx.entry;
  return { where: `Add this to ${file}`, text: JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: "stdio", command, args, env } } }, null, 2) };
}
