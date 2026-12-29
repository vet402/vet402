// The wallet of cd ~ && npx -y vet402@latest wallet: creating it once, showing and restoring the words, and no key or word anywhere else.
// Each test has its own home folder. The keys are made here and thrown away. Failures print names of places, no secrets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { english, generateMnemonic, mnemonicToAccount } from "viem/accounts";
import { createWallet } from "../dist/wallet-cli.js";
import { personTerminal } from "../dist/wallet-terminal.js";
import { parseSecret } from "../dist/wallet-words.js";

const BUILD = fileURLToPath(new URL("../dist", import.meta.url));
const FIXTURE = (name) => fileURLToPath(new URL(`./fixtures/wallet/${name}`, import.meta.url));
// The public test words of Hardhat and Anvil, with their published first account.
const TEST_WORDS = "test test test test test test test test test test test junk";
const TEST_ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const TEST_KEY = `0x${Buffer.from(mnemonicToAccount(TEST_WORDS).getHdKey().privateKey).toString("hex")}`;
const REFUSED = "Recovery words are shown only in a terminal used by a person. Nothing was shown. Ask your user to open a terminal window and run: cd ~ && npx -y vet402@latest wallet backup\n";
const posix = { skip: process.platform === "win32" };

function folder(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "vet402-wallet-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const at = (home, ...rest) => join(home, ".vet402", ...rest);
const wallet = (home, name) => at(home, "wallet", name);
const mode = (path) => statSync(path).mode & 0o7777;
const environment = (home, extra = {}) => ({ PATH: process.env["PATH"], HOME: home, TERM: "xterm-256color", ...extra });
const args = (command, home, build = BUILD) => [FIXTURE("run.mjs"), build, command, home];

function pipe(command, home, { build, env, input, before = [] } = {}) {
  const r = spawnSync(process.execPath, [...before, ...args(command, home, build)], { encoding: "utf8", env: environment(home, env), input: input ?? "" });
  return { code: r.status, signal: r.signal, out: r.stdout, err: r.stderr };
}
function terminal(command, home, steps, { build, env, argv, ...size } = {}) {
  const job = { argv: argv ?? [process.execPath, ...args(command, home, build)], env: environment(home, env), steps, ...size };
  const r = spawnSync("python3", [FIXTURE("terminal.py")], { encoding: "utf8", input: JSON.stringify(job) });
  assert.equal(r.status, 0, r.stderr);
  const result = JSON.parse(r.stdout);
  return { ...result, output: Buffer.from(result.output, "base64").toString("utf8") };
}
function files(dir, prefix = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? [`${prefix}${e.name}/`, ...files(join(dir, e.name), `${prefix}${e.name}/`)] : [`${prefix}${e.name}`]);
}
const snapshot = (home) => files(home).map((f) => (f.endsWith("/") ? f : `${f}:${readFileSync(join(home, f), "hex")}`)).join("|");

const LAST4 = "see the words: ";
const SHOWN = "clear the screen. ";
const HIDDEN = "at the end: ";
const OPEN_SCREEN = "\x1b[?1049h";
const CLOSE_SCREEN = "\x1b[H\x1b[J\x1b[?1049l";

