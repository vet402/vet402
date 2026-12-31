/**
 * Role wallets, per-role caps, machine cap, and stop file. Configuration only (stage B).
 * Not wired into payment. Do not export from the package root index.
 */
import { realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { spendRulesFilePermissionsOk, type SpendRulesFileStat } from "./spend-rules-file.js";

export const ROLES_FILE_VERSION = 1 as const;
export const ROLE_NAME_RE = /^[a-z0-9-]{1,32}$/;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const USD_ATOMIC_SCALE = 1_000_000n;
/** Same ceiling as spend-ledger exact micro-USD comparisons in spend rules. */
const MAX_USD_ATOMIC = BigInt(Number.MAX_SAFE_INTEGER);

export type RolesPaths = {
  root: string;
  rolesFile: string;
  stopFile: string;
  lockFile: string;
};

export function rolesPaths(home: string): RolesPaths {
  const root = join(home, ".vet402");
  return {
    root,
    rolesFile: join(root, "roles.json"),
    stopFile: join(root, "role-stop"),
    lockFile: join(root, "roles.lock"),
  };
}

export type RolesFileFailure =
  | "roles_unreadable"
  | "roles_invalid"
  | "roles_missing"
  | "roles_root_unsafe";

export type LoadedRole = {
  name: string;
  address: string;
  keyFile: string;
  keyInode: { dev: number; ino: number };
  allowHosts: readonly string[];
  maxPerDayAtomic: bigint;
};

export type LoadedRolesState = {
  machineMaxPerDayAtomic: bigint;
  roles: readonly LoadedRole[];
  rolesByName: ReadonlyMap<string, LoadedRole>;
  stopFileReadable: boolean;
  stopFileValid: boolean;
  stopAll: boolean;
  stoppedRoles: ReadonlySet<string>;
};

export type LoadRolesResult =
  | { ok: true; state: LoadedRolesState }
  | { ok: false; code: RolesFileFailure };

const TOP_KEYS = new Set(["version", "machineMaxPerDayUsd", "roles"]);
const ROLE_KEYS = new Set(["name", "address", "keyFile", "allowHosts", "maxPerDayUsd"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIpv4Literal(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function isAsciiHostname(host: string): boolean {
  if (host === "" || host.includes(":")) return false;
  if (isIpv4Literal(host)) return true;
  const labels = host.split(".");
  if (labels.length === 0 || labels.some((label) => label === "")) return false;
  return labels.every((label) => HOST_LABEL.test(label));
}

/** Exact hostname for a role allow list (no wildcards, no trailing dot on input). */
export function isRoleAllowHostValid(entry: string): boolean {
  if (typeof entry !== "string" || entry !== entry.trim()) return false;
  const raw = entry.trim();
  if (raw === "" || raw.endsWith(".")) return false;
  if (raw.includes("@") || raw.includes("/") || raw.includes("*")) return false;
  if (/^https?:\/\//i.test(raw)) return false;
  if (/\s/.test(raw)) return false;
  if (/[^\x00-\x7F]/.test(raw)) return false;
  return isAsciiHostname(raw.toLowerCase());
}

export function normalizeRoleAllowHost(entry: string): string {
  return entry.trim().toLowerCase();
}

/** Human USD cap such as "0.50" to micro-USD integer. Rejects zero, negative, exponent, overflow. */
export function parseHumanUsdToAtomic(raw: string): bigint | null {
  const s = raw.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  if (whole === "0" && (frac === "" || /^0+$/.test(frac))) return null;
  const fracPadded = (frac + "000000").slice(0, 6);
  if (!/^\d+$/.test(whole) || !/^\d{6}$/.test(fracPadded)) return null;
  const w = BigInt(whole);
  const f = BigInt(fracPadded);
  const total = w * USD_ATOMIC_SCALE + f;
  if (total <= 0n || total > MAX_USD_ATOMIC) return null;
  return total;
}

export function formatUsdFromAtomic(micros: bigint): string {
  const neg = micros < 0n;
  const abs = neg ? -micros : micros;
  const whole = abs / USD_ATOMIC_SCALE;
  const frac = (abs % USD_ATOMIC_SCALE).toString().padStart(6, "0").replace(/0+$/, "");
  const core = frac === "" ? whole.toString() : `${whole}.${frac}`;
  return neg ? `-${core}` : core;
}

function parentDirPermissionsOk(mode: number): boolean {
  return (mode & 0o022) === 0;
}

async function filePermissionsOk(path: string, uid: number): Promise<boolean> {
  const { open, lstat } = await import("node:fs/promises");
  const { constants } = await import("node:fs");
  const { dirname } = await import("node:path");
  const listed = await lstat(path);
  if (listed.isSymbolicLink() || !listed.isFile()) return false;
  const target = await realpath(path);
  const parentPath = await realpath(dirname(target));
  const parentStat = await lstat(parentPath);
  if (!parentDirPermissionsOk(parentStat.mode)) return false;
  const pre = await lstat(target);
  if (!pre.isFile()) return false;
  const handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    const mode = stat.mode & 0o7777;
    if (mode !== 0o600 && mode !== 0o400) return false;
    const facts: SpendRulesFileStat = { mode: stat.mode, uid: stat.uid, isFile: stat.isFile() };
    return spendRulesFilePermissionsOk(facts, uid);
  } finally {
    await handle.close();
  }
}

async function keyFileIdentity(path: string, uid: number): Promise<{ dev: number; ino: number } | null> {
  const { open, lstat } = await import("node:fs/promises");
  const { constants } = await import("node:fs");
  try {
    const target = await realpath(path);
    if (!isAbsolute(target)) return null;
    const pre = await lstat(target);
    if (!pre.isFile()) return null;
    const { dirname } = await import("node:path");
    const parentStat = await lstat(dirname(target));
    if (!parentStat.isDirectory()) return null;
    if ((parentStat.mode & 0o022) !== 0) return null;
    if (parentStat.uid !== uid && parentStat.uid !== 0) return null;
    const mode = pre.mode & 0o7777;
    if (mode !== 0o600 && mode !== 0o400) return null;
    if (pre.uid !== uid && pre.uid !== 0) return null;
    const handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) return null;
      return { dev: stat.dev, ino: stat.ino };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export function parseRolesFileJson(parsed: unknown): {
  machineMaxPerDayAtomic: bigint;
  roles: {
    name: string;
    address: string;
    keyFile: string;
    allowHosts: string[];
    maxPerDayAtomic: bigint;
  }[];
} | null {
  if (!isPlainObject(parsed)) return null;
  for (const key of Object.keys(parsed)) {
    if (!TOP_KEYS.has(key)) return null;
  }
  if (parsed.version !== ROLES_FILE_VERSION) return null;
  if (typeof parsed.machineMaxPerDayUsd !== "string") return null;
  const machineMaxPerDayAtomic = parseHumanUsdToAtomic(parsed.machineMaxPerDayUsd);
  if (machineMaxPerDayAtomic === null) return null;
  if (!Array.isArray(parsed.roles)) return null;
  const roles: {
    name: string;
    address: string;
    keyFile: string;
    allowHosts: string[];
    maxPerDayAtomic: bigint;
  }[] = [];
  const names = new Set<string>();
  const addresses = new Set<string>();
  for (const row of parsed.roles) {
    if (!isPlainObject(row)) return null;
    for (const key of Object.keys(row)) {
      if (!ROLE_KEYS.has(key)) return null;
    }
    if (typeof row.name !== "string" || !ROLE_NAME_RE.test(row.name)) return null;
    if (names.has(row.name)) return null;
    names.add(row.name);
    if (typeof row.address !== "string" || !ADDRESS_RE.test(row.address)) return null;
    const address = row.address.toLowerCase();
    if (addresses.has(address)) return null;
    addresses.add(address);
    if (typeof row.keyFile !== "string" || !isAbsolute(row.keyFile)) return null;
    if (!Array.isArray(row.allowHosts) || row.allowHosts.length === 0) return null;
    const allowHosts: string[] = [];
    for (const h of row.allowHosts) {
      if (typeof h !== "string" || !isRoleAllowHostValid(h)) return null;
      const norm = normalizeRoleAllowHost(h);
      if (allowHosts.includes(norm)) return null;
      allowHosts.push(norm);
    }
    if (typeof row.maxPerDayUsd !== "string") return null;
    const maxPerDayAtomic = parseHumanUsdToAtomic(row.maxPerDayUsd);
    if (maxPerDayAtomic === null) return null;
    roles.push({ name: row.name, address, keyFile: row.keyFile, allowHosts, maxPerDayAtomic });
  }
  let sum = 0n;
  for (const r of roles) {
    sum += r.maxPerDayAtomic;
    if (sum > machineMaxPerDayAtomic) return null;
  }
  return { machineMaxPerDayAtomic, roles };
}

export type ParseStopFileResult =
  | { ok: true; stopAll: boolean; stoppedRoles: ReadonlySet<string> }
  | { ok: false };

/** Plain-text stop file: each line is a role name or `*`. Empty or unknown lines invalidate the file. */
export function parseRoleStopText(text: string): ParseStopFileResult {
  const stopped = new Set<string>();
  let stopAll = false;
  if (text.length > 0 && !text.endsWith("\n")) {
    return { ok: false };
  }
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    if (line === "") return { ok: false };
    if (line.includes("\r")) return { ok: false };
    if (line === "*") {
      stopAll = true;
      continue;
    }
    if (!ROLE_NAME_RE.test(line)) return { ok: false };
    stopped.add(line);
  }
  return { ok: true, stopAll, stoppedRoles: stopped };
}

async function readStopFile(path: string): Promise<
  | { readable: true; parsed: ParseStopFileResult }
  | { readable: false }
> {
  const { open } = await import("node:fs/promises");
  const { constants } = await import("node:fs");
  const uid = process.getuid?.() ?? 0;
  try {
    const ok = await filePermissionsOk(path, uid);
    if (!ok) return { readable: false };
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const text = await handle.readFile("utf8");
      return { readable: true, parsed: parseRoleStopText(text) };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as { code?: string })?.code === "ENOENT") {
      return { readable: true, parsed: { ok: true, stopAll: false, stoppedRoles: new Set() } };
    }
    return { readable: false };
  }
}

export async function loadRoles(paths: RolesPaths): Promise<LoadRolesResult> {
  const { lstat, open } = await import("node:fs/promises");
  const { constants } = await import("node:fs");
  const uid = process.getuid?.() ?? 0;
  try {
    const rootStat = await lstat(paths.root);
    if (!rootStat.isDirectory()) return { ok: false, code: "roles_root_unsafe" };
    if ((rootStat.mode & 0o022) !== 0) return { ok: false, code: "roles_root_unsafe" };
    if (rootStat.uid !== uid && rootStat.uid !== 0) return { ok: false, code: "roles_root_unsafe" };
  } catch (error) {
    if ((error as { code?: string })?.code === "ENOENT") {
      // No folder yet: missing roles file.
    } else {
      return { ok: false, code: "roles_unreadable" };
    }
  }
  let parsedJson: unknown;
  try {
    const rolesListed = await lstat(paths.rolesFile);
    if (rolesListed.isSymbolicLink() || !rolesListed.isFile()) {
      return { ok: false, code: "roles_invalid" };
    }
    const rolesReal = await realpath(paths.rolesFile).catch((e: { code?: string }) => {
      if (e?.code === "ENOENT") throw e;
      throw new Error("unreadable");
    });
    const okPerm = await filePermissionsOk(rolesReal, uid);
    if (!okPerm) return { ok: false, code: "roles_invalid" };
    const handle = await open(rolesReal, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const text = await handle.readFile("utf8");
      parsedJson = JSON.parse(text);
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === "ENOENT") return { ok: false, code: "roles_missing" };
    return { ok: false, code: "roles_unreadable" };
  }
  const parsed = parseRolesFileJson(parsedJson);
  if (parsed === null) return { ok: false, code: "roles_invalid" };
  const loadedRoles: LoadedRole[] = [];
  const inodes = new Set<string>();
  for (const row of parsed.roles) {
    const id = await keyFileIdentity(row.keyFile, uid);
    if (id === null) return { ok: false, code: "roles_invalid" };
    const inodeKey = `${id.dev}:${id.ino}`;
    if (inodes.has(inodeKey)) return { ok: false, code: "roles_invalid" };
    inodes.add(inodeKey);
    loadedRoles.push({
      name: row.name,
      address: row.address,
      keyFile: row.keyFile,
      keyInode: id,
      allowHosts: row.allowHosts,
      maxPerDayAtomic: row.maxPerDayAtomic,
    });
  }
  const stopRead = await readStopFile(paths.stopFile);
  const stopFileReadable = stopRead.readable;
  let stopFileValid = stopRead.readable && stopRead.parsed.ok;
  let stopAll = false;
  let stoppedRoles = new Set<string>();
  if (stopFileReadable && stopRead.parsed.ok) {
    const known = new Set(loadedRoles.map((r) => r.name));
    for (const n of stopRead.parsed.stoppedRoles) {
      if (!known.has(n)) {
        stopFileValid = false;
        break;
      }
    }
    if (stopFileValid) {
      stopAll = stopRead.parsed.stopAll;
      stoppedRoles = new Set(stopRead.parsed.stoppedRoles);
    }
  }
  if (!stopFileReadable || !stopFileValid) {
    stopAll = true;
    stoppedRoles = new Set();
  }
  const rolesByName = new Map(loadedRoles.map((r) => [r.name, r]));
  return {
    ok: true,
    state: {
      machineMaxPerDayAtomic: parsed.machineMaxPerDayAtomic,
      roles: loadedRoles,
      rolesByName,
      stopFileReadable,
      stopFileValid,
      stopAll,
      stoppedRoles,
    },
  };
}

/**
 * Returns a problem code when spending should not proceed, or null when within caps and not stopped.
 * spentTodayRoleAtomic and spentTodayMachineAtomic are the sums already spent on the UTC day utcDayId(nowMs).
 * This function does not read a ledger. Filtering rows to that day is the caller's job.
 */
export function rolePolicyProblem(
  loaded: LoadRolesResult,
  role: string,
  host: string,
  amountAtomic: bigint,
  spentTodayRoleAtomic: bigint,
  spentTodayMachineAtomic: bigint,
  nowMs: number,
): string | null {
  if (!Number.isFinite(nowMs)) return "day_invalid";
  const day = utcDayId(nowMs);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "day_invalid";
  if (!loaded.ok) return loaded.code;
  const { state } = loaded;
  if (!state.stopFileReadable || !state.stopFileValid) return "roles_stopped";
  if (state.stopAll || state.stoppedRoles.has(role)) return "role_stopped";
  if (!ROLE_NAME_RE.test(role)) return "role_unknown";
  const r = state.rolesByName.get(role);
  if (!r) return "role_unknown";
  if (typeof host !== "string" || !isRoleAllowHostValid(host)) return "host_not_allowed";
  const hostNorm = normalizeRoleAllowHost(host);
  if (!r.allowHosts.includes(hostNorm)) return "host_not_allowed";
  if (typeof amountAtomic !== "bigint" || amountAtomic <= 0n) return "amount_invalid";
  if (spentTodayRoleAtomic < 0n || spentTodayMachineAtomic < 0n) return "spent_invalid";
  if (spentTodayRoleAtomic + amountAtomic > r.maxPerDayAtomic) return "role_max_per_day";
  if (spentTodayMachineAtomic + amountAtomic > state.machineMaxPerDayAtomic) return "machine_max_per_day";
  return null;
}

export function utcDayId(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** @internal tests */
export async function assertKeyFileUsable(path: string, uid: number): Promise<boolean> {
  return (await keyFileIdentity(path, uid)) !== null;
}