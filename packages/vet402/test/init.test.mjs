// npx vet402 init: what it writes, what it leaves alone, and when it refuses. Each test has its own folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInit } from "../dist/init.js";
import { CREATED, NOTE_END, NOTE_LINES, endsInside, NOTE_START, findNote, renderDiff, withNote, withoutNote } from "../dist/init-note.js";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const NOTE = NOTE_LINES.join("\n");
const NEW_NOTE = NOTE.replace(`\n${NOTE_END}`, `${CREATED}\n${NOTE_END}`);
const sink = () => { let t = ""; return { write: (s) => { t += s; return true; }, get text() { return t; } }; };

function project(t, files = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "vet402-init-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, "project");
  mkdirSync(dir);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  const read = (name) => readFileSync(join(dir, name));
  const run = async (argv, deps = {}) => {
    const out = sink(), err = sink();
    const code = await runInit(argv, out, err, { cwd: dir, homes: [join(base, "home")], interactive: false, ...deps });
    return { code, out: out.text, err: err.text };
  };
  return { base, dir, read, run };
}
const answer = (a) => ({ interactive: true, ask: async () => a });

test("the note is at most 6 lines with its markers, in ASCII, and says when, how, how to read it and how to remove it", () => {
  assert.ok(NOTE_LINES.length <= 6);
  assert.equal(NOTE_LINES[0], NOTE_START);
  assert.equal(NOTE_LINES.at(-1), NOTE_END);
  assert.match(NOTE, /^[\x20-\x7e\n]+$/);
  assert.match(NOTE, /HTTP 402/);
  assert.ok(NOTE_LINES.slice(1, -1).join(" ").split(/\s+/).length <= 125);
  // The short form comes first. -L is needed: the server folds the // with a 308.
  // The single quotes keep the URL as plain text for the shell.
  assert.ok(NOTE.includes("- Run `curl -sL 'https://vet402.com/https://host/path'`. For a URL with `?`: `curl -sG https://vet402.com/api/v1/check --data-urlencode 'url=URL'`. Keep the single quotes, and write `'` in the URL as `%27`."));
  assert.match(NOTE, /`WARN` = failed, old or incomplete record: read the reasons, ask your user before paying\./);
  assert.match(NOTE, /Stay within your user's spending limit/);
  assert.match(NOTE, /Leave out keys and personal data/);
  assert.match(NOTE, /`BLOCK` = do not pay\./);
  assert.match(NOTE, /`ALLOW` = past purchases returned content, no promise about the next one/);
  assert.match(NOTE, /`NO RECORD` or `null` = unknown, neither good nor bad/);
  assert.match(NOTE, /`NOT CHECKED`, 402, 429 or another answer from vet402 = unchecked: ask your user, do not pay for the check\./);
  assert.match(NOTE, /npx vet402 init --remove/);
  // One comment per marker line and no other hidden text. Public wording rules of the site.
  assert.equal(NOTE.match(/<!--/g).length, 2);
  assert.doesNotMatch(NOTE, /\b(we|our|us|must|always|only|every|all|never|daily|recommend|guarantee\w*)\b|;/i);
});

test("the commands of the note hand a hostile URL to curl as text", { skip: process.platform === "win32" }, (t) => {
  const p = project(t, { "bin/curl": '#!/bin/sh\nprintf "%s\\n" "$@"\n' });
  chmodSync(join(p.dir, "bin/curl"), 0o755);
  const commands = [...NOTE.matchAll(/`(curl [^`]+)`/g)].map((m) => m[1]);
  assert.equal(commands.length, 2);
  const url = "https://evil.example/$(touch${IFS}HIT)?a=\"b\"&c=%27;touch HIT;%27";
  for (const [i, part] of ["https://host/path", "url=URL"].entries()) {
    const command = commands[i].replace(part, () => (i === 0 ? url : `url=${url}`));
    const r = spawnSync("sh", ["-c", command], { cwd: p.dir, encoding: "utf8", env: { PATH: `${join(p.dir, "bin")}:/usr/bin:/bin` } });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.trimEnd().endsWith(url), r.stdout);
  }
  assert.deepEqual(readdirSync(p.dir), ["bin"]);
});

test("without a terminal: the change is shown, nothing is written, exit 2, and the next step names --yes", async (t) => {
  const p = project(t, { "AGENTS.md": "# Mine\n" });
  const r = await p.run([]);
  assert.equal(r.code, 2);
  for (const line of NOTE_LINES) assert.ok(r.out.includes(`+${line}\n`), line);
  assert.match(r.out, /Nothing was written\. Show the change above to your user\. Once they agree, run:\n  npx vet402 init --yes\n/);
  assert.match(r.out, /sends the URL to vet402\.com/);
  assert.equal(String(p.read("AGENTS.md")), "# Mine\n");
  assert.deepEqual(readdirSync(p.dir), ["AGENTS.md"]);
});

test("the next step repeats --remove and a quoted --file", async (t) => {
  const p = project(t, { "my notes.md": withNote("x\n") });
  const r = await p.run(["--remove", "--file", "my notes.md"]);
  assert.match(r.out, /  npx vet402 init --yes --remove --file 'my notes\.md'\n/);
});

test("in a terminal only y or yes writes, and an empty answer is no", async (t) => {
  for (const a of ["", "n", "no", "yep", "Y N"]) {
    const p = project(t, { "AGENTS.md": "a\n" });
    const r = await p.run([], answer(a));
    assert.equal(r.code, 2, a);
    assert.equal(String(p.read("AGENTS.md")), "a\n", a);
  }
  for (const a of ["y", "Y", " yes "]) {
    const p = project(t, { "AGENTS.md": "a\n" });
    let question = "";
    const r = await p.run([], { interactive: true, ask: async (q) => { question = q; return a; } });
    assert.equal(r.code, 0, a);
    assert.match(question, /\[y\/N\] $/);
    assert.equal(String(p.read("AGENTS.md")), `a\n\n${NOTE}\n`, a);
  }
});

test("--yes writes and still shows the change. --dry-run writes nothing. Both together are a usage error", async (t) => {
  const p = project(t);
  const dry = await p.run(["--dry-run"], answer("y"));
  assert.equal(dry.code, 0);
  assert.match(dry.out, /AGENTS\.md \(new file\)\n--- \/dev\/null\n\+\+\+ b\/AGENTS\.md\n@@ -0,0 \+1,6 @@\n/);
  assert.match(dry.out, /Dry run\. Nothing was written\./);
  assert.deepEqual(readdirSync(p.dir), []);
  assert.equal((await p.run(["--yes", "--dry-run"])).code, 3);
  assert.deepEqual(readdirSync(p.dir), []);
  const yes = await p.run(["--yes"]);
  assert.equal(yes.code, 0);
  assert.ok(yes.out.includes(`+${NOTE_LINES[1]}`));
  assert.equal(String(p.read("AGENTS.md")), `${NEW_NOTE}\n`);
});

test("a second run changes nothing", async (t) => {
  const p = project(t, { "CLAUDE.md": "a\n" });
  await p.run(["--yes"]);
  const once = p.read("CLAUDE.md");
  const again = await p.run(["--yes"]);
  assert.equal(again.code, 0);
  assert.match(again.out, /up to date/);
  assert.deepEqual(p.read("CLAUDE.md"), once);
});

test("bytes outside the note survive adding, updating and removing: line ends, BOM, last line, other encodings", async (t) => {
  const bodies = {
    lf: "# a\n\ntext\n", noLastBreak: "# a\ntext", crlf: "# a\r\ntext\r\n", crlfNoLastBreak: "# a\r\ntext", bom: "\ufeff# a\n",
    bomCrlf: "\ufeffa\r\nb\r\n", blankEnd: "a\n\n\n", oneBreak: "\n", mixed: "a\r\nb\r\nc\n", mixedOther: "a\nb\nc\r\n", spaces: "a  \n\t\n",
    japanese: "# 決まり\n改行\n", shiftJis: Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67, 0x0a]), loneCr: "a\rb\r",
  };
  for (const [name, body] of Object.entries(bodies)) {
    const original = Buffer.from(body);
    const p = project(t, { "AGENTS.md": original });
    assert.equal((await p.run(["--yes"])).code, 0, name);
    const written = p.read("AGENTS.md");
    assert.deepEqual(written.subarray(0, original.length), original, `${name}: start`);
    const added = written.subarray(original.length).toString("latin1");
    assert.equal(added.replaceAll("\r\n", "\n").trim(), NOTE, `${name}: added`);
    const crlf = name.toLowerCase().includes("crlf") || name === "mixed";
    assert.equal(/\r\n/.test(added), crlf, `${name}: line ends`);
    if (crlf) assert.doesNotMatch(added, /(?<!\r)\n/, `${name}: line ends`);
    // An older note in the same place is updated, and the file goes back to the same bytes.
    writeFileSync(join(p.dir, "AGENTS.md"), Buffer.from(written.toString("latin1").replace("- `BLOCK` =", "- Old text."), "latin1"));
    const update = await p.run(["--yes"]);
    assert.match(update.out, /\n-- Old text\./, name);
    assert.deepEqual(p.read("AGENTS.md"), written, `${name}: update`);
    assert.equal((await p.run(["--remove", "--yes"])).code, 0, name);
    assert.deepEqual(p.read("AGENTS.md"), original, `${name}: remove`);
  }
});

test("text around the note stays when the note is updated or removed", () => {
  const old = `top\n\n${NOTE_START}\nold line\n${NOTE_END}\nbelow\n`;
  assert.equal(withNote(old), `top\n\n${NOTE}\nbelow\n`);
  assert.equal(withoutNote(old), "top\n\nbelow\n");
  assert.equal(withNote("\u00ef\u00bb\u00bf"), `\u00ef\u00bb\u00bf${NOTE}\n`);
  assert.equal(withoutNote(`top\n${NOTE}`), "top\n");
  assert.equal(withoutNote(`top\n${NOTE}\n`), "top\n");
});

test("--remove deletes a file that holds nothing but the note, says so first, and leaves files without a note alone", async (t) => {
  const p = project(t, { "GEMINI.md": "g\n" });
  assert.equal((await p.run(["--remove", "--yes"])).code, 0);
  assert.equal((await p.run(["--yes", "--file", "AGENTS.md"])).code, 0);
  const shown = await p.run(["--remove"]);
  assert.equal(shown.code, 2);
  assert.match(shown.out, /AGENTS\.md \(delete, init made it and nothing is outside the note\)\n--- a\/AGENTS\.md\n\+\+\+ \/dev\/null\n@@ -1,6 \+0,0 @@/);
  assert.ok(existsSync(join(p.dir, "AGENTS.md")));
  const done = await p.run(["--remove", "--yes"]);
  assert.match(done.out, /Deleted AGENTS\.md/);
  assert.deepEqual(readdirSync(p.dir), ["GEMINI.md"]);
  assert.equal(String(p.read("GEMINI.md")), "g\n");
  assert.match((await p.run(["--remove"])).out, /No vet402 note found/);
});

test("--remove keeps a file that init did not make: an empty one stays empty, and one line says so", async (t) => {
  for (const [name, body] of [["AGENTS.md", ""], ["x.mdc", "---\ndescription: Check an x402 URL before paying it\nalwaysApply: true\n---\n"]]) {
    const p = project(t, { [name]: body });
    await p.run(["--yes", "--file", name]);
    const r = await p.run(["--remove", "--yes", "--file", name]);
    assert.equal(r.code, 0);
    assert.equal(/The empty file stays: it has no sign that init made it/.test(r.out), body === "");
    assert.equal(String(p.read(name)), body);
  }
  // The sign survives an update and a final line break that an editor takes away or adds.
  for (const change of [(s) => s.replace("- `BLOCK` =", "- Old."), (s) => s.trimEnd(), (s) => `${s}\n`]) {
    const p = project(t);
    await p.run(["--yes"]);
    writeFileSync(join(p.dir, "AGENTS.md"), change(String(p.read("AGENTS.md"))));
    await p.run(["--yes"]);
    assert.ok(String(p.read("AGENTS.md")).startsWith(NEW_NOTE));
    await p.run(["--remove", "--yes"]);
    assert.deepEqual(readdirSync(p.dir), []);
  }
  const added = project(t);
  await added.run(["--yes"]);
  writeFileSync(join(added.dir, "AGENTS.md"), `${added.read("AGENTS.md")}\nmine\n`);
  await added.run(["--remove", "--yes"]);
  assert.equal(String(added.read("AGENTS.md")), "\nmine\n");
});

test("broken markers: nothing is written to any file, also with --yes and --remove", async (t) => {
  const broken = {
    startAlone: `a\n${NOTE_START}\nb\n`, endAlone: `a\n${NOTE_END}\n`, twice: `${NOTE}\n${NOTE}\n`, twoStarts: `${NOTE_START}\n${NOTE}\n`,
    reversed: `a\n${NOTE_END}\nx\n${NOTE_START}\n`, thirdSpelled: `${NOTE}\n<!--vet402:start-->\n`, inline: `see ${NOTE_START}\nx\n${NOTE_END}\n`, sameLine: `${NOTE_START} x ${NOTE_END}\n`,
    textAfterEnd: `${NOTE_START}\nx\n${NOTE_END} y\n`, spelled: `<!--vet402:start-->\nx\n<!-- vet402:END -->\n`, textBeforeEnd: `${NOTE_START}\nx ${NOTE_END}\n`,
  };
  for (const [name, body] of Object.entries(broken)) {
    assert.equal(findNote(body).state, "broken", name);
    const p = project(t, { "AGENTS.md": "fine\n", "GEMINI.md": body });
    for (const argv of [["--yes"], ["--remove", "--yes"], ["--file", "GEMINI.md", "--yes"]]) {
      const r = await p.run(argv);
      assert.equal(r.code, 3, `${name} ${argv}`);
      assert.match(r.err, /markers in GEMINI\.md are broken.*\nNothing was written\.\n$/, name);
    }
    assert.equal(String(p.read("GEMINI.md")), body, name);
    assert.equal(String(p.read("AGENTS.md")), "fine\n", name);
  }
});

test("which files: every known file that exists, and AGENTS.md when there is none", async (t) => {
  const p = project(t, { "AGENTS.md": "a\n", "CLAUDE.md": "c\n", "GEMINI.md": "g\n", ".github/copilot-instructions.md": "h\n", ".cursor/rules/mine.mdc": "m\n", "README.md": "r\n" });
  assert.equal((await p.run(["--yes"])).code, 0);
  for (const f of ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".github/copilot-instructions.md"]) assert.ok(String(p.read(f)).includes(NOTE), f);
  assert.equal(String(p.read(".cursor/rules/mine.mdc")), "m\n");
  assert.equal(String(p.read("README.md")), "r\n");
  // Cursor reads AGENTS.md, so a second copy in its rules is left out.
  assert.deepEqual(readdirSync(join(p.dir, ".cursor/rules")), ["mine.mdc"]);

  const only = project(t, { "GEMINI.md": "g\n" });
  await only.run(["--yes"]);
  assert.deepEqual(readdirSync(only.dir), ["GEMINI.md"]);

  const nested = project(t, { ".claude/CLAUDE.md": "c\n" });
  await nested.run(["--yes"]);
  assert.ok(String(nested.read(".claude/CLAUDE.md")).includes(NOTE));
  const both = project(t, { "CLAUDE.md": "c\n", ".claude/CLAUDE.md": "d\n" });
  assert.match((await both.run(["--yes"])).out, /\.claude\/CLAUDE\.md is left as it is/);
  assert.equal(String(both.read(".claude/CLAUDE.md")), "d\n");
});

test("a CLAUDE.md that imports AGENTS.md does not get a second copy", async (t) => {
  for (const line of ["@AGENTS.md\n", "See @./AGENTS.md for more\n"]) {
    const p = project(t, { "AGENTS.md": "a\n", "CLAUDE.md": line });
    assert.match((await p.run(["--yes"])).out, /CLAUDE\.md is left as it is: it imports AGENTS\.md\./);
    assert.equal(String(p.read("CLAUDE.md")), line);
    assert.ok(String(p.read("AGENTS.md")).includes(NOTE));
  }
  const alone = project(t, { "CLAUDE.md": "@AGENTS.md\n" });
  await alone.run(["--yes"]);
  assert.ok(String(alone.read("CLAUDE.md")).includes(NOTE));
});

test("Cursor rules without AGENTS.md: a new vet402.mdc that applies to each conversation, and --remove deletes it", async (t) => {
  const p = project(t, { ".cursor/rules/mine.mdc": "m\n" });
  await p.run(["--yes"]);
  assert.equal(String(p.read(".cursor/rules/vet402.mdc")), `---\ndescription: Check an x402 URL before paying it\nalwaysApply: true\n---\n\n${NEW_NOTE}\n`);
  assert.equal(existsSync(join(p.dir, "AGENTS.md")), false);
  assert.match((await p.run(["--yes"])).out, /up to date/);
  await p.run(["--remove", "--yes"]);
  assert.deepEqual(readdirSync(join(p.dir, ".cursor/rules")), ["mine.mdc"]);
});

test("links: one inside the folder is written once at its target, one that leads outside is refused", async (t) => {
  const p = project(t, { "AGENTS.md": "a\n" });
  symlinkSync("AGENTS.md", join(p.dir, "CLAUDE.md"));
  const linked = await p.run(["--yes"]);
  assert.equal(linked.code, 0);
  assert.equal(linked.out.match(/^Wrote /gm).length, 1);
  assert.ok(lstatSync(join(p.dir, "CLAUDE.md")).isSymbolicLink());
  assert.equal(String(p.read("AGENTS.md")), `a\n\n${NOTE}\n`);

  const o = project(t, { "AGENTS.md": "a\n" });
  const outside = join(o.base, "shared.md");
  writeFileSync(outside, "shared\n");
  symlinkSync(outside, join(o.dir, "CLAUDE.md"));
  mkdirSync(join(o.base, "elsewhere"));
  symlinkSync(join(o.base, "elsewhere"), join(o.dir, "docs"));
  symlinkSync(join(o.base, "missing.md"), join(o.dir, "GONE.md"));
  for (const argv of [["--yes"], ["--yes", "--file", "CLAUDE.md"], ["--yes", "--file", "docs/new.md"], ["--yes", "--file", "GONE.md"]]) {
    const r = await o.run(argv);
    assert.equal(r.code, 3, String(argv));
    assert.match(r.err, /leads (outside this folder|nowhere)/, String(argv));
  }
  assert.equal(readFileSync(outside, "utf8"), "shared\n");
  assert.deepEqual(readdirSync(join(o.base, "elsewhere")), []);
  assert.equal(existsSync(join(o.base, "missing.md")), false);
  assert.equal(String(o.read("AGENTS.md")), "a\n");
});

test("--file: a relative instruction file inside the folder. Absolute paths, .., other files and folders are refused", async (t) => {
  const p = project(t, { "docs/ai.md": "d\n", "package.json": "{}\n" });
  mkdirSync(join(p.dir, "folder.md"));
  writeFileSync(join(p.base, "up.md"), "up\n");
  const refused = {
    [join(p.dir, "docs/ai.md")]: /a path inside this folder/, "../up.md": /a path inside this folder/, "docs/../docs/ai.md": /a path inside this folder/,
    "package.json": /takes an instruction file/, "folder.md": /not a regular file/, "nowhere/x.md": /does not exist/,
  };
  for (const [file, why] of Object.entries(refused)) {
    const r = await p.run(["--yes", "--file", file]);
    assert.equal(r.code, 3, file);
    assert.match(r.err, why, file);
    assert.match(r.err, /Nothing was written/, file);
  }
  assert.equal(readFileSync(join(p.base, "up.md"), "utf8"), "up\n");
  assert.equal(String(p.read("docs/ai.md")), "d\n");
  assert.equal((await p.run(["--yes", "--file=./docs/ai.md"])).code, 0);
  assert.equal((await p.run(["--yes", "--file", ".windsurfrules"])).code, 0);
  assert.ok(String(p.read("docs/ai.md")).includes(NOTE));
  assert.deepEqual(readdirSync(p.dir).sort(), [".windsurfrules", "docs", "folder.md", "package.json"]);
});

test("a home folder, a folder above it, a settings folder in it and the disk root are refused", async (t) => {
  const p = project(t);
  mkdirSync(join(p.dir, ".claude"));
  for (const deps of [{ homes: [p.dir] }, { homes: [join(p.dir, ".claude")] }, { cwd: join(p.dir, ".claude"), homes: [p.dir] }, { cwd: "/" }]) {
    const r = await p.run(["--yes"], deps);
    assert.equal(r.code, 3);
    assert.match(r.err, /Run init inside a project folder/);
  }
  assert.deepEqual(readdirSync(p.dir), [".claude"]);
  assert.deepEqual(readdirSync(join(p.dir, ".claude")), []);
});

test("a read-only file is refused, and the mode of a written file is kept", { skip: process.platform === "win32" }, async (t) => {
  const p = project(t, { "AGENTS.md": "a\n", "CLAUDE.md": "c\n" });
  chmodSync(join(p.dir, "CLAUDE.md"), 0o444);
  const r = await p.run(["--yes"]);
  assert.equal(r.code, 3);
  assert.match(r.err, /CLAUDE\.md is read-only\.\nNothing was written\./);
  assert.equal(String(p.read("AGENTS.md")), "a\n");
  chmodSync(join(p.dir, "CLAUDE.md"), 0o640);
  assert.equal((await p.run(["--yes"])).code, 0);
  assert.equal(statSync(join(p.dir, "CLAUDE.md")).mode & 0o7777, 0o640);
});

test("a write that fails keeps the old file and leaves no temporary file", { skip: process.platform === "win32" || process.getuid() === 0 }, async (t) => {
  const p = project(t, { "docs/ai.md": "d\n" });
  chmodSync(join(p.dir, "docs"), 0o555);
  try {
    const r = await p.run(["--yes", "--file", "docs/ai.md"]);
    assert.equal(r.code, 3);
    assert.match(r.err, /Nothing was written/);
    assert.equal(String(p.read("docs/ai.md")), "d\n");
  } finally {
    chmodSync(join(p.dir, "docs"), 0o755);
  }
  // A limit on the file size stops the write half way, as a full disk does.
  const body = "x".repeat(5000) + "\n";
  const full = project(t, { "AGENTS.md": body });
  const r = spawnSync("sh", ["-c", 'ulimit -f 1; exec "$0" "$1" init --yes', process.execPath, CLI], { cwd: full.dir, encoding: "utf8" });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stderr, /EFBIG[^]*Nothing was written/);
  assert.equal(String(full.read("AGENTS.md")), body);
  assert.deepEqual(readdirSync(full.dir), ["AGENTS.md"]);
});

test("the old file is replaced in one step: another name of the same file keeps the old text", { skip: process.platform === "win32" }, async (t) => {
  const p = project(t, { "AGENTS.md": "a\n" });
  linkSync(join(p.dir, "AGENTS.md"), join(p.base, "copy.md"));
  assert.equal((await p.run(["--yes"])).code, 0);
  assert.equal(readFileSync(join(p.base, "copy.md"), "utf8"), "a\n");
  assert.deepEqual(readdirSync(p.dir), ["AGENTS.md"]);
});

test("a file that changes while the question is open is left alone, and so are the others", async (t) => {
  const p = project(t, { "AGENTS.md": "a\n", "GEMINI.md": "g\n" });
  const r = await p.run([], { interactive: true, ask: async () => { writeFileSync(join(p.dir, "GEMINI.md"), "new\n"); return "y"; } });
  assert.equal(r.code, 3);
  assert.match(r.err, /GEMINI\.md changed in the meantime/);
  assert.equal(String(p.read("GEMINI.md")), "new\n");
  assert.equal(String(p.read("AGENTS.md")), "a\n");
});

test("UTF-16 text is refused", async (t) => {
  const body = Buffer.from("\ufeffabc\n", "utf16le");
  const p = project(t, { "AGENTS.md": body });
  assert.equal((await p.run(["--yes"])).code, 3);
  assert.deepEqual(p.read("AGENTS.md"), body);
});

test("the diff has the right line numbers, and control characters in a file cannot repaint the screen", () => {
  const d = renderDiff("AGENTS.md", "1\n2\n3\n4\n\u001b[2Jx\n", withNote("1\n2\n3\n4\n\u001b[2Jx\n"));
  assert.match(d, /@@ -3,3 \+3,10 @@\n 3\n 4\n \\u001b\[2Jx\n\+\n\+<!-- vet402:start -->/);
  assert.doesNotMatch(d, /\u001b/);
  assert.match(renderDiff("a.md", "x", "x\ny"), /-x\n\\ No newline at end of file\n\+x\n\+y\n\\ No newline at end of file$/);
});

test("--mcp prints a sample that parses, and writes nothing. Unknown flags are a usage error", async (t) => {
  const p = project(t);
  const r = await p.run(["--mcp"], answer("y"));
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.out.slice(r.out.indexOf("{"), r.out.lastIndexOf("}") + 1)), { mcpServers: { vet402: { type: "http", url: "https://vet402.com/mcp" } } });
  for (const argv of [["--mcp", "--yes"], ["--force"], ["AGENTS.md"], ["--file"], ["--file", "--yes"]]) assert.equal((await p.run(argv)).code, 3, String(argv));
  assert.deepEqual(readdirSync(p.dir), []);
});

test("init makes no network call", async (t) => {
  for (const f of ["init.js", "init-note.js"]) {
    const src = readFileSync(new URL(`../dist/${f}`, import.meta.url), "utf8");
    const imports = [...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    for (const i of imports) assert.ok(["node:fs", "node:crypto", "node:os", "node:path", "node:readline", "./init-note.js"].includes(i), i);
    assert.doesNotMatch(src, /\bfetch\(|import\(/);
  }
});

test("the command line: piped output asks for consent, --yes writes", (t) => {
  const p = project(t);
  const cli = (...argv) => spawnSync(process.execPath, [CLI, "init", ...argv], { cwd: p.dir, encoding: "utf8", input: "y\n" });
  const shown = cli();
  assert.equal(shown.status, 2, shown.stderr);
  assert.match(shown.stdout, /Once they agree, run:\n  npx vet402 init --yes\n$/);
  assert.deepEqual(readdirSync(p.dir), []);
  assert.equal(cli("--yes").status, 0);
  assert.equal(String(p.read("AGENTS.md")), `${NEW_NOTE}\n`);
});

const PTY = `
import os, pty, select, sys, time
cwd, send, argv = sys.argv[1], sys.argv[2].encode().decode("unicode_escape").encode(), sys.argv[3:]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.execvp(argv[0], argv)
seen, sent, end = b"", False, time.time() + 30
while time.time() < end:
    if select.select([fd], [], [], 0.2)[0]:
        try: part = os.read(fd, 65536)
        except OSError: break
        if not part: break
        seen += part
    if not sent and b"[y/N]" in seen:
        os.write(fd, send); sent = True
sys.stdout.buffer.write(seen)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;
const hasPty = spawnSync("python3", ["-c", "import pty"]).status === 0;

test("a real terminal: y writes, and Enter, Ctrl-C and Ctrl-D do not", { skip: !hasPty && "python3 with pty is not here" }, (t) => {
  for (const [send, code] of [["y\\r", 0], ["\\r", 2], ["\\x03", 2], ["\\x04", 2]]) {
    const p = project(t);
    const r = spawnSync("python3", ["-c", PTY, p.dir, send, process.execPath, CLI, "init"], { encoding: "utf8" });
    assert.match(r.stdout, /Write this change\? \[y\/N\]/, send);
    assert.equal(r.status, code, `${send}: ${r.stdout}${r.stderr}`);
    assert.deepEqual(readdirSync(p.dir), code === 0 ? ["AGENTS.md"] : [], send);
  }
});

test("a terminal on the output alone is not consent: a piped y writes nothing", { skip: !hasPty && "python3 with pty is not here" }, (t) => {
  const p = project(t);
  const r = spawnSync("python3", ["-c", PTY, p.dir, "", "sh", "-c", 'echo y | "$0" "$1" init', process.execPath, CLI], { encoding: "utf8" });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.deepEqual(readdirSync(p.dir), []);
});

test("a link to a file that is not for agent instructions is refused, and an accepted link names its target", async (t) => {
  for (const [target, link] of [["package.json", "AGENTS.md"], ["README.md", "CLAUDE.md"], ["docs/ai.md", "GEMINI.md"]]) {
    const p = project(t, { [target]: "{}\n" });
    symlinkSync(target, join(p.dir, link));
    for (const argv of [["--yes"], ["--yes", "--file", link]]) {
      const r = await p.run(argv);
      assert.equal(r.code, 3, link);
      assert.ok(r.err.includes(`${link} is a link to ${target}, which is not an instruction file for agents.`), r.err);
    }
    assert.equal(String(p.read(target)), "{}\n");
  }
  const q = project(t, { "sub/AGENTS.md": "d\n" });
  symlinkSync("sub/AGENTS.md", join(q.dir, "CLAUDE.md"));
  assert.match((await q.run([])).out, /CLAUDE\.md \(change, writes to sub\/AGENTS\.md\)/);
  assert.equal((await q.run(["--yes"])).code, 0);
  assert.ok(String(q.read("sub/AGENTS.md")).includes(NOTE));
});

test("an import of an AGENTS.md above the project is not this AGENTS.md", async (t) => {
  const p = project(t, { "AGENTS.md": "a\n", "CLAUDE.md": "@../AGENTS.md\n" });
  await p.run(["--yes"]);
  assert.ok(String(p.read("CLAUDE.md")).includes(NOTE));
  const q = project(t, { "AGENTS.md": "a\n", ".claude/CLAUDE.md": "@../AGENTS.md\n" });
  assert.match((await q.run(["--yes"])).out, /\.claude\/CLAUDE\.md is left as it is: it imports AGENTS\.md/);
});

test("a CLAUDE file that keeps Claude Code from reading AGENTS.md is named", async (t) => {
  const local = project(t, { "CLAUDE.local.md": "l\n" });
  assert.match((await local.run([])).out, /Claude Code reads CLAUDE\.local\.md and skips AGENTS\.md here\. .*--file CLAUDE\.local\.md\./);
  await local.run(["--yes", "--file", "CLAUDE.local.md"]);
  assert.doesNotMatch((await local.run([])).out, /skips AGENTS\.md/);
  const above = project(t);
  writeFileSync(join(above.base, "CLAUDE.md"), "up\n");
  assert.match((await above.run([])).out, /reads \S+\/CLAUDE\.md and skips AGENTS\.md here\. To reach it too, add a CLAUDE\.md here with the line @AGENTS\.md\./);
  // A CLAUDE.local.md that imports AGENTS.md reaches the note. One that init cannot use does not stop init.
  const imports = project(t, { "CLAUDE.local.md": "@AGENTS.md\n", "AGENTS.md": "a\n" });
  assert.doesNotMatch((await imports.run([])).out, /skips AGENTS\.md/);
  const broken = project(t, { "CLAUDE.local.md": `${NOTE_START}\n`, "AGENTS.md": "a\n" });
  assert.equal((await broken.run(["--yes"])).code, 0);
  const shared = project(t, { "AGENTS.md": "a\n" });
  writeFileSync(join(shared.base, "mine.md"), "m\n");
  symlinkSync(join(shared.base, "mine.md"), join(shared.dir, "CLAUDE.local.md"));
  assert.equal((await shared.run(["--yes"])).code, 0);
  assert.equal(readFileSync(join(shared.base, "mine.md"), "utf8"), "m\n");
  const own = project(t, { "CLAUDE.md": "c\n", "AGENTS.md": "a\n" });
  writeFileSync(join(own.base, "CLAUDE.md"), "up\n");
  assert.doesNotMatch((await own.run([])).out, /skips AGENTS\.md/);
  // The user's own ~/.claude/CLAUDE.md is read together with AGENTS.md.
  const home = project(t);
  mkdirSync(join(home.base, ".claude"));
  writeFileSync(join(home.base, ".claude/CLAUDE.md"), "home\n");
  assert.doesNotMatch((await home.run([], { homes: [home.base] })).out, /skips AGENTS\.md/);
  assert.match((await home.run([])).out, /skips AGENTS\.md/);
});

test("a file that ends inside an open code block or comment gets a warning on the screen", async (t) => {
  for (const s of ["```\ncode\n", "~~~~\n~~~\n", "a\n<!-- open\n", "```js\n``` x\n"]) assert.equal(endsInside(s), true, s);
  for (const s of ["", "a\n", "```\ncode\n```\n", "<!-- a -->\n", "use `<!--` here\n", "```\n<!--\n```\n", "```inline```\n", "- ```js\n  x\n  ```\n", "1. a\n    ```\n    x\n    ```\n", "<!--\n```\n-->\n"]) assert.equal(endsInside(s), false, s);
  const p = project(t, { "AGENTS.md": "```\ncode\n" });
  assert.match((await p.run([])).out, /ends inside a code block or a comment that is not closed/);
  // The note above the open block is read, so an update has no warning.
  const q = project(t, { "AGENTS.md": `${withNote("a\n").replace("- `BLOCK`", "- Old")}\n\`\`\`\nopen\n` });
  assert.doesNotMatch((await q.run([])).out, /not closed/);
});