// ---- looking for secrets ----
function secretsOf(home) {
  const read = (name) => (existsSync(wallet(home, name)) ? readFileSync(wallet(home, name), "utf8").trim() : null);
  return { key: read("base.key"), words: read("words") };
}
/** The words of a numbered table, in the order of their numbers. */
const tableWords = (text) => [...text.matchAll(/(\d+)\. ([a-z]+)/g)].sort((a, b) => a[1] - b[1]).map((m) => m[2]).join(" ");
/** Does the text hold the key in any form, or three words in a row, also when they stand in a numbered table? */
function holds(text, { key, words }) {
  const hex = key?.slice(2).toLowerCase();
  if (hex) {
    if (text.toLowerCase().includes(hex)) return true;
    for (const raw of [Buffer.from(hex, "hex"), hex, `0x${hex}`, hex.toUpperCase()]) {
      const encoded = Buffer.from(raw).toString("base64").replace(/=+$/, "");
      if (text.includes(encoded) || text.includes(encoded.replaceAll("+", "-").replaceAll("/", "_"))) return true;
    }
  }
  if (!words) return false;
  const plain = ` ${tableWords(text)} | ${text.toLowerCase().replace(/\x1b\[[?\d;]*[a-z]/g, " ").replace(/[^a-z]+/g, " ")} `;
  const list = words.split(" ");
  return list.slice(2).some((_, i) => plain.includes(` ${list.slice(i, i + 3).join(" ")} `)) || text.includes(Buffer.from(words).toString("base64").slice(0, 40));
}
/** The places that hold a secret: each output given, and every file and file name of the home outside wallet/. */
function leaks(home, outputs, secrets = secretsOf(home)) {
  assert.ok(secrets.key || secrets.words, "there is a secret to look for");
  const found = Object.entries(outputs).filter(([, text]) => holds(text, secrets)).map(([name]) => name);
  for (const f of files(home)) {
    if (f.startsWith(".vet402/wallet/")) continue;
    if (holds(f, secrets) || (!f.endsWith("/") && holds(readFileSync(join(home, f), "latin1"), secrets))) found.push(f.replace(/[0-9a-f]{12}/, "*"));
  }
  return found;
}
const outside = (output) => {
  const from = output.indexOf(OPEN_SCREEN);
  const to = output.lastIndexOf(CLOSE_SCREEN);
  return from === -1 || to < from ? output : output.slice(0, from) + output.slice(to);
};
const shownWords = (output) => tableWords(output.slice(output.indexOf(OPEN_SCREEN)));

// ---- the scenarios of the leak search. The mutations below run through the same ones. ----
// The checksum of 12 words has 4 bits, so one order in 16 is right by chance. One that is wrong is taken.
let WRONG_WORDS;
do WRONG_WORDS = generateMnemonic(english).split(" ").reverse().join(" ");
while ((await parseSecret(WRONG_WORDS)).ok);
const SCENARIOS = {
  create(home, build) {
    const r = pipe("create", home, { build });
    return leaks(home, { stdout: r.out, stderr: r.err });
  },
  createDamaged(home, build) {
    const { key, words } = secretsOf(home);
    writeFileSync(wallet(home, "wallet.json"), key); // JSON.parse quotes what it cannot read
    const r = pipe("create", home, { build });
    assert.match(r.out, /refused/);
    return leaks(home, { stdout: r.out, stderr: r.err }, { key, words });
  },
  backupPipe(home, build) {
    const r = pipe("backup", home, { build });
    return leaks(home, { stdout: r.out, stderr: r.err });
  },
  backupTerminal(home, build) {
    const last4 = JSON.parse(readFileSync(wallet(home, "wallet.json"), "utf8")).address.slice(-4);
    const r = terminal("backup", home, [[LAST4, `${last4}\r`], [SHOWN, "\r"]], { build });
    return leaks(home, { terminal: outside(r.output) });
  },
  restoreWrong(home, build) {
    const typed = { key: null, words: WRONG_WORDS };
    const r = terminal("restore", home, [[HIDDEN, `${WRONG_WORDS}\r`]], { build });
    return leaks(home, { terminal: r.output }, typed);
  },
  restoreWrongKey(home, build) {
    const key = `0x${"f".repeat(63)}e`; // above the order of the curve
    const r = terminal("restore", home, [[HIDDEN, `${key}\r`]], { build });
    return leaks(home, { terminal: r.output }, { key, words: null });
  },
  restoreGood(home, build) {
    const words = generateMnemonic(english);
    const key = `0x${Buffer.from(mnemonicToAccount(words).getHdKey().privateKey).toString("hex")}`;
    rmSync(at(home), { recursive: true });
    const r = terminal("restore", home, [[HIDDEN, `${words}\r`]], { build });
    return leaks(home, { terminal: r.output }, { key, words });
  },
};
async function scenario(t, name, build) {
  const home = folder(t);
  if (name !== "create") assert.equal((await createWallet(home)).status, "created");
  return SCENARIOS[name](home, build);
}

