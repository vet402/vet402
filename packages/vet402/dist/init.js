// npx vet402 init: leaves a short note in the instruction files that AI agents read in a project, after the
// user has seen the change and agreed. No network. Nothing outside the current folder is written.
// Where each product reads its instructions (read 2026-12-28):
//   AGENTS.md                          https://agents.md
//   CLAUDE.md or .claude/CLAUDE.md     https://code.claude.com/docs/en/memory (AGENTS.md is read when neither exists)
//   GEMINI.md                          https://geminicli.com/docs/cli/gemini-md/
//   .github/copilot-instructions.md    https://docs.github.com/en/copilot (add repository instructions)
//   .cursor/rules/*.mdc, or AGENTS.md  https://cursor.com/docs/context/rules
import { accessSync, closeSync, constants, fchmodSync, fchownSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import { endsInside, findNote, newFileWithNote, printable, renderDiff, withNote, withoutNote } from "./init-note.js";
export const INIT_USAGE = "usage: npx vet402 init [--yes | --dry-run] [--file <path>] [--remove]\n       npx vet402 init --mcp";
const AGENTS = "AGENTS.md";
const CLAUDE_FILES = ["CLAUDE.md", ".claude/CLAUDE.md"];
const OTHER_FILES = ["GEMINI.md", ".github/copilot-instructions.md"];
const CURSOR_DIR = ".cursor/rules";
const CURSOR_RULE = `${CURSOR_DIR}/vet402.mdc`;
const KNOWN_FILES = [AGENTS, ...CLAUDE_FILES, ...OTHER_FILES, CURSOR_RULE];
const INSTRUCTION_FILE = /(?:\.(?:md|mdc)|^\.(?:cursorrules|windsurfrules|clinerules))$/i;
/** The names a link may lead to. Anything else, such as package.json, is not a file for agent instructions. */
const GUIDE_NAME = /^(?:(?:AGENTS|CLAUDE|CLAUDE\.local|GEMINI|copilot-instructions)\.md|\.cursorrules|\.windsurfrules|\.clinerules)$/i;
// The path in an import is relative to the file that holds it, so only .claude/CLAUDE.md reaches AGENTS.md with `../`.
const IMPORTS_AGENTS = /(?:^|\s)@(?:\.\/)?AGENTS\.md(?![\w/-])/m;
const IMPORTS_AGENTS_ABOVE = /(?:^|\s)@\.\.\/AGENTS\.md(?![\w/-])/m;
const MCP_SAMPLE = `{
  "mcpServers": {
    "vet402": { "type": "http", "url": "https://vet402.com/mcp" }
  }
}`;
const isErrno = (e, ...codes) => codes.includes(e?.code ?? "");
function parseFlags(argv) {
    const f = { yes: false, dryRun: false, remove: false, mcp: false, help: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--yes")
            f.yes = true;
        else if (a === "--dry-run")
            f.dryRun = true;
        else if (a === "--remove")
            f.remove = true;
        else if (a === "--mcp")
            f.mcp = true;
        else if (a === "--help" || a === "-h")
            f.help = true;
        else if ((a === "--file" || a.startsWith("--file=")) && f.file === undefined) {
            const v = a === "--file" ? argv[++i] : a.slice("--file=".length);
            if (!v || v.startsWith("-"))
                return null;
            f.file = v;
        }
        else
            return null;
    }
    if (f.yes && f.dryRun)
        return null;
    if (f.mcp && argv.length > 1)
        return null;
    return f;
}
/** The real path of the project folder. A home folder or a tool's settings folder is not a project. */
function projectRoot(cwd, homes) {
    const root = realpathSync.native(cwd);
    if (root === parse(root).root)
        throw new Error("this is the root of the disk. Run init inside a project folder.");
    for (const h of homes) {
        let home;
        try {
            home = realpathSync.native(h);
        }
        catch {
            continue;
        }
        // ~/.claude, ~/.gemini and the like hold instructions for every project of the user.
        const settings = dirname(root) === home && basename(root).startsWith(".");
        if (root === home || home.startsWith(root + sep) || settings) {
            throw new Error(`${root} is a home or settings folder. Run init inside a project folder.`);
        }
    }
    return root;
}
function isInside(root, path) {
    const r = relative(root, path);
    return r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r);
}
function exists(path) {
    try {
        lstatSync(path);
        return true;
    }
    catch (e) {
        if (isErrno(e, "ENOENT", "ENOTDIR"))
            return false;
        throw e;
    }
}
/** Reads one file and refuses whatever init must not touch. */
function readTarget(root, name) {
    const link = join(root, name);
    if (!exists(link)) {
        let parent;
        try {
            parent = realpathSync.native(dirname(link));
        }
        catch {
            throw new Error(`the folder of ${name} does not exist.`);
        }
        if (!isInside(root, parent))
            throw new Error(`${name} leads outside this folder.`);
        return { name, path: join(parent, basename(link)), before: null, mode: 0, uid: -1, gid: -1 };
    }
    let path;
    try {
        path = realpathSync.native(link);
    }
    catch {
        throw new Error(`${name} is a link that leads nowhere.`);
    }
    if (!isInside(root, path))
        throw new Error(`${name} leads outside this folder.`);
    const st = statSync(path);
    if (!st.isFile())
        throw new Error(`${name} is not a regular file.`);
    if (lstatSync(link).isSymbolicLink() && !GUIDE_NAME.test(basename(path))) {
        throw new Error(`${name} is a link to ${relative(root, path)}, which is not an instruction file for agents.`);
    }
    const before = readFileSync(path).toString("latin1");
    if (before.includes("\0"))
        throw new Error(`${name} is not UTF-8 text.`);
    return { name, path, before, mode: st.mode & 0o7777, uid: st.uid, gid: st.gid };
}
/** A rename would replace a read-only file, so the permission is checked here. */
function assertWritable(t) {
    if (t.before === null)
        return;
    let ok = (t.mode & 0o222) !== 0;
    try {
        accessSync(t.path, constants.W_OK);
    }
    catch {
        ok = false;
    }
    if (!ok)
        throw new Error(`${t.name} is read-only.`);
}
function hasNote(t) {
    const s = findNote(t.before ?? "");
    if (s.state === "broken")
        throw new Error(`the vet402 markers in ${t.name} are broken: ${s.reason}. Repair or delete them by hand.`);
    return s.state === "ok";
}
function checkFileFlag(file) {
    const parts = file.split(sep === "\\" ? /[\\/]/ : "/");
    if (isAbsolute(file) || parts.includes(".."))
        throw new Error("--file takes a path inside this folder, without a leading / and without `..`.");
    if (!INSTRUCTION_FILE.test(parts.at(-1) ?? ""))
        throw new Error("--file takes an instruction file: .md, .mdc, .cursorrules, .windsurfrules or .clinerules.");
    return parts.filter((p) => p !== "" && p !== ".").join("/");
}
/** Does this CLAUDE file hold the note or import AGENTS.md? It is read for a hint, so it never stops init. */
function reachesNote(path) {
    try {
        if (!statSync(path).isFile())
            return false;
        const text = readFileSync(path).toString("latin1");
        return IMPORTS_AGENTS.test(text) || findNote(text).state === "ok";
    }
    catch {
        return false;
    }
}
/** Claude Code reads AGENTS.md when there is no CLAUDE file here or above. Which one is in the way, if any? */
function claudeFileInstead(root, homes) {
    const local = "CLAUDE.local.md";
    if (exists(join(root, local)))
        return reachesNote(join(root, local)) ? null : { shown: local, fix: `run init again with --file ${local}` };
    const isHome = (dir) => homes.some((h) => exists(h) && realpathSync.native(h) === dir);
    for (let dir = dirname(root); dir !== dirname(dir); dir = dirname(dir)) {
        // ~/.claude/CLAUDE.md is read together with AGENTS.md.
        const names = isHome(dir) ? ["CLAUDE.md", local] : [...CLAUDE_FILES, local];
        const name = names.find((n) => exists(join(dir, n)));
        // A new CLAUDE.md with the note alone would hide AGENTS.md from everybody who works on the project.
        if (name)
            return { shown: join(dir, name), fix: `add a CLAUDE.md here with the line @${AGENTS}` };
    }
    return null;
}
/** The files to change, each real file once, and lines that explain a file left out. */
function chooseTargets(root, flags, homes) {
    if (flags.file !== undefined)
        return { targets: [readTarget(root, checkFileFlag(flags.file))], notes: [] };
    const found = new Map();
    for (const name of KNOWN_FILES) {
        if (!exists(join(root, name)))
            continue;
        const t = readTarget(root, name);
        // CLAUDE.md is often a link to AGENTS.md
        if (![...found.values()].some((f) => f.path === t.path))
            found.set(name, t);
    }
    const noted = new Set([...found.values()].filter(hasNote).map((t) => t.name));
    if (flags.remove)
        return { targets: [...found.values()].filter((t) => noted.has(t.name)), notes: [] };
    const notes = [];
    const skip = (name, why) => {
        if (!noted.has(name) && found.delete(name))
            notes.push(`${name} is left as it is: ${why}.`);
    };
    if (found.has(AGENTS)) {
        for (const name of [...CLAUDE_FILES, "GEMINI.md"]) {
            if ((name.includes("/") ? IMPORTS_AGENTS_ABOVE : IMPORTS_AGENTS).test(found.get(name)?.before ?? ""))
                skip(name, `it imports ${AGENTS}`);
        }
    }
    if (found.has("CLAUDE.md"))
        skip(".claude/CLAUDE.md", "CLAUDE.md is read together with it");
    // Cursor reads AGENTS.md as well. Its own rule file is for a project that has rules and no AGENTS.md.
    const cursorDir = join(root, CURSOR_DIR);
    if (!found.has(AGENTS) && !found.has(CURSOR_RULE) && exists(cursorDir) && statSync(cursorDir).isDirectory()) {
        found.set(CURSOR_RULE, readTarget(root, CURSOR_RULE));
    }
    if (found.size === 0)
        found.set(AGENTS, readTarget(root, AGENTS));
    if (found.has(AGENTS) && !CLAUDE_FILES.some((name) => exists(join(root, name)))) {
        const other = claudeFileInstead(root, homes);
        if (other)
            notes.push(`Claude Code reads ${printable(other.shown)} and skips ${AGENTS} here. To reach it too, ${other.fix}.`);
    }
    return { targets: [...found.values()], notes };
}
function planChange(t, remove) {
    const has = hasNote(t);
    if (remove && !has)
        return null;
    const after = t.before === null ? newFileWithNote(/\.mdc$/i.test(t.name)) : remove ? withoutNote(t.before) : withNote(t.before);
    return after === t.before ? null : { ...t, after };
}
/** The file must still be what the user saw. */
function assertUnchanged(root, c) {
    const now = readTarget(root, c.name);
    if (now.path !== c.path || now.before !== c.before)
        throw new Error(`${c.name} changed in the meantime. Run init again.`);
}
/** A complete temporary file in the same folder, then one rename: a crash leaves the old file or the new one. */
function writeChange(c) {
    if (c.after === null) {
        unlinkSync(c.path);
        return;
    }
    const tmp = join(dirname(c.path), `.${basename(c.path)}.vet402-${randomBytes(6).toString("hex")}.tmp`);
    const fd = openSync(tmp, "wx", c.before === null ? 0o666 : 0o600);
    try {
        try {
            writeFileSync(fd, Buffer.from(c.after, "latin1"));
            if (c.before !== null) {
                const st = fstatSync(fd);
                if (st.uid !== c.uid || st.gid !== c.gid)
                    fchownSync(fd, c.uid, c.gid);
                fchmodSync(fd, c.mode);
            }
            fsyncSync(fd);
        }
        finally {
            closeSync(fd);
        }
        renameSync(tmp, c.path);
    }
    catch (e) {
        try {
            unlinkSync(tmp);
        }
        catch {
            // The first error is the one to report.
        }
        throw e;
    }
}
function askInTerminal(question) {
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
const shellWord = (s) => (/^[\w./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
function homeFolders() {
    const homes = [homedir()];
    try {
        homes.push(userInfo().homedir);
    }
    catch {
        // No entry for this user, as in some containers.
    }
    return homes;
}
/** Exit code: 0 written, nothing to change or --dry-run. 2 not written because nobody agreed. 3 refused, usage or file error. */
export async function runInit(argv, out, err, deps = {}) {
    const flags = parseFlags(argv);
    if (!flags) {
        err.write(`${INIT_USAGE}\n`);
        return 3;
    }
    if (flags.help) {
        out.write(`${INIT_USAGE}\n`);
        return 0;
    }
    if (flags.mcp) {
        out.write(`A sample of the MCP settings for vet402. init writes no settings file.\n\n${MCP_SAMPLE}\n\nWhere it goes in each client: https://vet402.com/docs/mcp\n`);
        return 0;
    }
    const say = (line) => out.write(`${line}\n`);
    const written = [];
    try {
        const homes = deps.homes ?? homeFolders();
        const root = projectRoot(deps.cwd ?? process.cwd(), homes);
        const { targets, notes } = chooseTargets(root, flags, homes);
        const changes = targets.map((t) => planChange(t, flags.remove)).filter((c) => c !== null);
        const fileFlag = flags.file === undefined ? "" : ` --file ${printable(shellWord(flags.file))}`;
        say(`Folder: ${printable(root)}`);
        notes.forEach(say);
        if (changes.length === 0) {
            say(flags.remove ? "No vet402 note found. For another file, add --file <path>." : "The vet402 note is up to date. Nothing to change.");
            return 0;
        }
        changes.forEach(assertWritable);
        if (flags.remove)
            say("This removes the vet402 note. The rest of each file stays as it is.");
        else {
            say("This leaves a note for AI agents that work in this folder: check an x402 URL before paying it.");
            say("An agent that follows it sends the URL to vet402.com. init itself sends nothing.");
        }
        for (const c of changes) {
            const what = c.after === null ? "delete, init made it and nothing is outside the note" : c.before === null ? "new file" : "change";
            const real = relative(root, c.path);
            const link = real === join(c.name) ? "" : `, writes to ${printable(real)}`;
            say(`\n${printable(c.name)} (${what}${link})\n${renderDiff(c.name, c.before, c.after)}`);
            if (c.after === "")
                say("The empty file stays: it has no sign that init made it. Delete it by hand if you do not need it.");
            if (!flags.remove && !hasNote(c) && endsInside(c.before ?? ""))
                say("This file ends inside a code block or a comment that is not closed, so an agent may not read the note. Close it first.");
        }
        say("");
        if (flags.dryRun) {
            say("Dry run. Nothing was written.");
            return 0;
        }
        if (!flags.yes) {
            if (!(deps.interactive ?? (process.stdin.isTTY && process.stdout.isTTY))) {
                say("Nothing was written. Show the change above to your user. Once they agree, run:");
                say(`  npx vet402 init --yes${flags.remove ? " --remove" : ""}${fileFlag}`);
                return 2;
            }
            const answer = await (deps.ask ?? askInTerminal)(`Write ${changes.length === 1 ? "this change" : `these ${changes.length} changes`}? [y/N] `);
            if (!/^y(es)?$/i.test(answer.trim())) {
                say("Nothing was written.");
                return 2;
            }
        }
        for (const c of changes)
            assertUnchanged(root, c);
        for (const c of changes) {
            writeChange(c);
            written.push(c.name);
            say(`${c.after === null ? "Deleted" : "Wrote"} ${printable(c.name)}`);
        }
        if (!flags.remove)
            say(`To undo: npx vet402 init --remove${fileFlag}`);
        return 0;
    }
    catch (e) {
        err.write(`vet402: ${printable(e instanceof Error ? e.message : String(e))}\n`);
        err.write(written.length === 0 ? "Nothing was written.\n" : `Already written: ${written.map(printable).join(", ")}.\n`);
        return 3;
    }
}
