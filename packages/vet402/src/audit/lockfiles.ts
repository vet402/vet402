// Reads the x402 packages and their exact versions out of a lockfile. Text in, data out: nothing is installed or run.
// A lockfile is written by someone else, so a shape this file does not know is an error and never an empty answer.
import { runSteps } from "./scan-file.js";

export type SdkEcosystem = "npm" | "PyPI";

export type SdkPackage = { name: string; ecosystem: SdkEcosystem; version: string };

/** x402 packages the lockfile names without a release number that can be compared (workspace, git or file source, or a version of another form). */
export type SdkNotPublished = { name: string; ecosystem: SdkEcosystem };

export type LockfileRead = {
  packages: SdkPackage[];
  notPublished: SdkNotPublished[];
  /** x402 entries past MAX_SDK_VERSIONS. They are counted and left out. */
  leftOut: number;
};

/** Distinct x402 package versions kept from one lockfile. Real projects have fewer than 20. */
export const MAX_SDK_VERSIONS = 200;

export class LockfileUnreadable extends Error {
  constructor(readonly file: string) {
    super(`lockfile_unreadable: ${file}`);
    this.name = "LockfileUnreadable";
  }
}

/** True when at least one entry was read, or the file plainly says it has none. Anything else is a shape this file does not know. */
type Parser = (text: string, out: Collector) => Generator<void, boolean, void>;

/** A line of a real lockfile is far shorter. A longer one makes the file a shape this reader does not know. */
const MAX_LOCKFILE_LINE_CHARS = 20_000;

/** One line at a time, with a pause every 100 lines, so a large file is never held twice or read in one go. */
function* eachLine(text: string, read: (line: string) => void): Generator<void, boolean, void> {
  for (let at = 0, n = 1; at <= text.length; n++) {
    const next = text.indexOf("\n", at);
    const end = next === -1 ? text.length : next;
    if (end - at > MAX_LOCKFILE_LINE_CHARS) return false;
    read(text.slice(at, end > at && text[end - 1] === "\r" ? end - 1 : end));
    if (n % 100 === 0) yield;
    at = end + 1;
  }
  return true;
}

/** Entries of an object read from JSON, with a pause every 200. */
function* eachEntry(record: Record<string, unknown>, read: (key: string, value: unknown) => void): Generator<void, void, void> {
  let n = 0;
  for (const key of Object.keys(record)) {
    if (++n % 200 === 0) yield;
    read(key, record[key]);
  }
}

const PARSERS: Record<string, { ecosystem: SdkEcosystem; parse: Parser }> = {
  "package-lock.json": { ecosystem: "npm", parse: parseNpm },
  "npm-shrinkwrap.json": { ecosystem: "npm", parse: parseNpm },
  "pnpm-lock.yaml": { ecosystem: "npm", parse: parsePnpm },
  "yarn.lock": { ecosystem: "npm", parse: parseYarn },
  "bun.lock": { ecosystem: "npm", parse: parseBun },
  "poetry.lock": { ecosystem: "PyPI", parse: parsePythonToml },
  "uv.lock": { ecosystem: "PyPI", parse: parsePythonToml },
  "pdm.lock": { ecosystem: "PyPI", parse: parsePythonToml },
  "Pipfile.lock": { ecosystem: "PyPI", parse: parsePipfile },
};

/** Lockfiles that can pin an x402 SDK in a format or language not read here. */
const UNREAD_LOCKFILES: ReadonlySet<string> = new Set(["bun.lockb", "go.sum", "Cargo.lock", "Gemfile.lock", "composer.lock", "gradle.lockfile"]);

export function lockfileKind(baseName: string): "readable" | "unread_format" | null {
  if (Object.hasOwn(PARSERS, baseName)) return "readable";
  return UNREAD_LOCKFILES.has(baseName) ? "unread_format" : null;
}

/** x402, @x402/core, x402-next, @coinbase/x402, fastapi-x402. "vet402" and "nox402x" do not count. */
export function isX402PackageName(name: string): boolean {
  return name.toLowerCase().split(/[/@\-_.]+/).includes("x402");
}

const NAME = /^(?:@[A-Za-z0-9._-]{1,100}\/)?[A-Za-z0-9._-]{1,120}$/;
/** semver.org form, and PEP 440 form. */
const VERSION: Record<SdkEcosystem, RegExp> = {
  npm: /^v?\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z.-]+)?$/,
  PyPI: /^v?(?:\d{1,4}!)?\d{1,9}(?:\.\d{1,9})*(?:[-_.]?(?:a|b|c|rc|alpha|beta|pre|preview)[-_.]?\d{0,9})?(?:-\d{1,9}|[-_.]?(?:post|rev|r)[-_.]?\d{0,9})?(?:[-_.]?dev[-_.]?\d{0,9})?(?:\+[a-z0-9]+(?:[-_.][a-z0-9]+)*)?$/i,
};
const MAX_VERSION_CHARS = 100;