test("leaks: no key and no three words in a row in an output, an error or a file outside wallet/", posix, async (t) => {
  for (const name of Object.keys(SCENARIOS)) assert.deepEqual(await scenario(t, name), [], name);
});

test("leaks: each place is really searched, a mutation that leaks there is found", posix, async (t) => {
  const created = 'return { status: "created", address: secret.address };';
  const say = (stream, text) => `{ process.${stream}.write(${text}); ${created} }`;
  const outsideFile = (text) => `{ writeFileSync(join(home, "npm-debug.log"), ${text}); ${created} }`;
  const cases = [
    ["create", "stdout", "wallet-store.js", created, 'return { status: "created", address: secret.privateKey };'],
    ["create", "stdout", "wallet-store.js", created, say("stdout", "secret.privateKey.slice(2).toUpperCase()")],
    ["create", "stderr", "wallet-store.js", created, say("stderr", 'Buffer.from(secret.privateKey.slice(2), "hex").toString("base64")')],
    ["create", "stderr", "wallet-store.js", created, say("stderr", 'secret.words.split(" ").slice(4, 7).join("\\n")')],
    ["create", "stderr", "wallet-store.js", created, say("stderr", "new Error(secret.words).stack")],
    ["create", "npm-debug.log", "wallet-store.js", created, outsideFile("Buffer.from(secret.privateKey).toString('base64')")],
    ["create", "npm-debug.log", "wallet-store.js", created, outsideFile("secret.words")],
    ["create", ".vet402/.wallet-old-*/base.key", "wallet-store.js", "renameSync(draft, walletDir(home));", 'renameSync(draft, walletDir(home)); mkdirSync(join(base, ".wallet-old-000000000000")); writePrivate(join(base, ".wallet-old-000000000000", "base.key"), secret.privateKey);'],
    ["createDamaged", "stdout", "wallet-store.js", "return null; // JSON.parse quotes its input", "throw new Error(text);", "return refused(errno(e) === \"ELOOP\" ? UNSAFE : DAMAGED);", "return refused(e.message);"],
    ["backupPipe", "stderr", "wallet-commands.js", "if (!tty)\n            return { code: 3, err: BACKUP_REFUSED };", 'if (!tty)\n            return { code: 3, err: String(await readWords(home, (await findWallet(home)).info.address)) };'],
    ["backupTerminal", "terminal", "wallet-commands.js", "session.show(page);", "session.write(words.join(' ')); session.show(page);"],
    ["backupTerminal", "terminal", "wallet-terminal.js", "\\x1b[H\\x1b[J\\x1b[?1049l", "\\x1b[?1049l"],
    ["restoreWrong", "terminal", "wallet-words.js", "return { ok: false, message: WRONG_WORDS };", "return { ok: false, message: text };"],
    ["restoreWrong", "terminal", "wallet-commands.js", "readLine({ echo: false });\n            await", "readLine({ echo: true });\n            await"],
    ["restoreWrongKey", "terminal", "wallet-words.js", "message: WRONG_KEY", "message: privateKey"],
    ["restoreGood", "terminal", "wallet-commands.js", "Wallet restored.", "Wallet restored ${secret.words}."],
  ];
  const viem = dirname(createRequire(import.meta.url).resolve("viem/package.json"));
  for (const [i, [name, place, file, ...edits]] of cases.entries()) {
    const base = folder(t);
    cpSync(BUILD, join(base, "dist"), { recursive: true });
    writeFileSync(join(base, "package.json"), '{"type":"module"}');
    mkdirSync(join(base, "node_modules"));
    symlinkSync(viem, join(base, "node_modules", "viem"));
    let code = readFileSync(join(base, "dist", file), "utf8");
    for (let e = 0; e < edits.length; e += 2) {
      assert.ok(code.includes(edits[e]), `mutation ${i} finds its line`);
      code = code.replace(edits[e], () => edits[e + 1]);
    }
    writeFileSync(join(base, "dist", file), code);
    assert.deepEqual(await scenario(t, name, join(base, "dist")), [place], `mutation ${i} (${name})`);
  }
});

// ---- creating ----
test("create: a new wallet with its permissions under any umask, and the second run keeps it", posix, async (t) => {
  for (const TEST_UMASK of ["000", "022", "777"]) {
    const home = folder(t);
    const r = pipe("create", home, { env: { TEST_UMASK } });
    assert.equal(r.err, "");
    const { status, address, ...rest } = JSON.parse(r.out);
    assert.equal(status, "created");
    assert.deepEqual(rest, {});
    assert.deepEqual(files(home), [".vet402/", ".vet402/wallet/", ".vet402/wallet/base.key", ".vet402/wallet/wallet.json", ".vet402/wallet/words"]);
    for (const dir of [at(home), at(home, "wallet")]) assert.equal(mode(dir), 0o700);
    for (const f of ["base.key", "words", "wallet.json"]) assert.equal(mode(wallet(home, f)), 0o600);
    const { key, words } = secretsOf(home);
    assert.ok(/^0x[0-9a-f]{64}\n$/.test(readFileSync(wallet(home, "base.key"), "utf8")), "base.key is one line");
    assert.ok(words.split(" ").length === 12 && mnemonicToAccount(words).address === address, "12 words for this address");
    assert.ok(`0x${Buffer.from(mnemonicToAccount(words).getHdKey().privateKey).toString("hex")}` === key, "the key is the one of the words");
    const info = JSON.parse(readFileSync(wallet(home, "wallet.json"), "utf8"));
    assert.deepEqual({ ...info, createdAt: "" }, { version: 1, address, createdAt: "", origin: "generated" });
    assert.ok(Math.abs(Date.parse(info.createdAt) - Date.now()) < 60_000);
    const before = snapshot(home);
    assert.deepEqual(await createWallet(home), { status: "kept", address });
    assert.ok(snapshot(home) === before, "nothing changed");
  }
});

test("create: an open ~/.vet402 is closed to other users, and the files in it stay", posix, async (t) => {
  const home = folder(t);
  mkdirSync(at(home));
  chmodSync(at(home), 0o755);
  writeFileSync(at(home, "spend-rules.json"), "{}");
  assert.equal((await createWallet(home)).status, "created");
  assert.equal(mode(at(home)), 0o700);
  assert.equal(readFileSync(at(home, "spend-rules.json"), "utf8"), "{}");
});

test("create: a link or a file in the place of ~/.vet402 or wallet is refused, and nothing is written behind it", posix, async (t) => {
  for (const name of [".vet402", ".vet402/wallet"]) {
    for (const kind of ["link", "dangling", "file"]) {
      const home = folder(t), other = folder(t);
      if (name !== ".vet402") mkdirSync(at(home), { mode: 0o700 });
      if (kind === "file") writeFileSync(join(home, name), "mine");
      else symlinkSync(kind === "link" ? other : join(other, "nowhere"), join(home, name));
      const r = await createWallet(home);
      assert.equal(r.status, "refused", `${name} ${kind}`);
      assert.match(r.message, kind === "file" ? /is not a folder/ : /is a link/);
      assert.deepEqual(readdirSync(other), []);
      assert.equal(files(home).length, name === ".vet402" ? 1 : 2);
    }
  }
});

test("create: 20 processes at once make one wallet", posix, async (t) => {
  const home = folder(t);
  const runs = await Promise.all(Array.from({ length: 20 }, () => new Promise((resolve) => {
    let out = "";
    const child = spawn(process.execPath, args("create", home), { env: environment(home), stdio: ["ignore", "pipe", "inherit"] });
    child.stdout.on("data", (d) => (out += d));
    child.on("close", () => resolve(JSON.parse(out)));
  })));
  assert.equal(runs.filter((r) => r.status === "created").length, 1);
  assert.equal(runs.filter((r) => r.status === "kept").length, 19);
  assert.equal(new Set(runs.map((r) => r.address)).size, 1);
  assert.ok(mnemonicToAccount(secretsOf(home).words).address === runs[0].address, "the words are of this wallet");
  assert.deepEqual(readdirSync(at(home)), ["wallet"]);
});