class Collector {
  private readonly packages = new Map<string, SdkPackage>();
  private readonly notPublished = new Map<string, SdkNotPublished>();
  private leftOut = 0;
  constructor(private readonly ecosystem: SdkEcosystem) {}
  private put<T>(into: Map<string, T>, key: string, value: T): void {
    if (into.has(key)) return;
    if (into.size >= MAX_SDK_VERSIONS) this.leftOut++;
    else into.set(key, value);
  }
  /** version null: the lockfile points at a workspace, git, file or URL source. */
  add(rawName: string, version: string | null): void {
    if (!isX402PackageName(rawName) || !NAME.test(rawName)) return;
    const name = this.ecosystem === "PyPI" ? rawName.toLowerCase().replace(/[-_.]+/g, "-") : rawName;
    if (version === null || version.length > MAX_VERSION_CHARS || !VERSION[this.ecosystem].test(version)) {
      this.put(this.notPublished, name, { name, ecosystem: this.ecosystem });
      return;
    }
    this.put(this.packages, `${name}@${version}`, { name, ecosystem: this.ecosystem, version });
  }
  read(): LockfileRead {
    return { packages: [...this.packages.values()], notPublished: [...this.notPublished.values()], leftOut: this.leftOut };
  }
}

export function parseLockfile(baseName: string, text: string): LockfileRead {
  return runSteps(parseLockfileSteps(baseName, text));
}