test("create: killed at any step, a wallet is whole or absent, and the next run completes it", posix, async (t) => {
  let absent = 0, whole = 0;
  for (let step = 1; ; step++) {
    assert.ok(step < 100);
    const home = folder(t);
    const r = pipe("create", home, { before: ["--import", FIXTURE("kill.mjs")], env: { KILL_AT: String(step) } });
    if (r.signal === null) {
      assert.equal(JSON.parse(r.out).status, "created");
      break;
    }
    assert.equal(r.signal, "SIGKILL");
    assert.equal(r.out, "");
    const exists = existsSync(at(home, "wallet"));
    exists ? whole++ : absent++;
    const next = await createWallet(home);
    assert.equal(next.status, exists ? "kept" : "created", `step ${step}`);
    assert.ok(mnemonicToAccount(secretsOf(home).words).address === next.address, `step ${step}`);
    assert.deepEqual(readdirSync(at(home)), ["wallet"], `step ${step}`);
  }
  assert.ok(absent >= 15 && whole >= 1, `${absent} absent, ${whole} whole`);
});

test("create: the drafts of killed runs go, and the draft of a running one stays", posix, async (t) => {
  const home = folder(t);
  await createWallet(home);
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  const running = `.wallet-${process.pid}-000000000000`;
  for (const name of [".wallet-old-000000000000", `.wallet-${dead}-000000000000`, running, ".wallet-mine"]) {
    mkdirSync(at(home, name));
    writeFileSync(at(home, name, "base.key"), "x");
  }
  assert.equal((await createWallet(home)).status, "kept");
  assert.deepEqual(readdirSync(at(home)).sort(), [running, ".wallet-mine", "wallet"].sort());
});

test("create: a wallet that cannot be read is refused and stays byte for byte", posix, async (t) => {
  const damage = {
    empty: (home) => { for (const f of readdirSync(at(home, "wallet"))) unlinkSync(wallet(home, f)); },
    "no key": (home) => unlinkSync(wallet(home, "base.key")),
    "no info": (home) => unlinkSync(wallet(home, "wallet.json")),
    "half a key": (home) => writeFileSync(wallet(home, "base.key"), "0x1234"),
    "zero key": (home) => writeFileSync(wallet(home, "base.key"), `0x${"0".repeat(64)}\n`),
    "another key": (home) => writeFileSync(wallet(home, "base.key"), `${TEST_KEY}\n`),
    "open key": (home) => chmodSync(wallet(home, "base.key"), 0o644),
    "open folder": (home) => chmodSync(at(home, "wallet"), 0o777),
    "linked key": (home) => {
      cpSync(wallet(home, "base.key"), join(home, "key"));
      chmodSync(join(home, "key"), 0o600);
      unlinkSync(wallet(home, "base.key"));
      symlinkSync(join(home, "key"), wallet(home, "base.key"));
    },
  };
  for (const [name, change] of Object.entries(damage)) {
    const home = folder(t);
    await createWallet(home);
    change(home);
    const before = snapshot(home);
    const r = await createWallet(home);
    assert.equal(r.status, "refused", name);
    assert.ok(snapshot(home) === before, name);
  }
});

test("Windows: nothing is written", posix, (t) => {
  const home = folder(t);
  const text = "Native Windows is not supported yet. Use WSL. Nothing was written.";
  const env = { TEST_PLATFORM: "win32" };
  assert.deepEqual(JSON.parse(pipe("create", home, { env }).out), { status: "refused", message: text, reason: "windows" });
  for (const command of ["backup", "restore"]) {
    const r = pipe(command, home, { env });
    assert.deepEqual([r.code, r.out, r.err], [3, "", `${text}\n`]);
  }
  assert.deepEqual(readdirSync(home), []);
});

// ---- the words ----
test("words: the standard test words give the published address, and the checksum agrees with viem on 100 phrases", async () => {
  const known = await parseSecret(`  ${TEST_WORDS.toUpperCase().replaceAll(" ", " \n ")} `);
  assert.ok(known.ok && known.secret.address === TEST_ADDRESS);
  for (let i = 0; i < 100; i++) {
    const words = generateMnemonic(english, i % 2 ? 256 : 128);
    const r = await parseSecret(words);
    assert.ok(r.ok && r.secret.words === words, "accepted");
  }
  // 1 of 16 changes of the last word passes a checksum of 4 bits: 128 of the 2048 words.
  let valid = 0;
  for (const last of english) if ((await parseSecret(`${"test ".repeat(11)}${last}`)).ok) valid++;
  assert.equal(valid, 128);
  for (const last of english.slice(0, 256)) assert.equal((await parseSecret(`zzzz ${"test ".repeat(10)}${last}`)).ok, false);
  for (const bad of ["", "test", "test ".repeat(12), `${"test ".repeat(11)}zzzz`, "test ".repeat(15), TEST_KEY.slice(2), `${TEST_KEY}0`, `0x${"0".repeat(64)}`]) {
    assert.equal((await parseSecret(bad)).ok, false);
  }
});

test("backup, then restore in another home: the same address, key and words", posix, async (t) => {
  const one = folder(t), two = folder(t);
  const { address } = await createWallet(one);
  const shown = terminal("backup", one, [[LAST4, `${address.slice(-4).toLowerCase()}\r`], [SHOWN, "\r"]]);
  assert.deepEqual([shown.code, shown.restored, shown.left], [0, true, 0]);
  assert.ok(shown.output.startsWith("\x1b[?2004hUse a terminal window that no AI agent can read. Write the words on paper. Anyone who has them can spend the money."));
  const words = shownWords(shown.output);
  assert.ok(words === secretsOf(one).words, "the 12 words are shown in order");
  // The words are on the second screen, which is erased before the first one comes back.
  assert.equal(shown.output.split(OPEN_SCREEN).length, 2);
  assert.equal(shown.output.split(CLOSE_SCREEN).length, 2);
  assert.ok(!holds(outside(shown.output), secretsOf(one)));
  assert.match(outside(shown.output), /The words were cleared from the screen\.\r\n$/);

  const back = terminal("restore", two, [[HIDDEN, `${words}\r`]]);
  assert.deepEqual([back.code, back.restored], [0, true]);
  assert.ok(back.output.includes(`Address   ${address}`));
  assert.match(back.output, /The 24-hour total starts again on this computer\./);
  assert.doesNotMatch(back.output, /Protect/);
  for (const f of ["base.key", "words"]) {
    assert.ok(readFileSync(wallet(two, f)).equals(readFileSync(wallet(one, f))), f);
    assert.equal(mode(wallet(two, f)), 0o600);
  }
  assert.equal(JSON.parse(readFileSync(wallet(two, "wallet.json"), "utf8")).origin, "restored_words");
  assert.deepEqual(await createWallet(two), { status: "kept", address });
});

test("backup: refused without a word for a pipe, a file, CI and the marks of AI apps", posix, async (t) => {
  const home = folder(t);
  await createWallet(home);
  const last4 = JSON.parse(readFileSync(wallet(home, "wallet.json"), "utf8")).address.slice(-4);
  const r = pipe("backup", home, { input: `${last4}\n\n` });
  assert.deepEqual([r.code, r.out, r.err], [3, "", REFUSED]);
  const steps = [[LAST4, `${last4}\r`], [SHOWN, "\r"]];
  for (const env of [{ CI: "true" }, { CLAUDECODE: "1" }, { CURSOR_AGENT: "1" }, { TERM: "dumb" }]) {
    const shown = terminal("backup", home, steps, { env });
    assert.deepEqual([shown.code, shown.output], [3, REFUSED.replace("\n", "\r\n")], JSON.stringify(env));
  }
  for (const [redirect, output] of [[`> "${home}/f"`, REFUSED], [`2> "${home}/f"`, ""], ["< /dev/null", REFUSED], ["| cat", REFUSED]]) {
    const command = [process.execPath, ...args("backup", home)].map((a) => `"${a}"`).join(" ");
    const shown = terminal("backup", home, steps, { argv: ["sh", "-c", `${command} ${redirect}`] });
    assert.equal(shown.output, output.replace("\n", "\r\n"), redirect);
  }
  assert.equal(readFileSync(join(home, "f"), "utf8"), REFUSED);
});