/** The same work in small steps. JSON.parse is the one long step, and its length follows the size of the file. */
export function* parseLockfileSteps(baseName: string, text: string): Generator<void, LockfileRead, void> {
  const spec = Object.hasOwn(PARSERS, baseName) ? PARSERS[baseName] : undefined;
  if (!spec) throw new LockfileUnreadable(baseName);
  const out = new Collector(spec.ecosystem);
  let known = false;
  try {
    known = yield* spec.parse(text, out);
  } catch (error) {
    if (error instanceof SyntaxError) throw new LockfileUnreadable(baseName);
    throw error;
  }
  if (!known) throw new LockfileUnreadable(baseName);
  return out.read();
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

// ---- npm ----

function npmPublished(entry: Record<string, unknown>): string | null {
  const resolved = str(entry.resolved);
  if (entry.link === true) return null;
  // Registries name their downloads differently (GitHub Packages has no .tgz), so any web address counts.
  if (resolved !== null && !/^https?:\/\//.test(resolved)) return null;
  // A tarball straight from a git host is a build of some commit and carries no published release.
  if (resolved !== null && /^https?:\/\/(?:codeload\.|www\.)?(?:github|gitlab|bitbucket)\./.test(resolved)) return null;
  return str(entry.version);
}

function* parseNpm(text: string, out: Collector): Generator<void, boolean, void> {
  const doc: unknown = JSON.parse(text);
  yield;
  if (!isRecord(doc)) return false;
  if ("packages" in doc) {
    if (!isRecord(doc.packages)) return false;
    let read = 0;
    yield* eachEntry(doc.packages, (key, entry) => {
      if (!isRecord(entry)) return;
      read++;
      if (key === "") return;
      const at = key.lastIndexOf("node_modules/");
      const name = str(entry.name) ?? (at === -1 ? null : key.slice(at + "node_modules/".length));
      if (name !== null) out.add(name, at === -1 ? null : npmPublished(entry));
    });
    return read > 0;
  }
  if (!isRecord(doc.dependencies)) return false;
  let read = 0;
  const stack: Record<string, unknown>[] = [doc.dependencies];
  while (stack.length > 0) {
    if (stack.length % 100 === 0) yield;
    yield* eachEntry(stack.pop()!, (name, entry) => {
      if (!isRecord(entry)) return;
      read++;
      const version = str(entry.version);
      const alias = version?.match(/^npm:(.+)@([^@]+)$/);
      if (alias) out.add(alias[1], alias[2]);
      else out.add(name, npmPublished(entry));
      if (isRecord(entry.dependencies)) stack.push(entry.dependencies);
    });
  }
  return read > 0;
}

// ---- pnpm ----

function* parsePnpm(text: string, out: Collector): Generator<void, boolean, void> {
  if (!/^lockfileVersion:/m.test(text)) return false;
  let section = "";
  let dependency = "";
  let read = 0;
  let hasPackages = false;
  let hasImporters = false;
  const known = yield* eachLine(text, (line) => {
    const top = line.match(/^([A-Za-z]+):/);
    if (top) {
      section = top[1];
      hasPackages ||= section === "packages" && !/^packages:\s*\{\s*\}/.test(line);
      hasImporters ||= section === "importers";
      return;
    }
    if (section === "packages" || section === "snapshots") {
      const key = line.match(/^ {2}(?:'([^']+)'|"([^"]+)"|([^\s'"][^\s]*)):(?:\s|$)/);
      if (!key) return;
      const id = (key[1] ?? key[2] ?? key[3]).replace(/^\//, "").replace(/\(.*$/, "");
      const v6 = id.match(/^((?:@[^/@]+\/)?[^/@]+)@(.+)$/);
      const v5 = v6 ? null : id.match(/^((?:@[^/]+\/)?[^/]+)\/(\d[^_/]*)/);
      const hit = v6 ?? v5;
      if (!hit) return;
      read++;
      out.add(hit[1], hit[2]);
      return;
    }
    // importers: a workspace, git or file source shows as a version that is a link and has no packages entry.
    const name = line.match(/^\s+(?:'([^']+)'|"([^"]+)"|([^\s'":]+)):\s*(\S.*)?$/);
    if (!name) return;
    const key = name[1] ?? name[2] ?? name[3];
    const value = name[4] ?? "";
    if (key === "version" && dependency !== "" && /^['"]?(?:link|file):/.test(value)) out.add(dependency, null);
    else if (value === "") dependency = key;
    else if (/^['"]?(?:link|file):/.test(value)) out.add(key, null);
  });
  return known && (read > 0 || (hasImporters && !hasPackages));
}

// ---- yarn (v1 and berry) ----

function* parseYarn(text: string, out: Collector): Generator<void, boolean, void> {
  if (!/^# yarn lockfile v1/m.test(text) && !/^__metadata:/m.test(text)) return false;
  let name: string | null = null;
  let version: string | null = null;
  let resolution: string | null = null;
  let resolved: string | null = null;
  let read = 0;
  const flush = () => {
    if (name === null) return;
    if (resolution !== null || version !== null) read++;
    if (resolution !== null) {
      const berry = resolution.match(/^((?:@[^/@]+\/)?[^/@]+)@(.+)$/);
      if (berry) out.add(berry[1], berry[2].startsWith("npm:") ? berry[2].slice(4).replace(/::.*$/, "") : null);
      return;
    }
    out.add(name, version === null || resolved === null ? version : npmPublished({ version, resolved }));
  };
  const known = yield* eachLine(text, (line) => {
    if (/^\S/.test(line) && line.endsWith(":") && !line.startsWith("#")) {
      flush();
      version = resolution = resolved = null;
      const spec = line.slice(0, -1).split(",")[0].trim().replace(/^"|"$/g, "");
      const m = spec.match(/^((?:@[^/@]+\/)?[^/@]+)@(?:npm:((?:@[^/@]+\/)?[^/@\d^~*<>=][^/@]*)@)?/);
      name = m ? (m[2] ?? m[1]) : null;
      return;
    }
    const field = line.match(/^ {2}(version|resolution|resolved):? "?([^"\s]+)"?/);
    if (!field) return;
    if (field[1] === "version") version = field[2];
    else if (field[1] === "resolution") resolution = field[2];
    else resolved = field[2];
  });
  flush();
  return known && read > 0;
}

// ---- bun (text lockfile) ----

function* parseBun(text: string, out: Collector): Generator<void, boolean, void> {
  if (!/"lockfileVersion"\s*:/.test(text)) return false;
  let read = 0;
  const known = yield* eachLine(text, (line) => {
    const m = line.match(/^\s*"[^"]{1,300}":\s*\["((?:@[^/@"]+\/)?[^/@"]+)@([^"]+)"/);
    if (!m) return;
    read++;
    out.add(m[1], m[2]);
  });
  return known && (read > 0 || /"packages"\s*:\s*\{\s*\}/.test(text));
}

// ---- Python ----

function* parsePythonToml(text: string, out: Collector): Generator<void, boolean, void> {
  const heading = /^\[\[package\]\][ \t]*$/gm;
  let at = heading.exec(text);
  if (at === null) return /^package = \[\]/m.test(text);
  for (let next: RegExpExecArray | null; at !== null; at = next) {
    yield;
    next = heading.exec(text);
    const block = text.slice(at.index + at[0].length, next?.index);
    const head = block.split(/^\[/m)[0];
    const name = head.match(/^name = "([^"]+)"/m)?.[1];
    if (!name) return false;
    const version = head.match(/^version = "([^"]+)"/m)?.[1] ?? null;
    // uv: source = { registry = "..." }. poetry: a [package.source] table of type git, directory, file, url or legacy.
    // pdm: git, path or url beside the name.
    const uvSource = head.match(/^source = \{ ([a-z]+) =/m)?.[1];
    const poetrySource = block.match(/^\[package\.source\]\s*\ntype = "([^"]+)"/m)?.[1];
    const pdmSource = /^(?:git|path|url) = "/m.test(head);
    const local = (uvSource !== undefined && uvSource !== "registry") || (poetrySource !== undefined && poetrySource !== "legacy") || pdmSource;
    out.add(name, local ? null : version);
  }
  return true;
}

function* parsePipfile(text: string, out: Collector): Generator<void, boolean, void> {
  const doc: unknown = JSON.parse(text);
  if (!isRecord(doc) || !isRecord(doc._meta) || !(isRecord(doc.default) || isRecord(doc.develop))) return false;
  yield;
  for (const group of ["default", "develop"]) {
    const entries = doc[group];
    if (!isRecord(entries)) continue;
    yield* eachEntry(entries, (name, entry) => {
      const version = isRecord(entry) ? str(entry.version) : null;
      out.add(name, version?.startsWith("==") ? version.slice(2) : null);
    });
  }
  return true;
}