test("backup: every mark stops it before the terminal is opened", () => {
  const tty = { isTTY: true, setRawMode() {}, destroy() {} };
  const io = (env, more = {}) => ({ stdin: tty, stdout: tty, stderr: tty, env: { TERM: "xterm", ...env }, openTty: () => ({ input: tty, output: tty }), ...more });
  assert.ok(personTerminal(io({})));
  assert.ok(personTerminal(io({ CI: "false", CLAUDE_CODE_MAX_OUTPUT_TOKENS: "1" })));
  const never = { openTty: () => assert.fail("opened") };
  for (const name of ["CI", "AI_AGENT", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CURSOR_AGENT", "CODEX_CI", "CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED", "CODEX_THREAD_ID", "GEMINI_CLI"]) {
    assert.equal(personTerminal(io({ [name]: "1" }, never)), null, name);
  }
  for (const stream of ["stdin", "stdout", "stderr"]) assert.equal(personTerminal(io({}, { ...never, [stream]: {} })), null, stream);
  assert.equal(personTerminal(io({ TERM: "" }, never)), null);
  assert.equal(personTerminal(io({}, { openTty: () => null })), null);
});

test("backup: a wrong address, Ctrl-C, a small window, broken words and an imported key show nothing", posix, async (t) => {
  const home = folder(t);
  const { address } = await createWallet(home);
  const good = [[LAST4, `${address.slice(-4)}\r`], [SHOWN, "\r"]];
  const none = (r, code, text) => {
    assert.deepEqual([r.code, r.restored], [code, true]);
    assert.ok(!r.output.includes(OPEN_SCREEN) && !holds(r.output, secretsOf(home)), "nothing is shown");
    assert.ok(r.output.includes(text), text);
  };
  none(terminal("backup", home, [[LAST4, `${address.slice(-4) === "0000" ? "1111" : "0000"}\r`]]), 3, "Nothing was shown.");
  none(terminal("backup", home, [[LAST4, "\r"]]), 3, "Nothing was shown.");
  none(terminal("backup", home, [[LAST4, "\x03"]]), 2, "Nothing was shown.");
  none(terminal("backup", home, good, { rows: 6 }), 3, "Make the terminal window larger");
  // Words of another wallet would be worse than none.
  writeFileSync(wallet(home, "words"), `${TEST_WORDS}\n`);
  const other = terminal("backup", home, good);
  assert.ok(!other.output.includes("junk"));
  none(other, 3, "could not be read");

  const imported = folder(t);
  assert.equal(terminal("restore", imported, [[HIDDEN, `${TEST_KEY}\r`]]).code, 0);
  assert.equal(existsSync(wallet(imported, "words")), false);
  assert.equal(JSON.parse(readFileSync(wallet(imported, "wallet.json"), "utf8")).address, TEST_ADDRESS);
  const r = terminal("backup", imported, good);
  assert.equal(r.code, 0);
  assert.match(r.output, /You imported this key\. Keep your original copy\./);
  assert.ok(!holds(r.output, { key: TEST_KEY, words: null }));
  const empty = folder(t);
  assert.match(terminal("backup", empty, good).output, /No wallet was found/);
  assert.deepEqual(readdirSync(empty), []);
});

test("backup: a signal or a closed window while the words are shown erases them and restores the terminal", posix, async (t) => {
  const home = folder(t);
  const { address } = await createWallet(home);
  const open = [LAST4, `${address.slice(-4)}\r`];
  for (const signal of [2, 15, 1]) {
    const r = terminal("backup", home, [open, [SHOWN, { signal }]]);
    assert.deepEqual([r.code, r.restored], [-signal, true]);
    assert.ok(r.output.includes(CLOSE_SCREEN) && !holds(outside(r.output), secretsOf(home)), `signal ${signal}`);
  }
  assert.ok(terminal("backup", home, [open, [SHOWN, "\x03"]]).output.includes(CLOSE_SCREEN));
  assert.notEqual(terminal("backup", home, [open, [SHOWN, { hangup: true }]]).code, "timeout");
});

test("restore: refused without a terminal, and Ctrl-C or a signal leaves nothing behind", posix, async (t) => {
  const home = folder(t);
  const refused = "Recovery words are entered only in a terminal used by a person. Nothing was written. Ask your user to open a terminal window and run: cd ~ && npx -y vet402@latest wallet restore\n";
  const r = pipe("restore", home, { input: `${TEST_WORDS}\n` });
  assert.deepEqual([r.code, r.out, r.err], [3, "", refused]);
  assert.equal(terminal("restore", home, [], { env: { CLAUDECODE: "1" } }).output, refused.replace("\n", "\r\n"));
  for (const [act, code] of [["test test test\x03", 2], [{ signal: 2 }, -2], [{ signal: 15 }, -15]]) {
    const stopped = terminal("restore", home, [[HIDDEN, act]]);
    assert.deepEqual([stopped.code, stopped.restored], [code, true]);
    assert.doesNotMatch(stopped.output, /test/);
  }
  assert.deepEqual(readdirSync(home), []);
});

test("restore: wrong words, a wrong count and a wrong key are refused, and what was typed stays hidden", posix, (t) => {
  const home = folder(t);
  for (const typed of ["test ".repeat(12), `${"test ".repeat(11)}zzzz`, "test ".repeat(11), `0x${"0".repeat(64)}`, "0x1234", ""]) {
    const r = terminal("restore", home, [[HIDDEN, `${typed}\r`]]);
    assert.deepEqual([r.code, r.restored], [3, true]);
    assert.match(r.output, /Nothing was written\.\r\n$/);
    assert.doesNotMatch(r.output, /test|zzzz|0x[01]/);
  }
  assert.deepEqual(readdirSync(home), []);
});

test("restore: corrections and a paste with line breaks work, and the rest of a paste does not reach the shell", posix, (t) => {
  const words = TEST_WORDS.split(" ");
  for (const typed of [`wrong\x15${TEST_WORDS}x\x7f\x1b[D\r`, `\x1b[200~${words.join("\r")}\r\x1b[201~\r`]) {
    const home = folder(t);
    const r = terminal("restore", home, [[HIDDEN, typed]]);
    assert.equal(r.code, 0);
    assert.ok(r.output.includes(TEST_ADDRESS));
    assert.doesNotMatch(r.output, /junk/);
  }
  const home = folder(t);
  const command = [process.execPath, ...args("restore", home)].map((a) => `"${a}"`).join(" ");
  // Without the marks of a paste the first line break is Enter. The second part arrives a moment later.
  const parts = [[HIDDEN, `${words.slice(0, 6).join("\r")}\r`], ["", `${words.slice(6).join("\r")}\r`]];
  const r = terminal("restore", home, parts, { argv: ["bash", "-c", `${command}; read -t 1 rest; echo "left:\${#rest}"`] });
  assert.match(r.output, /left:0\r\n$/);
  assert.doesNotMatch(r.output, /test/);
});

test("restore: the same address changes nothing, and another or a damaged wallet stays as it is", posix, async (t) => {
  const home = folder(t);
  const { address } = await createWallet(home);
  const { words, key } = secretsOf(home);
  const before = snapshot(home);
  for (const typed of [words, key]) {
    const same = terminal("restore", home, [[HIDDEN, `${typed}\r`]]);
    assert.equal(same.code, 0);
    assert.ok(same.output.includes(`Wallet found. Address ${address} was kept.`));
  }
  const other = terminal("restore", home, [[HIDDEN, `${TEST_WORDS}\r`]]);
  assert.equal(other.code, 3);
  assert.ok(other.output.includes(`Its address is ${address}. It was not changed`));
  assert.ok(snapshot(home) === before, "nothing changed");
  writeFileSync(wallet(home, "base.key"), "broken");
  const damaged = snapshot(home);
  const r = terminal("restore", home, [[HIDDEN, `${words}\r`]]);
  assert.deepEqual([r.code, r.left], [3, 1]);
  assert.ok(snapshot(home) === damaged, "the damaged wallet stays");
  assert.ok(lstatSync(at(home, "wallet")).isDirectory());
});
