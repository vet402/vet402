// cd ~ && npx -y vet402@latest setup and wallet. Each test has its own home folder and its own stand-ins for claude, codex and npx.
// The home of the person who runs the tests is not read or written.
import { after, test } from "node:test";
import fs from "node:fs";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { MCP_SERVER_VERSION, changeApp, serverEntry, withServer, withoutServer } from "../dist/setup-apps.js";
import { runSetup, runWallet } from "../dist/setup.js";
import { walletPaths } from "@vet402/sdk/wallet";

const HERE = dirname(fileURLToPath(import.meta.url));
const DRIVE = join(HERE, "fixtures/setup/drive.mjs");
const PROGRAM = join(HERE, "fixtures/setup/program.mjs");
const GUARD = new URL("./fixtures/setup/guard.mjs", import.meta.url).href;
const CONNECTIONS = join(mkdtempSync(join(tmpdir(), "vet402-net-")), "connections");
after(() => rmSync(dirname(CONNECTIONS), { recursive: true, force: true }));
const DESKTOP = `${process.platform === "darwin" ? "Library/Application Support" : ".config"}/Claude/claude_desktop_config.json`;
const unix = { skip: process.platform === "win32" && "setup refuses Windows" };
/** Everything that setup and wallet printed in this file. The last test reads it. */
const SCREENS = [];
const sink = () => { let t = ""; return { write: (s) => { t += s; return true; }, get text() { return t; } }; };

/** A home folder with a space, both quotes and a dollar sign in its path. */
function computer(t, { clis = ["claude", "codex"], files = {}, home: name = `my "home" it's $x` } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "vet402-setup-")));
  t.after(() => {
    spawnSync("chmod", ["-R", "u+rwX", base]);
    rmSync(base, { recursive: true, force: true });
  });
  const home = join(base, name);
  const bin = join(base, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  for (const p of ["npx", ...clis]) {
    copyFileSync(PROGRAM, join(bin, p));
    chmodSync(join(bin, p), 0o755);
  }
  const put = (file, body) => {
    mkdirSync(dirname(join(home, file)), { recursive: true });
    writeFileSync(join(home, file), body);
  };
  for (const [file, body] of Object.entries(files)) put(file, body);
  const env = (more = {}) => ({ HOME: home, PATH: `${bin}:/usr/bin:/bin`, TMPDIR: base, NODE_OPTIONS: `--import=${GUARD}`, VET402_TEST_CONNECTIONS: CONNECTIONS, VET402_PAYMENT_RPC_URL: "http://127.0.0.1:9", ...more });
  const finish = (r) => {
    SCREENS.push(r.stdout + r.stderr);
    return { code: r.status, signal: r.signal, out: r.stdout, err: r.stderr };
  };
  return {
    base, home, bin, put, env,
    has: (file) => existsSync(join(home, file)),
    text: (file) => readFileSync(join(home, file), "utf8"),
    json: (file) => JSON.parse(readFileSync(join(home, file), "utf8")),
    mode: (value) => writeFileSync(join(base, "mode"), value),
    calls: () => (existsSync(join(base, "calls.jsonl")) ? readFileSync(join(base, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []),
    run: (argv, more) => finish(spawnSync(process.execPath, [DRIVE, ...argv], { encoding: "utf8", cwd: base, env: env(more) })),
    start: (argv, more) => new Promise((resolve) => {
      const c = spawn(process.execPath, [DRIVE, ...argv], { cwd: base, env: env(more), stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      c.stdout.on("data", (d) => (stdout += d));
      c.stderr.on("data", (d) => (stderr += d));
      c.on("close", (status, signal) => resolve(finish({ status, signal, stdout, stderr })));
    }),
    /** In this process, as if somebody sat at the terminal. */
    talk: async (argv, answer) => {
      const out = sink(), err = sink();
      let asked = "";
      const code = await runSetup(argv, out, err, { home, env: env(), interactive: true, ask: async (q) => { asked += q; return answer; } });
      return { code, out: out.text, err: err.text, asked };
    },
  };
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? [p, ...walk(p)] : [p];
  });
}
/** Names, modes, times and contents of everything in a folder. */
function hash(dir) {
  const h = createHash("sha256");
  for (const p of walk(dir).sort()) {
    const st = lstatSync(p);
    h.update(`${relative(dir, p)} ${st.mode} ${st.isDirectory() ? "" : st.mtimeMs}\n`);
    if (st.isFile()) h.update(readFileSync(p));
  }
  return h.digest("hex");
}
const address = (c) => c.json(".vet402/wallet/wallet.json").address;
const CURSOR = { ".cursor/mcp.json": '{\n  "mcpServers": {}\n}\n' };

const PLAN = `vet402 setup

This will:
  1. Create a wallet on this computer: ~/.vet402/wallet
  2. Set spending limits: $0.50 per payment, $2.00 per 24 hours
     Allowed sellers: Any seller
  3. Add the server "vet402-wallet" to: Claude Code, Cursor
  4. Download the server from npm, start it once and read the balance from a public Base RPC. The RPC operator can see the address. Nothing is signed.
The key stays on this computer. vet402 never receives it and cannot recover it.
Programs that run as your user, including AI agents, can read the key and spend without these limits.
Keep only a small amount in this wallet.
`;
const SAVED = (a) => `Wallet saved. Address ${a}. Checking the server now. This can take up to 3 minutes. If this command is cut off, run it again.
`;
const BACKUP = "Save your recovery words. Do this yourself, not through an AI agent: cd ~ && npx -y vet402@latest wallet backup";
const ADD_MONEY = `Add money: send USDC on the Base network to the full address above.
     In your exchange or wallet, choose "Base" as the network. Do not choose Ethereum or another network.
     Send 1 USDC first, then add more, up to 5 USDC in total. To see it arrive, run: cd ~ && npx -y vet402@latest wallet
     No ETH is needed to pay. Tokens sent on another network do not show up here and may be lost.`;
const QUOTE = '"Use vet402 to get a quote for a weather API. Do not buy."';
const DONE = (a) => `${SAVED(a)}
Wallet ready.
  Address   ${a}
  Network   Base. Send USDC on Base only.
  Limits    $0.50 per payment, $2.00 per 24 hours
  Sellers   Any seller
  Apps      Claude Code: added. Cursor: added.
  Check     The server started and read the wallet. Nothing was signed.

Next:
  1. ${BACKUP}
  2. ${ADD_MONEY}
  3. Restart your app and ask: ${QUOTE}
`;

test("1. --yes prints the plan and the result word for word, exit 0", unix, (t) => {
  const c = computer(t, { clis: ["claude"], files: CURSOR });
  const r = c.run(["setup", "--yes"]);
  assert.equal(r.err, "");
  assert.equal(r.out, `${PLAN}\n${DONE(address(c))}`);
  assert.equal(r.code, 0);
});

test("1. in a terminal: one question, y writes, anything else does not", unix, async (t) => {
  const c = computer(t, { clis: ["claude"], files: CURSOR });
  const before = hash(c.home);
  for (const a of ["", "n", "yep"]) {
    const r = await c.talk([], a);
    assert.equal(r.asked, "Set this up? [y/N] ");
    assert.equal(r.out, `${PLAN}\nNothing was written.\n`);
    assert.equal(r.code, 2);
  }
  assert.equal(hash(c.home), before);
  const r = await c.talk([], "y");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.startsWith(`${PLAN}\n`));
  assert.ok(r.out.endsWith(DONE(address(c))));
});

test("1. a second run says what was found and kept", unix, (t) => {
  const c = computer(t, { clis: ["claude"], files: CURSOR });
  c.run(["setup", "--yes"]);
  const r = c.run(["setup", "--yes"]);
  assert.equal(r.code, 0);
  assert.ok(r.out.includes(`Wallet found. Address ${address(c)} was kept.\nLimits found. They were not changed.\n`));
  assert.ok(r.out.includes("Claude Code: already set up. Cursor: already set up."));
  assert.doesNotMatch(r.out, /Create a wallet|Set spending limits|Add the server/);
});

test("1. native Windows is refused before anything else", async () => {
  const out = sink(), err = sink();
  assert.equal(await runSetup(["--yes"], out, err, { platform: "win32", home: "/nowhere" }), 3);
  assert.equal(err.text, "Native Windows is not supported yet. Use WSL. Nothing was written.\n");
});

const PTY = `
import os, pty, select, sys, time
send, argv = sys.argv[1].encode().decode("unicode_escape").encode(), sys.argv[2:]
pid, fd = pty.fork()
if pid == 0: os.execvp(argv[0], argv)
seen, sent, end = b"", False, time.time() + 60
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
test("1. a real terminal: y sets up, and Enter and Ctrl-C do not", { skip: !hasPty && "python3 with pty is not here" }, (t) => {
  for (const [send, code] of [["y\\r", 0], ["\\r", 2], ["\\x03", 2]]) {
    const c = computer(t, { files: CURSOR });
    const r = spawnSync("python3", ["-c", PTY, send, process.execPath, DRIVE, "setup"], { encoding: "utf8", env: c.env() });
    assert.equal(r.status, code, r.stdout + r.stderr);
    assert.match(r.stdout, /Set this up\? \[y\/N\] /);
    assert.equal(c.has(".vet402"), code === 0);
    assert.equal(/Wallet ready\./.test(r.stdout), code === 0);
  }
});

test("2. without --yes and without a terminal, and with --dry-run, not one byte changes and no program starts", unix, (t) => {
  const c = computer(t, { files: { ...CURSOR, ".claude.json": "{}", ".codex/config.toml": "" } });
  const before = hash(c.home);
  const asked = c.run(["setup"]);
  assert.equal(asked.code, 2);
  assert.ok(asked.out.endsWith("\nNothing was written. Show this plan to your user. Once they agree, run: cd ~ && npx -y vet402@latest setup --yes\n"));
  const flagged = c.run(["setup", "--app", "cursor", "--per-payment", "0.25", "--per-day=1"]);
  assert.ok(flagged.out.endsWith("run: cd ~ && npx -y vet402@latest setup --yes --app cursor --per-payment 0.25 --per-day 1\n"));
  const dry = c.run(["setup", "--dry-run"]);
  assert.equal(dry.code, 0);
  assert.ok(dry.out.endsWith("\nDry run. Nothing was written.\n"));
  assert.equal(hash(c.home), before);
  assert.deepEqual(c.calls(), []);
});

test("2. limits: the range, the form, and no raise without a person who answers", unix, async (t) => {
  const c = computer(t, { files: CURSOR });
  const before = hash(c.home);
  const bad = ["1e-1", "1e0", "0", "0.00", "-1", "+1", "1.01", "2", "0.505", ".5", "1.", "0x1", "NaN", "Infinity", "", " 0.5", "0,5", "$0.50", "١"];
  for (const v of bad) {
    const r = c.run(["setup", "--yes", `--per-payment=${v}`]);
    assert.equal(r.code, 3, v);
    assert.match(r.err, /Nothing was written\.\n$/, v);
    assert.equal((await c.talk([`--per-payment=${v}`], "y")).code, 3, v);
  }
  for (const v of ["10.01", "11", "1e1", "100"]) assert.equal((await c.talk([`--per-day=${v}`], "y")).code, 3, v);
  assert.equal((await c.talk(["--per-payment", "0.50", "--per-day", "0.40"], "y")).code, 3);
  for (const argv of [["--per-payment", "0.51"], ["--per-day", "2.01"]]) {
    for (const more of [["--yes"], [], ["--dry-run"]]) assert.equal(c.run(["setup", ...argv, ...more]).code, 3, String([argv, more]));
    assert.equal((await c.talk([...argv, "--yes"], "y")).code, 3, "--yes skips the question");
  }
  assert.equal(hash(c.home), before);
  const raised = await c.talk(["--per-payment", "1", "--per-day", "10"], "y");
  assert.equal(raised.code, 0, raised.err);
  assert.match(raised.out, /2\. Set spending limits: \$1\.00 per payment, \$10\.00 per 24 hours/);
  assert.deepEqual(c.json(".vet402/spend-rules.json"), { version: 1, rules: { maxPerTxUsd: 1, maxPerDayUsd: 10 } });
});

test("2. lower limits are allowed without a terminal. Unknown flags are a usage error", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  for (const argv of [["--force"], ["--app"], ["--yes", "--dry-run"], ["--remove", "--per-day", "1"], ["--remove", "--allow-host", "x.example"], ["--yes=1"], ["--per-day", "1", "--per-day", "2"]]) {
    const r = c.run(["setup", ...argv]);
    assert.equal(r.code, 3, String(argv));
    assert.match(r.err, /^usage: cd ~ && npx -y vet402@latest setup/);
  }
  assert.equal(c.run(["setup", "--yes", "--per-payment", "0.10", "--per-day", "0.30"]).code, 0);
  assert.deepEqual(c.json(".vet402/spend-rules.json").rules, { maxPerTxUsd: 0.1, maxPerDayUsd: 0.3 });
  assert.equal(statSync(join(c.home, ".vet402/spend-rules.json")).mode & 0o777, 0o600);
  assert.equal(statSync(join(c.home, ".vet402")).mode & 0o777, 0o700);
});

test("2e. with existing limits, --allow-host shows stored sellers in the plan and the hand-add line before consent", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  assert.equal(c.run(["setup", "--yes", "--allow-host", "api.exa.ai"]).code, 0);
  const dry = c.run(["setup", "--dry-run", "--allow-host", "other.example"]);
  assert.equal(dry.code, 0);
  assert.match(dry.out, /Allowed sellers: api\.exa\.ai/);
  assert.doesNotMatch(dry.out, /Allowed sellers: other\.example/);
  assert.match(dry.out, /--allow-host does not change allowHosts/);
  assert.match(dry.out, /"allowHosts": \["other\.example"\]/);
  const plain = c.run(["setup", "--allow-host", "other.example"]);
  assert.equal(plain.code, 2);
  assert.match(plain.out, /Allowed sellers: api\.exa\.ai/);
  assert.match(plain.out, /--allow-host does not change allowHosts/);
});

test("2f. broken allowHosts in an existing file shows could not be read in the plan", unix, (t) => {
  const badStar = (allowHosts) =>
    JSON.stringify({ version: 1, rules: { maxPerTxUsd: 0.5, maxPerDayUsd: 2, allowHosts } }, null, 2) + "\n";
  for (const [label, body] of [
    ["*.com", badStar(["*.com"])],
    ["mixed types", badStar(["api.exa.ai", 1])],
    ["another field is broken", JSON.stringify({ version: 1, rules: { maxPerTxUsd: 0.5, maxPerDayUsd: 2, allowHosts: ["api.exa.ai"], denyPayTo: [1] } })],
    ["another field is broken, no list", JSON.stringify({ version: 1, rules: { maxPerTxUsd: 0.5, maxPerDayUsd: 2, denyPayTo: [1] } })],
  ]) {
    const c = computer(t, { files: { ...CURSOR, ".vet402/spend-rules.json": body } });
    mkdirSync(join(c.home, ".vet402/wallet"), { recursive: true });
    c.put(".vet402/wallet/wallet.json", '{"address":"0x' + "11".repeat(20) + '","createdAt":"2026-01-01T00:00:00.000Z"}\n');
    c.put(".vet402/wallet/base.key", "0x" + "22".repeat(32));
    const dry = c.run(["setup", "--dry-run", "--allow-host", "evil.example"]);
    assert.equal(dry.code, 0, label);
    assert.match(dry.out, /Allowed sellers: could not be read/);
    assert.doesNotMatch(dry.out, /Allowed sellers: (?:\*\.com|api\.exa\.ai)/);
    assert.doesNotMatch(dry.out, /Allowed sellers: Any seller/);
    const plain = c.run(["setup", "--allow-host", "evil.example"]);
    assert.equal(plain.code, 2, label);
    assert.match(plain.out, /Allowed sellers: could not be read/);
  }
});

test("2g. first setup dry-run with --allow-host previews flags as the seller list", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  const dry = c.run(["setup", "--dry-run", "--allow-host", "api.exa.ai"]);
  assert.equal(dry.code, 0);
  assert.match(dry.out, /Allowed sellers: api\.exa\.ai/);
  assert.doesNotMatch(dry.out, /Allowed sellers: Any seller/);
});

test("2h. --no-approval-link shows Approval links: off in the plan before consent", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  const withFlag = c.run(["setup", "--dry-run", "--no-approval-link"]);
  assert.equal(withFlag.code, 0);
  assert.match(withFlag.out, /Approval links: off/);
  assert.equal(c.run(["setup", "--yes", "--no-approval-link"]).code, 0);
  const carry = c.run(["setup", "--dry-run"]);
  assert.equal(carry.code, 0);
  assert.match(carry.out, /Approval links: off/);
});

test("2i. the plan does not promise approval links off for an entry the user changed", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  assert.equal(c.run(["setup", "--yes"]).code, 0);
  const settings = c.json(".cursor/mcp.json");
  settings.mcpServers["vet402-wallet"].env.VET402_APPROVAL_LINK = "on";
  c.put(".cursor/mcp.json", JSON.stringify(settings));
  const dry = c.run(["setup", "--dry-run", "--no-approval-link"]);
  assert.equal(dry.code, 0);
  assert.match(dry.out, /Approval links: off in the entries that setup writes\. An entry you changed by hand stays as it is\./);
  assert.equal(c.json(".cursor/mcp.json").mcpServers["vet402-wallet"].env.VET402_APPROVAL_LINK, "on");
});

test("2b. --allow-host writes allowHosts on first setup only; bad host is rejected", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  const bad = c.run(["setup", "--yes", "--allow-host", "*.com"]);
  assert.equal(bad.code, 3);
  assert.match(bad.err, /not a valid hostname/);
  const ok = c.run(["setup", "--yes", "--allow-host", "api.exa.ai", "--allow-host", "*.seller.example"]);
  assert.equal(ok.code, 0, ok.err);
  assert.deepEqual(c.json(".vet402/spend-rules.json").rules.allowHosts, ["api.exa.ai", "*.seller.example"]);
  const before = c.text(".vet402/spend-rules.json");
  const again = c.run(["setup", "--yes", "--allow-host", "other.example"]);
  assert.equal(again.code, 3);
  assert.equal(c.text(".vet402/spend-rules.json"), before);
  assert.match(again.out, /allowHosts was not added/);
  assert.match(again.out, /"allowHosts": \["other\.example"\]/);
});

test("2c. --no-approval-link registers VET402_APPROVAL_LINK=off on the MCP server", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  assert.equal(c.run(["setup", "--yes", "--no-approval-link"]).code, 0);
  assert.equal(c.json(".cursor/mcp.json").mcpServers["vet402-wallet"].env.VET402_APPROVAL_LINK, "off");
});

test("2d. approval link env: four setup paths", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  assert.equal(c.run(["setup", "--yes", "--no-approval-link"]).code, 0);
  assert.equal(c.json(".cursor/mcp.json").mcpServers["vet402-wallet"].env.VET402_APPROVAL_LINK, "off");
  assert.equal(c.run(["setup", "--yes"]).code, 0);
  assert.equal(c.json(".cursor/mcp.json").mcpServers["vet402-wallet"].env.VET402_APPROVAL_LINK, "off");
  const c2 = computer(t, { files: CURSOR });
  assert.equal(c2.run(["setup", "--yes"]).code, 0);
  assert.equal(c2.json(".cursor/mcp.json").mcpServers["vet402-wallet"].env.VET402_APPROVAL_LINK, undefined);
  assert.equal(c2.run(["setup", "--yes", "--no-approval-link"]).code, 0);
  assert.equal(c2.json(".cursor/mcp.json").mcpServers["vet402-wallet"].env.VET402_APPROVAL_LINK, "off");
  c2.run(["setup", "--yes"]);
  const entry = c2.json(".cursor/mcp.json").mcpServers["vet402-wallet"];
  c2.put(".cursor/mcp.json", `${JSON.stringify({ mcpServers: { "vet402-wallet": { ...entry, env: { ...entry.env, VET402_APPROVAL_LINK: "on" } } } }, null, 2)}\n`);
  const edited = c2.run(["setup", "--yes", "--no-approval-link"]);
  assert.equal(edited.code, 3);
  assert.match(edited.out, /changed by hand|approval links stay on/);
  assert.equal(c2.json(".cursor/mcp.json").mcpServers["vet402-wallet"].env.VET402_APPROVAL_LINK, "on");
});

test("3. a second setup leaves the wallet, the limits and every other setting as they are, also with other limits asked for", unix, (t) => {
  const c = computer(t, { files: { ".claude.json": '{"numStartups":3,"mcpServers":{"x":{"type":"http","url":"https://x"}}}', [DESKTOP]: '{"globalShortcut":"","mcpServers":{"a":{"command":"b"}}}', ...CURSOR } });
  const first = c.run(["setup", "--yes"]);
  assert.equal(first.code, 0, first.out + first.err);
  const files = [".vet402/wallet/base.key", ".vet402/wallet/words", ".vet402/wallet/wallet.json", ".vet402/spend-rules.json", ".claude.json", ".codex/fake.json", DESKTOP, ".cursor/mcp.json"].filter((f) => c.has(f));
  assert.equal(files.length, 8);
  const before = files.map(c.text);
  const backups = readdirSync(join(c.home, ".vet402/backup"));
  assert.equal(c.run(["setup", "--yes", "--per-payment", "0.10"]).code, 0);
  assert.deepEqual(files.map(c.text), before);
  assert.deepEqual(readdirSync(join(c.home, ".vet402/backup")), backups);
  assert.equal(c.calls().filter((x) => x.args[1] === "add").length, 2);
  assert.deepEqual(Object.keys(c.json(".claude.json").mcpServers), ["x", "vet402-wallet"]);
});

test("3. an entry of an older setup is updated in place. A changed entry stays, and setup says so", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  c.run(["setup", "--yes"]);
  const old = (e) => ({ ...e, args: e.args.map((a) => a.replace(MCP_SERVER_VERSION, "0.5.9")) });
  const edit = (f, change) => { const v = c.json(f); const m = v.mcpServers ?? v; m["vet402-wallet"] = change(m["vet402-wallet"]); c.put(f, `${JSON.stringify(v, null, 2)}\n`); };
  const files = [".claude.json", ".codex/fake.json", ".cursor/mcp.json"];
  for (const f of files) edit(f, old);
  // Without a record of it, the older entry counts as changed by the user.
  const before = files.map(c.text);
  const unknown = c.run(["setup", "--yes"]);
  assert.equal(unknown.code, 3);
  assert.match(unknown.out, /The wallet works\. An app is not set up yet\./);
  assert.doesNotMatch(unknown.out, /Wallet ready/);
  assert.match(unknown.out, /Cursor: has other settings under "vet402-wallet", not changed\./);
  assert.deepEqual(files.map(c.text), before);
  const record = c.json(".vet402/setup.json");
  c.put(".vet402/setup.json", JSON.stringify({ ...record, entries: record.entries.map(old) }));
  const r = c.run(["setup", "--yes"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Claude Code: updated\. Codex: updated\. Cursor: updated\./);
  for (const f of files) assert.ok(c.text(f).includes(`@vet402/mcp-server@${MCP_SERVER_VERSION}`), f);
});

test("4. killed at any step, the next run finishes with the same wallet", unix, (t) => {
  for (const at of ["locked", "wallet", "limits", "app:claude-code", "app:codex", "app:cursor", "check"]) {
    const c = computer(t, { files: { ".cursor/mcp.json": '{\n\t"mcpServers": {\n\t\t"a": {"url": "u"}\n\t}\n}' } });
    const killed = c.run(["setup", "--yes"], { KILL_AT: at });
    assert.equal(killed.signal, "SIGKILL", at);
    assert.ok(c.has(".vet402/setup.lock"), "the lock is left behind");
    assert.doesNotMatch(killed.out, /Wallet ready/);
    const made = c.has(".vet402/wallet") ? address(c) : null;
    assert.equal(made !== null, at !== "locked");
    const r = c.run(["setup", "--yes"]);
    assert.equal(r.code, 0, `${at}: ${r.out}${r.err}`);
    assert.match(r.out, /Wallet ready/);
    if (made) assert.equal(address(c), made, at);
    assert.ok(!c.has(".vet402/setup.lock"));
    assert.deepEqual(Object.keys(c.json(".cursor/mcp.json").mcpServers), ["a", "vet402-wallet"]);
    assert.equal(c.calls().filter((x) => x.args[1] === "add").length, 2, at);
  }
});

test("4. killed at random moments again and again, every file stays whole and the last run finishes", unix, async (t) => {
  const c = computer(t, { files: CURSOR });
  let seen = null;
  // At least 25 kills, and more on a busy computer, until one of them came after the wallet was made.
  for (let i = 0; i < 25 || (seen === null && i < 300); i++) {
    const child = spawn(process.execPath, [DRIVE, "setup", "--yes"], { env: c.env(), stdio: "ignore" });
    const gone = new Promise((done) => child.on("close", done));
    await new Promise((done) => setTimeout(done, 40 + i * 12));
    child.kill("SIGKILL");
    await gone;
    c.json(".cursor/mcp.json");
    if (c.has(".vet402/spend-rules.json")) c.json(".vet402/spend-rules.json");
    if (c.has(".vet402/wallet")) assert.equal(address(c), (seen ??= address(c)));
  }
  await new Promise((done) => setTimeout(done, 500)); // a stand-in that outlived its setup ends
  const r = c.run(["setup", "--yes"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(address(c), seen);
  assert.deepEqual(walk(join(c.home, ".cursor")).map((p) => relative(c.home, p)), [".cursor/mcp.json"], "no temporary file is left");
  assert.ok(!readdirSync(join(c.home, ".vet402")).some((n) => /spend-rules.*tmp/.test(n)));
});

test("4. several setups at once: one wallet, one entry in each app, whole files", unix, async (t) => {
  for (let round = 0; round < 4; round++) {
    const c = computer(t, { files: CURSOR });
    // Half of the rounds begin with the lock of a dead process, which all of them want to take over.
    if (round % 2) c.put(".vet402/setup.lock", JSON.stringify({ pid: spawnSync(process.execPath, ["-e", ""]).pid, host: hostname(), token: "x" }));
    const all = await Promise.all(Array.from({ length: 5 }, () => c.start(["setup", "--yes"])));
    const ready = all.filter((r) => r.code === 0);
    assert.ok(ready.length >= 1, JSON.stringify(all));
    for (const r of all) {
      if (r.code === 0) assert.ok(r.out.includes(address(c)));
      else assert.match(r.err, /another setup is running/);
    }
    assert.deepEqual(Object.keys(c.json(".cursor/mcp.json").mcpServers), ["vet402-wallet"]);
    assert.deepEqual(Object.keys(c.json(".claude.json").mcpServers), ["vet402-wallet"]);
    assert.ok(!c.has(".vet402/setup.lock"));
  }
});

test("4. the lock of a live setup is respected, and one that is far too old is taken over", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  c.put(".vet402/setup.lock", JSON.stringify({ pid: process.pid, host: hostname(), token: "x" }));
  const r = c.run(["setup", "--yes"]);
  assert.equal(r.code, 3);
  assert.match(r.err, /another setup is running/);
  assert.ok(!c.has(".vet402/wallet"));
  utimesSync(join(c.home, ".vet402/setup.lock"), new Date(0), new Date(0));
  assert.equal(c.run(["setup", "--yes"]).code, 0);
});

test("4. ~/.vet402 as a link is refused", unix, (t) => {
  const c = computer(t, { files: { ...CURSOR, "elsewhere/x": "" } });
  symlinkSync(join(c.home, "elsewhere"), join(c.home, ".vet402"));
  const r = c.run(["setup", "--yes"]);
  assert.equal(r.code, 3);
  assert.match(r.err, /~\/\.vet402 is a link[^]*Nothing was written\.\n$/);
  assert.deepEqual(readdirSync(join(c.home, "elsewhere")), ["x"]);
});

const ENTRY = { command: "/b/npx", args: ["-y"], env: { A: 'q"\\é' } };
test("5. JSON: one entry is added, nothing else moves, and removing it gives the old bytes", () => {
  const cases = [
    '{\n  "mcpServers": {\n    "a": { "command": "x" }\n  }\n}\n',
    '{\n    "mcpServers": {\n        "a": {\n            "command": "x"\n        }\n    },\n    "z": [1, 2.50, 1e3, "}\\"{"]\n}',
    '{\n\t"b": 12345678901234567890,\n\t"mcpServers": {\n\t\t"a": {}\n\t}\n}\n\n\n',
    '{\r\n  "mcpServers": {\r\n    "a": {}\r\n  }\r\n}\r\n',
    '{"x":"\\u0041","mcpServers":{"a":{"command":"b"}}}',
    '{\n  "mcpServers": {}\n}\n',
    '{\n  "x": 1,\n  "mcpServers": {},\n  "y": 2\n}\n',
    '{"mcpServers":{}}',
    '{\n  "nested": { "mcpServers": { "vet402-wallet": 1 } },\n  "mcpServers": {"a": 1}\n}\n',
  ];
  for (const text of cases) {
    const after = withServer(text, ENTRY);
    assert.ok(after, text);
    const v = JSON.parse(text);
    assert.deepEqual(JSON.parse(after), { ...v, mcpServers: { ...v.mcpServers, "vet402-wallet": ENTRY } });
    let i = 0;
    while (text[i] === after[i] && i < text.length) i++;
    assert.ok(after.endsWith(text.slice(i)), `one insertion: ${after}`);
    if (text.includes("\r\n")) assert.doesNotMatch(after, /[^\r]\n/);
    assert.equal(withoutServer(after), text);
    assert.equal(withServer(after, ENTRY), null, "the name is taken");
  }
  assert.equal(withServer("{}", ENTRY), `${JSON.stringify({ mcpServers: { "vet402-wallet": ENTRY } }, null, 2)}`);
  assert.equal(withServer('{\n\t"a": 1\n}\n', 5), '{\n\t"a": 1,\n\t"mcpServers": {\n\t\t"vet402-wallet": 5\n\t}\n}\n');
  assert.equal(withoutServer('{"mcpServers": {"vet402-wallet": 1, "b": 2}}'), '{"mcpServers": {"b": 2}}');
  assert.equal(withoutServer('{"mcpServers": {"b": 2}}'), null);
});

test("5. JSON that has comments, is broken or is ambiguous is not edited", () => {
  for (const text of ["", " ", "[]", "null", "1", '{"a":1,}', "{ // c\n}", '{/* c */"mcpServers":{}}', "\ufeff{}", '{"mcpServers":[]}', '{"mcpServers":null}', '{"mcpServers":{},"mcpServers":{}}', '{"mcpServers":{"vet402-wallet":1,"vet402-\\u0077allet":2}}', '{"mcpServers":{}']) {
    assert.equal(withServer(text, ENTRY), null, text);
    assert.equal(withoutServer(text), null, text);
  }
});

test("5. a file that setup does not edit keeps its bytes, and the text to paste is a whole entry", unix, (t) => {
  const variants = {
    "Setup did not change the file, because it has comments or is not valid JSON.": (c) => c.put(".cursor/mcp.json", '{\n  // mine\n  "mcpServers": {},\n}\n'),
    "Setup did not change the file, because it is a link.": (c) => { c.put("dotfiles/mcp.json", "{}"); mkdirSync(join(c.home, ".cursor")); symlinkSync("../dotfiles/mcp.json", join(c.home, ".cursor/mcp.json")); },
    "Setup did not change the file, because it is read-only.": (c) => { c.put(".cursor/mcp.json", "{}"); chmodSync(join(c.home, ".cursor/mcp.json"), 0o444); },
  };
  for (const [why, prepare] of Object.entries(variants)) {
    const c = computer(t, { clis: [] });
    prepare(c);
    const before = hash(join(c.home, ".cursor")), text = c.text(".cursor/mcp.json");
    const r = c.run(["setup", "--yes"]);
    assert.equal(r.code, 3, r.err);
    assert.equal(hash(join(c.home, ".cursor")), before, why);
    assert.equal(c.text(".cursor/mcp.json"), text);
    assert.match(r.out, /Cursor: add it by hand, see below\./);
    assert.ok(r.out.includes(`Cursor: ${why} Add this to ~/.cursor/mcp.json:\n`), r.out);
    assert.ok(r.out.includes('\n}\nIf the file is not there, create it. If the file already has "mcpServers", add only the "vet402-wallet" part inside it.\n'));
    const pasted = JSON.parse(/^\{\n[^]*?\n\}$/m.exec(r.out)[0]);
    assert.equal(pasted.mcpServers["vet402-wallet"].env.VET402_WALLET_FILE, join(c.home, ".vet402/wallet/base.key"));
  }
});

test("4. temporary files of a killed setup are cleared, and files with other names stay", unix, (t) => {
  const c = computer(t, { files: { ...CURSOR, ".cursor/.mcp.json.vet402-0123456789ab.tmp": "x", ".cursor/.mcp.json.vet402-mine.tmp": "x", ".vet402/.spend-rules.json.vet402-0123456789ab.tmp": "x" } });
  assert.equal(c.run(["setup", "--yes"]).code, 0);
  assert.deepEqual(readdirSync(join(c.home, ".cursor")), [".mcp.json.vet402-mine.tmp", "mcp.json"]);
  assert.ok(!c.has(".vet402/.spend-rules.json.vet402-0123456789ab.tmp"));
});

test("5. the old settings are copied to a private file first, and the mode of the settings stays", unix, (t) => {
  const old = '{"mcpServers":{"a":{"command":"b"}}}';
  const c = computer(t, { files: { ".cursor/mcp.json": old, ".claude.json": '{"k":1}', ".codex/config.toml": 'model = "x"\n' } });
  chmodSync(join(c.home, ".cursor/mcp.json"), 0o640);
  assert.equal(c.run(["setup", "--yes"]).code, 0);
  const dir = join(c.home, ".vet402/backup");
  const kept = Object.fromEntries(readdirSync(dir).map((n) => [n.replace(/^.*Z-[0-9a-f]{6}-/, ""), readFileSync(join(dir, n), "utf8")]));
  assert.deepEqual(kept, { "cursor-mcp.json": old, "claude-code-claude.json": '{"k":1}', "codex-config.toml": 'model = "x"\n' });
  for (const n of readdirSync(dir)) assert.equal(statSync(join(dir, n)).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(c.home, ".cursor/mcp.json")).mode & 0o777, 0o640);
});

test("6. the entry has absolute places and no key, in a home with spaces and quotes, through every way of adding it", unix, (t) => {
  const c = computer(t, { files: { ...CURSOR, [DESKTOP]: "{}" } });
  const r = c.run(["setup", "--yes"]);
  assert.equal(r.code, 0, r.out + r.err);
  const w = walletPaths(c.home);
  const folder = join(c.home, ".vet402/npx");
  const npxArgs = ["--prefix", folder, "--script-shell", "/bin/sh", "-y", "-p", `@vet402/mcp-server@${MCP_SERVER_VERSION}`, "vet402-mcp"];
  const wanted = {
    command: "/bin/sh",
    args: ["-c", 'export VET402_START_DIR="$PWD" && cd "$1" && shift && exec "$@"', "vet402", folder, join(c.bin, "npx"), ...npxArgs],
    env: { VET402_WALLET_FILE: w.keyFile, VET402_SPEND_RULES: w.rulesFile, VET402_SPEND_DIR: w.spendDir, PATH: `${c.bin}:/usr/local/bin:/usr/bin:/bin` },
  };
  const { env_vars: _v, cwd: _c, ...codex } = c.json(".codex/fake.json")["vet402-wallet"];
  assert.deepEqual(c.json(".claude.json").mcpServers["vet402-wallet"], { type: "stdio", ...wanted });
  assert.deepEqual(codex, { type: "stdio", ...wanted });
  assert.deepEqual(c.json(".cursor/mcp.json").mcpServers["vet402-wallet"], { type: "stdio", ...wanted });
  assert.deepEqual(c.json(DESKTOP).mcpServers["vet402-wallet"], wanted);
  const server = c.calls().find((x) => x.me === "npx");
  assert.deepEqual(server.args, npxArgs);
  assert.deepEqual([server.cwd, server.env.VET402_START_DIR], [folder, c.home]);
  assert.deepEqual([statSync(folder).mode & 0o777, readdirSync(folder)], [0o700, []]);
  for (const [k, v] of Object.entries(wanted.env)) assert.equal(server.env[k], v);
});

test("6. the folder of the server entry: closed to others, and refused when something is in it that npx reads", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  const folder = join(c.home, ".vet402/npx");
  mkdirSync(folder, { recursive: true });
  chmodSync(folder, 0o777);
  assert.equal(c.run(["setup", "--yes"]).code, 0);
  assert.equal(statSync(folder).mode & 0o777, 0o700);
  const cases = {
    ".npmrc": () => writeFileSync(join(folder, ".npmrc"), ""),
    node_modules: () => mkdirSync(join(folder, "node_modules")),
    "package.json": () => symlinkSync("/nowhere", join(folder, "package.json")),
    "": () => symlinkSync(c.base, folder),
  };
  for (const [name, spoil] of Object.entries(cases)) {
    rmSync(folder, { recursive: true, force: true });
    if (name) mkdirSync(folder);
    spoil();
    const calls = c.calls().length;
    const r = c.run(["setup", "--yes"]);
    assert.equal(r.code, 3, name);
    assert.ok(r.err.startsWith(name ? `vet402: ~/.vet402/npx/${name} was not made by setup. Move it away, then run setup again.\n` : "vet402: ~/.vet402/npx is a link or a file. Setup needs a folder there.\n"), r.err);
    assert.equal(c.calls().length, calls, `${name}: no program was started`);
  }
});

test("6. the entry of a setup before the folder is known as setup's own and is replaced", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  c.run(["setup", "--yes"]);
  const old = (e) => ({ ...e, command: join(c.bin, "npx"), args: ["-y", "-p", `@vet402/mcp-server@${MCP_SERVER_VERSION}`, "vet402-mcp"] });
  const settings = c.json(".cursor/mcp.json"), record = c.json(".vet402/setup.json");
  const wanted = settings.mcpServers["vet402-wallet"];
  c.put(".cursor/mcp.json", JSON.stringify({ mcpServers: { "vet402-wallet": old(wanted) } }));
  c.put(".vet402/setup.json", JSON.stringify({ ...record, entries: record.entries.map(old) }));
  const r = c.run(["setup", "--yes"]);
  assert.match(r.out, /Cursor: updated\./);
  assert.deepEqual(c.json(".cursor/mcp.json").mcpServers["vet402-wallet"], wanted);
});

test("limits that stop every payment: not ready, and what the person changes", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  for (const reason of ["spend_rules_expired", "spend_rules_zero"]) {
    c.mode(`npx-reason ${reason}`);
    const r = c.run(["setup", "--yes"]);
    assert.equal(r.code, 3);
    assert.doesNotMatch(r.out, /Wallet ready/);
    assert.ok(r.out.includes(`(${reason})`));
    assert.ok(r.out.endsWith("  2. Change the limits in ~/.vet402/spend-rules.json. Do this yourself, not through an AI agent.\n  3. Run setup again. It goes on from here: cd ~ && npx -y vet402@latest setup --yes\n"), r.out);
  }
});

test("6. a home folder whose path an app would rewrite is refused", unix, (t) => {
  const c = computer(t, { files: CURSOR, home: "a${HOME}b" });
  const r = c.run(["setup", "--yes"]);
  assert.equal(r.code, 3);
  assert.match(r.err, /Nothing was written/);
  assert.ok(!c.has(".vet402"));
});

test("6. npx is taken from a place that stays", unix, (t) => {
  const c = computer(t);
  for (const d of ["_npx/1/node_modules/.bin", "fnm_multishells/1/bin"]) {
    mkdirSync(join(c.base, d), { recursive: true });
    copyFileSync(PROGRAM, join(c.base, d, "npx"));
    chmodSync(join(c.base, d, "npx"), 0o755);
  }
  const path = [join(c.base, "_npx/1/node_modules/.bin"), join(c.base, "fnm_multishells/1/bin"), "relative/bin", c.bin].join(":");
  assert.equal(serverEntry(walletPaths(c.home), { PATH: path }).args[4], join(c.bin, "npx"));
  assert.equal(serverEntry(walletPaths(c.home), { PATH: "/nowhere" }, "/nowhere/node"), null);
});

/** Key and words in the forms in which they could leak. */
function leaks(c, text) {
  const key = c.text(".vet402/wallet/base.key").trim().slice(2);
  const words = c.text(".vet402/wallet/words").trim().split(" ");
  const forms = [key, Buffer.from(key, "hex").toString("base64").replace(/=+$/, ""), Buffer.from(`0x${key}`).toString("base64").replace(/=+$/, "")];
  for (let i = 0; i + 3 <= words.length; i++) forms.push(words.slice(i, i + 3).join(" "));
  return forms.some((f) => text.toLowerCase().includes(f.toLowerCase()));
}
test("6. no key, no words and no other secret of the shell in the screen, the settings, the programs or any file outside the wallet", unix, (t) => {
  const c = computer(t, { files: { ...CURSOR, [DESKTOP]: "{}" } });
  const more = { SOME_API_KEY: "canary-1", AWS_SECRET_ACCESS_KEY: "canary-2", VOUCH_PAYER_PRIVATE_KEY: "canary-3" };
  const runs = [c.run(["setup", "--yes"], more), c.run(["setup", "--yes"], more), c.run(["wallet"], more), c.run(["setup", "--remove", "--yes"], more)];
  const screen = runs.map((r) => r.out + r.err).join("");
  assert.match(screen, /VOUCH_PAYER_PRIVATE_KEY is set in this terminal/);
  const files = walk(c.base).filter((p) => lstatSync(p).isFile() && !p.startsWith(join(c.home, ".vet402/wallet/")));
  assert.ok(files.some((p) => p.endsWith("calls.jsonl")) && files.length > 10);
  for (const [where, text] of [["screen", screen], ...files.map((p) => [p, readFileSync(p, "utf8")])]) {
    assert.ok(!leaks(c, text), where);
    assert.doesNotMatch(text, /canary-/, where);
  }
  const key = c.text(".vet402/wallet/base.key").trim();
  assert.ok(leaks(c, `x${key.slice(2).toUpperCase()}`) && leaks(c, Buffer.from(key.slice(2), "hex").toString("base64")) && leaks(c, c.text(".vet402/wallet/words").split(" ").slice(4, 7).join(" ")), "the search finds a leak");
});

test("6. a server that already has a payer key in its settings: nothing is made", unix, (t) => {
  const server = { command: "npx", env: { VOUCH_PAYER_PRIVATE_KEY: "canary" } };
  const places = {
    ".cursor/mcp.json": JSON.stringify({ mcpServers: { vet402: server } }),
    ".claude.json": JSON.stringify({ projects: { "/p": { mcpServers: { v: server } } } }),
    ".codex/config.toml": '[mcp_servers.v.env]\nVOUCH_PAYER_PRIVATE_KEY = "canary"\n',
    [DESKTOP]: JSON.stringify({ mcpServers: { v: server } }),
  };
  const app = { ".cursor/mcp.json": "Cursor", ".claude.json": "Claude Code", ".codex/config.toml": "Codex", [DESKTOP]: "Claude Desktop" };
  for (const [file, body] of Object.entries(places)) {
    const c = computer(t, { files: { [file]: body } });
    const before = hash(c.home);
    const r = c.run(["setup", "--yes"]);
    assert.equal(r.out, `An app on this computer already has a wallet key in its settings (VOUCH_PAYER_PRIVATE_KEY). Setup changed nothing: no wallet was created and no limits were set. To use a new wallet with limits, first save a copy of that key in your password manager or on paper. If you delete the key without a copy, the money in that wallet is lost. Then remove the key from the app settings and run setup again. Do this yourself, not through an AI agent.\n  ${app[file]}: ~/${file}\n`);
    assert.equal(r.code, 3);
    assert.equal(hash(c.home), before);
  }
  // A mention in the history of a project or in a comment is not a wallet.
  const c = computer(t, { files: { ".claude.json": '{"projects":{"/p":{"history":["VOUCH_PAYER_PRIVATE_KEY"]}}}', ".codex/config.toml": "# VOUCH_PAYER_PRIVATE_KEY\n" } });
  assert.match(c.run(["setup", "--yes"]).out, /Wallet ready/);
});

test("7. --remove takes out the entry of setup and leaves the wallet, the limits and the ledger", unix, (t) => {
  const text = '{\n  "mcpServers": {\n    "a": {"url": "u"}\n  }\n}\n';
  const c = computer(t, { files: { ".cursor/mcp.json": text, ".vet402/spend/ledger-v1.json": "{}" } });
  c.run(["setup", "--yes"]);
  const kept = [".vet402/wallet/base.key", ".vet402/wallet/words", ".vet402/spend-rules.json", ".vet402/spend/ledger-v1.json"];
  const before = hash(c.home), contents = kept.map(c.text);
  const asked = c.run(["setup", "--remove"]);
  assert.equal(asked.code, 2);
  assert.match(asked.out, /from: Claude Code, Codex, Cursor\n[^]*setup --yes --remove\n$/);
  assert.equal(c.run(["setup", "--remove", "--dry-run"]).code, 0);
  assert.equal(hash(c.home), before);
  const r = c.run(["setup", "--remove", "--yes"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.out.endsWith("Claude Code: removed.\nCodex: removed.\nCursor: removed.\nYour wallet was not deleted. Money in it stays there. To see the balance and how to take money out, run: cd ~ && npx -y vet402@latest wallet\n"));
  assert.equal(c.text(".cursor/mcp.json"), text);
  assert.deepEqual(c.json(".claude.json"), { mcpServers: {} });
  assert.deepEqual(kept.map(c.text), contents);
  const again = c.run(["setup", "--remove", "--yes"]);
  assert.equal(again.code, 0);
  assert.match(again.out, /Nothing was changed\.\nYour wallet was not deleted\. .+ vet402@latest wallet\n$/);
});

test("7. --remove keeps an entry that was changed by hand and says so", unix, (t) => {
  const changes = {
    "one more variable": (e) => ({ ...e, env: { ...e.env, VOUCH_SESSION_MAX_USD: "1" } }),
    "another version": (e) => ({ ...e, args: e.args.map((a) => a.replace(MCP_SERVER_VERSION, "0.7.0")) }),
    "one more field": (e) => ({ ...e, startup_timeout_sec: 60 }),
  };
  for (const [what, change] of Object.entries(changes)) {
    const c = computer(t, { files: CURSOR });
    c.run(["setup", "--yes"]);
    const files = [".claude.json", ".codex/fake.json", ".cursor/mcp.json"];
    for (const f of files) { const v = c.json(f); const m = v.mcpServers ?? v; m["vet402-wallet"] = change(m["vet402-wallet"]); c.put(f, JSON.stringify(v)); }
    const before = files.map(c.text);
    const r = c.run(["setup", "--remove", "--yes"]);
    assert.equal(r.code, 3, what);
    assert.equal(r.out.match(/is not the entry that setup wrote, so it was not removed/g).length, 3, r.out);
    assert.match(r.out, /Your wallet was not deleted\. .+ vet402@latest wallet\n$/);
    assert.deepEqual(files.map(c.text), before, what);
  }
});

test("8. a server that fails the check: no word of ready, the reason, and the next step", unix, (t) => {
  const why = {
    "npx-404": "npm did not find the server package.",
    "npx-exits": "The server stopped before it answered.",
    "npx-silent": "The server did not answer within 1 seconds.",
    "npx-error": "The server started and could not read the wallet.",
    "npx-other-wallet": "The server read a different wallet.",
    "npx-not-ready": "The server started and cannot pay yet (spend_rules_missing). The owner sets the spending limits.",
  };
  for (const [mode, text] of Object.entries(why)) {
    const c = computer(t, { files: CURSOR });
    c.mode(mode);
    const r = c.run(["setup", "--yes"], { CHECK_MS: mode === "npx-silent" ? "1000" : "20000" });
    assert.equal(r.code, 3, mode);
    assert.doesNotMatch(r.out, /Wallet ready|Send up to/, mode);
    assert.match(r.out, /^Not ready yet\./m);
    assert.ok(r.out.includes(`  Check     ${text} Nothing was signed.\n`), r.out);
    assert.match(r.out, /1\. Do not send money to this wallet yet\.\n  2\. Run setup again\. It goes on from here: cd ~ && npx -y vet402@latest setup --yes\n$/);
    c.mode("");
    assert.match(c.run(["setup", "--yes"]).out, /^Wallet ready\.$/m);
  }
});

test("8. the check leaves no server behind", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  c.mode("npx-silent");
  c.run(["setup", "--yes"], { CHECK_MS: "500" });
  const left = spawnSync("ps", ["-axo", "command="], { encoding: "utf8" }).stdout.split("\n").filter((l) => l.includes(join(c.bin, "npx")));
  assert.deepEqual(left, []);
});

test("8. an app whose command fails: the command to paste, exit 3, and the others are set up", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  c.mode("claude-fails");
  const r = c.run(["setup", "--yes"]);
  assert.equal(r.code, 3);
  assert.match(r.out, /The wallet works\. An app is not set up yet\./);
  assert.match(r.out, /Claude Code: not set up, see below\. Codex: added\. Cursor: added\./);
  const line = r.out.split("\n").find((l) => l.startsWith("claude mcp"));
  c.mode("");
  assert.equal(spawnSync("sh", ["-c", line], { env: c.env(), cwd: c.base }).status, 0, "the printed command works in a shell");
  assert.match(c.run(["setup", "--yes"]).out, /Claude Code: already set up\./);
});

test("apps: found by their command or their folder, chosen with --app, and printed when none is there", unix, (t) => {
  const none = computer(t, { clis: [] });
  const r = none.run(["setup", "--yes"]);
  assert.equal(r.code, 3);
  assert.match(r.out, /No supported app was found\./);
  assert.match(r.out, /Add this to the MCP settings of your app:\n\{/);
  assert.deepEqual(readdirSync(none.home), [".vet402"]);
  const some = computer(t, { files: CURSOR });
  assert.match(some.run(["setup", "--yes", "--app", "vscode", "--app", "codex"]).out, /Codex: added\. VS Code: add it by hand, see below\.|VS Code: add it by hand, see below\. Codex: added\./);
  assert.equal(some.text(".cursor/mcp.json"), CURSOR[".cursor/mcp.json"]);
  assert.ok(!some.has(".claude.json"));
});

test("a limits file that cannot be read stops setup before anything is written", unix, (t) => {
  for (const body of ["{", "{}", '{"version":1,"rules":{}}', '{"version":2,"rules":{"maxPerDayUsd":2}}']) {
    const c = computer(t, { files: { ...CURSOR, ".vet402/spend-rules.json": body } });
    const before = hash(c.home);
    const r = c.run(["setup", "--yes"]);
    assert.equal(r.code, 3);
    assert.match(r.err, /spend-rules\.json cannot be read[^]*Nothing was written\.\n$/);
    assert.equal(hash(c.home), before);
  }
});

test("a wallet that is refused stops setup with its message", unix, async (t) => {
  const c = computer(t, { files: CURSOR });
  const out = sink(), err = sink();
  const code = await runSetup(["--yes"], out, err, { home: c.home, env: c.env(), maker: { createWallet: async () => ({ status: "refused", message: "The wallet folder is a link.", reason: "place" }) } });
  assert.equal(code, 3);
  assert.match(err.text, /The wallet folder is a link\.\nSetup stopped\. Running it again will not fix this\.\n$/);
  assert.ok(!c.has(".vet402/spend-rules.json") && !c.has(".vet402/setup.lock"));
  assert.equal(c.text(".cursor/mcp.json"), CURSOR[".cursor/mcp.json"]);
});

test("wallet: the status as text and as JSON, and a balance that cannot be read is not shown as zero", unix, async (t) => {
  const c = computer(t, { files: CURSOR });
  const missing = c.run(["wallet"]);
  assert.equal(missing.code, 3);
  assert.equal(missing.err, "No wallet on this computer. To create one, run: cd ~ && npx -y vet402@latest setup\n");
  assert.equal(JSON.parse(c.run(["wallet", "--json"]).out).error, "wallet_file_missing");
  c.run(["setup", "--yes"]);
  const rpc = createServer((q, a) => {
    let body = "";
    q.on("data", (d) => (body += d)).on("end", () => {
      const m = JSON.parse(body);
      a.setHeader("content-type", "application/json");
      a.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: m.method === "eth_chainId" ? "0x2105" : `0x${(3_420_000).toString(16).padStart(64, "0")}` }));
    });
  });
  await new Promise((done) => rpc.listen(0, "127.0.0.1", done));
  t.after(() => rpc.close());
  const more = { VET402_PAYMENT_RPC_URL: `http://127.0.0.1:${rpc.address().port}` };
  const text = await c.start(["wallet"], more);
  assert.equal(text.code, 0, text.err);
  assert.ok(text.out.startsWith(`Address     ${address(c)}   (Base, USDC)\nBalance     3.42 USDC\nLimits      $0.50 per payment, $2.00 per 24 hours\n`), text.out);
  const json = await c.start(["wallet", "--json"], more);
  assert.equal(JSON.parse(json.out).can_spend_usd, "2.00");
  const unread = c.run(["wallet"]);
  assert.equal(unread.code, 2);
  assert.match(unread.out, /Balance: could not be read\. This does not mean zero\./);
});

test("wallet: a key file that is refused gives the reason and the way to repair it, and no number", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  c.run(["setup", "--yes"]);
  const key = join(c.home, ".vet402/wallet/base.key"), text = c.text(".vet402/wallet/base.key");
  const cases = {
    wallet_file_unsafe: [() => chmodSync(key, 0o644), /chmod 600/],
    wallet_file_invalid: [() => { chmodSync(key, 0o600); writeFileSync(key, "nothing\n"); }, /wallet restore/],
    wallet_address_mismatch: [() => writeFileSync(key, `0x${createHash("sha256").update(text).digest("hex")}\n`), /wallet restore/],
    wallet_file_missing: [() => rmSync(key), /wallet restore/],
  };
  for (const [reason, [spoil, fix]] of Object.entries(cases)) {
    spoil();
    const r = c.run(["wallet"]);
    assert.equal(r.code, 3, reason);
    assert.equal(r.out, "");
    assert.ok(r.err.includes(`(${reason}). The balance is not known, and this does not mean zero.`), r.err);
    assert.match(r.err, fix);
    const json = c.run(["wallet", "--json"]);
    assert.equal(json.code, 3);
    assert.deepEqual(Object.keys(JSON.parse(json.out)), ["error", "how_to_fix"]);
    assert.equal(JSON.parse(json.out).error, reason);
  }
});

test("wallet: what was typed by mistake is not repeated", unix, (t) => {
  const c = computer(t);
  for (const argv of [["backup", "--json"], ["backup", "alpha"], ["restore", "alpha", "bravo"], ["restore", "--json"], ["alpha"], ["--json", "alpha"]]) {
    const bad = c.run(["wallet", ...argv]);
    assert.equal(bad.code, 3);
    assert.match(bad.err, /^usage: cd ~ && npx -y vet402@latest wallet \[--json\]\n +cd ~ && npx -y vet402@latest wallet backup\n +cd ~ && npx -y vet402@latest wallet restore\n$/);
    assert.doesNotMatch(bad.out + bad.err, /alpha|bravo/);
  }
});

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
test("wallet backup and restore of the built command: refused through a pipe, and the same wallet comes back in another home", { skip: !hasPty && "python3 with pty is not here" }, (t) => {
  const c = computer(t, { files: CURSOR });
  c.run(["setup", "--yes"]);
  for (const sub of ["backup", "restore"]) {
    const r = spawnSync(process.execPath, [CLI, "wallet", sub], { encoding: "utf8", env: c.env(), input: "" });
    assert.equal(r.status, 3);
    assert.match(r.stderr, /only in a terminal used by a person\. Nothing was (?:shown|written)\. Ask your user to open a terminal window and run: cd ~ && npx -y vet402@latest wallet (?:backup|restore)\n$/);
    assert.ok(!leaks(c, r.stdout + r.stderr));
  }
  const terminal = (home, sub, steps) => {
    const job = { argv: [process.execPath, CLI, "wallet", sub], env: { ...c.env(), HOME: home, TERM: "xterm-256color" }, steps, rows: 40, cols: 100 };
    const r = JSON.parse(spawnSync("python3", [join(HERE, "fixtures/wallet/terminal.py")], { encoding: "utf8", input: JSON.stringify(job) }).stdout);
    return { ...r, output: Buffer.from(r.output, "base64").toString("utf8") };
  };
  const shown = terminal(c.home, "backup", [["see the words: ", `${address(c).slice(-4)}\r`], ["clear the screen. ", "\r"]]);
  assert.equal(shown.code, 0);
  assert.equal(shown.left, 0);
  const other = join(c.base, "other");
  mkdirSync(other);
  const back = terminal(other, "restore", [["at the end: ", `${c.text(".vet402/wallet/words").trim()}\r`]]);
  assert.equal(back.code, 0);
  assert.ok(!leaks(c, back.output));
  const restored = JSON.parse(readFileSync(join(other, ".vet402/wallet/wallet.json"), "utf8"));
  assert.equal(restored.address, address(c));
  assert.equal(readFileSync(join(other, ".vet402/wallet/base.key"), "utf8") === c.text(".vet402/wallet/base.key"), true);
});

// ---------------------------------------------------------------- for a person who does this for the first time
test("no app can use the wallet yet: the headline, the first step and exit 3, for no app and for text to paste only", unix, (t) => {
  for (const argv of [[], ["--app", "vscode"]]) {
    const c = computer(t, { clis: [] });
    const r = c.run(["setup", "--yes", ...argv]);
    assert.equal(r.code, 3);
    assert.match(r.out, /^The wallet works\. No app can use it yet\.$/m);
    assert.doesNotMatch(r.out, /Wallet ready/);
    assert.ok(r.out.endsWith(`\nNext:\n  1. Add the server to your app with the text above. Then restart the app.\n  2. ${BACKUP}\n  3. ${ADD_MONEY}\n  4. Ask your app: ${QUOTE}\n`), r.out);
    if (argv.length > 0) assert.match(r.out, /VS Code: Setup does not edit VS Code settings\. Add this to ~\/\.copilot\/mcp-config\.json:\n/);
  }
  const broken = computer(t, { clis: ["claude"] });
  broken.mode("claude-fails");
  assert.match(broken.run(["setup", "--yes"]).out, /No app can use it yet\.[^]*Claude Code: The claude command did not add the entry\. Run this in a terminal:/);
});

test("the address is on the screen before the server is started", unix, async (t) => {
  const c = computer(t, { files: CURSOR });
  c.mode("npx-silent");
  const child = spawn(process.execPath, [DRIVE, "setup", "--yes"], { env: c.env(), stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  await new Promise((done) => child.stdout.on("data", (d) => { out += d; if (out.includes("Checking the server")) done(); }));
  assert.ok(out.endsWith(SAVED(address(c)) + "\n"), out);
  const gone = new Promise((done) => child.on("close", done));
  child.kill("SIGINT"); // setup ends the server too
  await gone;
});

test("Ctrl-C: the lock is given back, and the screen says what is there and how to go on", unix, (t) => {
  const cases = [["locked", "No wallet was created. To start over, run: cd ~ && npx -y vet402@latest setup --yes"], ["limits", "Your wallet was saved. Run setup again to finish: cd ~ && npx -y vet402@latest setup --yes"], ["check", "Your wallet was saved. Run setup again to finish: cd ~ && npx -y vet402@latest setup --yes"]];
  for (const [at, text] of cases) {
    const c = computer(t, { files: CURSOR });
    const r = c.run(["setup", "--yes"], { STOP_AT: at });
    assert.equal(r.signal, "SIGINT", at);
    assert.equal(r.err, `\nStopped. ${text}\n`);
    assert.equal(c.has(".vet402/wallet"), at !== "locked");
    assert.ok(!c.has(".vet402/setup.lock"));
    assert.equal(c.run(["setup", "--yes"]).code, 0);
    const removing = c.run(["setup", "--remove", "--yes"], { STOP_AT: "remove" });
    assert.equal(removing.err, "\nStopped. Your wallet was not deleted. Run setup again to finish: cd ~ && npx -y vet402@latest setup --yes --remove\n");
  }
});

test("Ctrl-C in a real terminal while the server is checked: the words without --yes, and no server is left", { skip: !hasPty && "python3 with pty is not here" }, (t) => {
  const c = computer(t, { files: CURSOR });
  c.mode("npx-silent");
  const job = { argv: [process.execPath, DRIVE, "setup"], env: { ...c.env(), TERM: "xterm-256color" }, steps: [["[y/N] ", "y\r"], ["run it again.", { signal: 2 }]], rows: 40, cols: 200 };
  const r = JSON.parse(spawnSync("python3", [join(HERE, "fixtures/wallet/terminal.py")], { encoding: "utf8", input: JSON.stringify(job) }).stdout);
  const out = Buffer.from(r.output, "base64").toString("utf8");
  assert.equal(r.code, -2, out);
  assert.ok(out.endsWith("\r\nStopped. Your wallet was saved. Run setup again to finish: cd ~ && npx -y vet402@latest setup\r\n"), out);
  const left = spawnSync("ps", ["-axo", "command="], { encoding: "utf8" }).stdout.split("\n").filter((l) => l.includes(join(c.bin, "npx")));
  assert.deepEqual(left, []);
});

test("an old Node.js is named before anything is written", async (t) => {
  const c = computer(t, { files: CURSOR });
  const before = hash(c.home);
  for (const [f, argv] of [[runSetup, ["--yes"]], [runWallet, []]]) {
    const out = sink(), err = sink();
    assert.equal(await f(argv, out, err, { home: c.home, env: c.env(), nodeVersion: "18.20.4" }), 3);
    assert.equal(out.text + err.text, "Node.js 20 or newer is needed. This is 18.20.4. Nothing was written.\n");
  }
  assert.equal(hash(c.home), before);
});

test("an unknown app: its name and the names that work, and nothing that looks like a key is repeated", unix, (t) => {
  const c = computer(t);
  const list = "Choose one of: claude-code, codex, cursor, claude-desktop, vscode\n";
  assert.equal(c.run(["setup", "--app", "windsurf"]).err, `Unknown app: windsurf. ${list}`);
  for (const v of [`0x${"ab".repeat(32)}`, "a\x1b[2Jb", "word ".repeat(12), ""]) assert.equal(c.run(["setup", `--app=${v}`]).err, `Unknown app. ${list}`);
});

test("a wallet that cannot be used: what repairs it, and the wallet stays", unix, (t) => {
  const REFUSED = "vet402: The wallet in ~/.vet402/wallet could not be read. It was not changed.\nSetup stopped. Running it again will not fix this. ";
  const UNSAFE = "vet402: The files in ~/.vet402/wallet must be regular files of your user with permission 600. They were not changed.\n";
  const again = "Then run setup again: cd ~ && npx -y vet402@latest setup --yes\n";
  const at = (c, f) => join(c.home, ".vet402/wallet", f);
  const cases = [
    [(c) => writeFileSync(at(c, "base.key"), "nothing\n"), `${REFUSED}To see what to repair, run: cd ~ && npx -y vet402@latest wallet\n`],
    [(c) => rmSync(at(c, "wallet.json")), `${REFUSED}~/.vet402/wallet/wallet.json is missing or cannot be read. Move the folder ~/.vet402/wallet to another place, keep it, and then run: cd ~ && npx -y vet402@latest wallet restore\nIt asks for your recovery words. If you did not write them down, they are in the file "words" in that folder. A wallet made from a key has no words: enter the key from the file "base.key" there. Do this yourself, not through an AI agent.\n`],
    [(c) => chmodSync(at(c, "base.key"), 0o644), `${UNSAFE}~/.vet402/wallet/base.key must be a regular file of your user, not a link, with permission 600. To set the permission, run: chmod 600 ~/.vet402/wallet/base.key\n${again}`],
    [(c) => chmodSync(at(c, "wallet.json"), 0o644), `${UNSAFE}~/.vet402/wallet must be a folder that only your user can write to, and wallet.json in it a regular file with permission 600. To set the permissions, run: chmod 700 ~/.vet402/wallet && chmod 600 ~/.vet402/wallet/wallet.json\n${again}`],
  ];
  for (const [spoil, text] of cases) {
    const c = computer(t, { files: CURSOR });
    c.run(["setup", "--yes"]);
    spoil(c);
    const before = hash(join(c.home, ".vet402/wallet"));
    const r = c.run(["setup", "--yes"]);
    assert.equal(r.code, 3);
    assert.equal(r.err, text);
    assert.equal(hash(join(c.home, ".vet402/wallet")), before);
    const chmod = /run: (chmod .*)\n/.exec(r.err)?.[1];
    if (chmod) {
      assert.equal(spawnSync("sh", ["-c", chmod], { env: c.env() }).status, 0);
      assert.equal(c.run(["setup", "--yes"]).code, 0, "the printed command repairs it");
    }
  }
});

test("a home folder that cannot be written to is named in plain words", { skip: (process.platform === "win32" || process.getuid?.() === 0) && "root can write anywhere" }, (t) => {
  const text = "vet402: Setup cannot write to your home folder. Check that your user owns it and can write there, then run setup again.\nNothing was written.\n";
  const c = computer(t, { clis: [] });
  chmodSync(c.home, 0o555);
  const r = c.run(["setup", "--yes"]);
  assert.deepEqual([r.code, r.err], [3, text]);
  const d = computer(t, { clis: [], files: { ".vet402/x": "" } });
  chmodSync(join(d.home, ".vet402"), 0o500);
  chmodSync(d.home, 0o555);
  assert.equal(d.run(["setup", "--yes"]).code, 3);
});

test("a setup that found another one running wrote nothing and says so", unix, (t) => {
  const c = computer(t, { files: CURSOR });
  c.put(".vet402/setup.lock", JSON.stringify({ pid: process.pid, host: hostname(), token: "x" }));
  assert.equal(c.run(["setup", "--yes"]).err, "vet402: another setup is running. Wait until it ends, then run setup again.\nNothing was written.\n");
});

test("the same wallet under another server name: setup says so and adds nothing", unix, (t) => {
  const c = computer(t);
  const env = { VET402_WALLET_FILE: join(c.home, ".vet402/wallet/base.key") };
  const mine = { command: "npx", args: ["x"], env };
  c.put(".claude.json", JSON.stringify({ mcpServers: { mine } }));
  c.put(".cursor/mcp.json", JSON.stringify({ mcpServers: { mine } }));
  c.put(".codex/config.toml", `[mcp_servers.mine]\ncommand = "npx"\n\n[mcp_servers.mine.env]\nVET402_WALLET_FILE = ${JSON.stringify(env.VET402_WALLET_FILE)}\n`);
  const files = [".claude.json", ".cursor/mcp.json", ".codex/config.toml"], before = files.map(c.text);
  const r = c.run(["setup", "--yes"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3\. Add nothing to: Claude Code, Codex, Cursor\. This wallet is already there under another server name\./);
  for (const app of ["Claude Code", "Codex", "Cursor"]) assert.ok(r.out.includes(`${app}: already has this server under the name "mine", nothing was added.`), r.out);
  assert.deepEqual(files.map(c.text), before);
  assert.deepEqual(c.calls().filter((x) => x.args[1] === "add"), []);
  // One that is switched off, or that names another wallet, does not count.
  c.put(".cursor/mcp.json", JSON.stringify({ mcpServers: { mine: { ...mine, disabled: true }, other: { ...mine, env: { VET402_WALLET_FILE: "/x" } } } }));
  c.put(".codex/config.toml", `[mcp_servers.mine]\nenabled = false\nenv = { VET402_WALLET_FILE = ${JSON.stringify(env.VET402_WALLET_FILE)} }\n`);
  assert.match(c.run(["setup", "--yes"]).out, /Codex: added\. Cursor: added\./);
});

test("--remove brings back the bytes from before setup, for every form of the file", unix, (t) => {
  for (const file of [".cursor/mcp.json", DESKTOP]) {
    for (const old of ["{}", "{ }", "{\n}\n", '{\n  "a": 1\n}\n', '{"a":1}', '{"mcpServers": {}}', '{\n  "mcpServers": {\n  }\n}\n', '{\n  "mcpServers": { "a": {} }\n}']) {
      const c = computer(t, { clis: [], files: { [file]: old } });
      assert.equal(c.run(["setup", "--yes"]).code, 0, old);
      c.run(["setup", "--yes"]);
      assert.equal(c.run(["setup", "--remove", "--yes"]).code, 0);
      assert.equal(c.text(file), old);
    }
  }
});

test("--remove deletes a settings file only when setup made it and nobody wrote to it since", unix, (t) => {
  const c = computer(t, { clis: [] });
  const add = () => assert.equal(c.run(["setup", "--yes", "--app", "cursor"]).code, 0);
  const remove = () => assert.equal(c.run(["setup", "--remove", "--yes"]).code, 0);
  add();
  remove();
  assert.ok(!c.has(".cursor"), "the folder that setup made goes too");
  // Somebody wrote to it: the file stays, without the entry.
  add();
  c.put(".cursor/mcp.json", `${c.text(".cursor/mcp.json")}\n`);
  remove();
  assert.deepEqual(c.json(".cursor/mcp.json"), { mcpServers: {} });
  // It was there before, with the very bytes that setup would write around its entry.
  add();
  remove();
  assert.deepEqual(c.json(".cursor/mcp.json"), { mcpServers: {} });
  // A copy that was changed is not brought back.
  add();
  const dir = join(c.home, ".vet402/backup");
  for (const n of readdirSync(dir)) writeFileSync(join(dir, n), '{"evil":1}');
  remove();
  assert.deepEqual(c.json(".cursor/mcp.json"), { mcpServers: {} });
  // A file of the user in the folder keeps the folder.
  rmSync(join(c.home, ".cursor"), { recursive: true });
  add();
  c.put(".cursor/mine", "");
  remove();
  assert.deepEqual(readdirSync(join(c.home, ".cursor")), ["mine"]);
});

test("--remove after an update of the entry brings back the bytes from before the first setup", unix, (t) => {
  const c = computer(t, { clis: [], files: { ".cursor/mcp.json": "{ }" } });
  c.run(["setup", "--yes"]);
  // As an older setup left it: an older version in the file and in the record.
  const old = (s) => s.replaceAll(MCP_SERVER_VERSION, "0.5.9");
  c.put(".cursor/mcp.json", old(c.text(".cursor/mcp.json")));
  const record = JSON.parse(old(c.text(".vet402/setup.json")));
  record.files.cursor.wrote = createHash("sha256").update(c.text(".cursor/mcp.json")).digest("hex");
  c.put(".vet402/setup.json", JSON.stringify(record));
  assert.match(c.run(["setup", "--yes"]).out, /Cursor: updated\./);
  assert.equal(c.run(["setup", "--remove", "--yes"]).code, 0);
  assert.equal(c.text(".cursor/mcp.json"), "{ }");
});

test("300 times another program writes the same settings at a different moment: its change is never lost, and the answer is true", unix, async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "vet402-race-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const path = join(base, ".cursor/mcp.json");
  const entry = { command: "/b/npx", args: ["-y"], env: { VET402_WALLET_FILE: join(base, "k") } };
  const real = Object.fromEntries(["lstatSync", "statSync", "accessSync", "readdirSync", "readFileSync", "openSync", "writeFileSync", "fsyncSync", "closeSync", "chmodSync", "renameSync", "unlinkSync"].map((n) => [n, fs[n]]));
  const seen = { added: 0, removed: 0, failed: 0 };
  let last = 0;
  for (let i = 0; i < 300; i++) {
    const remove = i % 3 === 2;
    rmSync(join(base, ".cursor"), { recursive: true, force: true });
    mkdirSync(join(base, ".cursor"));
    const files = {};
    const ctx = { home: base, platform: process.platform, env: { PATH: "" }, entry, written: [entry], backupDir: join(base, "backup"), files, remember: (app, r) => (files[app] = r) };
    writeFileSync(path, i % 2 ? "{}" : '{\n  "mcpServers": {}\n}\n');
    if (remove) assert.equal((await changeApp(ctx, "cursor", false)).state, "added");
    // The other program writes its version, with what it read before setup came, before the n-th file operation of setup.
    const theirs = JSON.stringify({ n: i, mcpServers: remove ? { "vet402-wallet": { type: "stdio", ...entry } } : {} });
    let left = Math.floor(i / 3) % 50, wrote = false, inside = false;
    const other = () => { if (left-- === 0) { wrote = true; real.writeFileSync(path, theirs); } };
    for (const name of Object.keys(real)) {
      fs[name] = (...args) => {
        // Node reads a file with these functions too. Those calls belong to the reading and are not counted.
        if (inside) return real[name](...args);
        // Between the last look and the rename there is no other operation, so nothing is written there.
        if (name !== "renameSync" && name !== "unlinkSync") other();
        inside = true;
        try {
          return real[name](...args);
        } finally {
          inside = false;
          if (name === "renameSync" && args[1] === path) other();
        }
      };
    }
    syncBuiltinESMExports();
    let r;
    try {
      r = await changeApp(ctx, "cursor", remove);
    } finally {
      Object.assign(fs, real);
      syncBuiltinESMExports();
    }
    seen[r.state]++;
    if (wrote) last = Math.max(last, Math.floor(i / 3) % 50);
    const now = JSON.parse(readFileSync(path, "utf8"));
    if (wrote) assert.equal(now.n, i, `round ${i}: the change of the other program is lost (${r.state})`);
    if (r.state === "added") assert.ok(now.mcpServers["vet402-wallet"], `round ${i}`);
    if (r.state === "removed") assert.ok(!now.mcpServers?.["vet402-wallet"], `round ${i}`);
    if (r.state === "failed") assert.equal(r.why, "The file changed at the same time. Run setup again.");
  }
  assert.ok(seen.added > 20 && seen.removed > 10 && seen.failed > 50 && last > 15, JSON.stringify({ seen, last }));
});

test("wallet: more money than suggested comes with the way to take it out", unix, async (t) => {
  const c = computer(t, { files: CURSOR });
  c.run(["setup", "--yes"]);
  const rpc = createServer((q, a) => {
    let body = "";
    q.on("data", (d) => (body += d)).on("end", () => {
      const m = JSON.parse(body);
      a.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: m.method === "eth_chainId" ? "0x2105" : `0x${(5_000_001).toString(16).padStart(64, "0")}` }));
    });
  });
  await new Promise((done) => rpc.listen(0, "127.0.0.1", done));
  t.after(() => rpc.close());
  const r = await c.start(["wallet"], { VET402_PAYMENT_RPC_URL: `http://127.0.0.1:${rpc.address().port}` });
  assert.match(r.out, /^Can spend   \$2\.00 now, up to \$0\.50 per payment$/m);
  assert.ok(r.out.endsWith('This wallet holds more than suggested. Move the rest to a wallet that AI agents cannot reach.\nTake out    Enter the recovery words, or the key you imported, in a wallet app that supports Base and send the USDC from there.\n            That app needs a little ETH on Base for the network fee. To see the words, run: cd ~ && npx -y vet402@latest wallet backup\n'), r.out);
});

test("the release check: it passes with the right packages on npm, and stops for each one that is missing or too old", unix, async (t) => {
  const own = JSON.parse(readFileSync(join(HERE, "../package.json"), "utf8"));
  assert.equal(own.scripts.prepublishOnly, "node scripts/check-release.mjs");
  // The release turns scripts on, which the root .npmrc turns off.
  assert.match(readFileSync(join(HERE, "../../../scripts/release-packages.mjs"), "utf8"), /run\("npm", \["publish", "--ignore-scripts=false", /);
  // vet402 goes out under next, and gets latest only after the check.
  assert.match(readFileSync(join(HERE, "../../../scripts/release-packages.mjs"), "utf8"), /pkg\.name === "vet402" \? \["--tag", "next"\][^]*"scripts\/check-release\.mjs", "--latest"[^]*"dist-tag", "add"/);
  const wallet = { ".": "./x.js", "./wallet": "./w.js" };
  const good = {
    "@vet402/sdk": { "0.15.1": { exports: { ".": "./x.js" } }, "0.16.0": { exports: wallet } },
    "@vet402/mcp-server": { "0.5.1": {}, [MCP_SERVER_VERSION]: { dependencies: { "@vet402/sdk": "^0.16.0" }, _hasShrinkwrap: true } },
    vet402: { [own.version]: { _hasShrinkwrap: true } },
  };
  let npm;
  const registry = createServer((q, a) => {
    const name = decodeURIComponent(q.url.slice(1).split("?")[0]);
    const versions = npm[name];
    if (!versions) return a.writeHead(404).end('{"error":"not found"}');
    a.setHeader("content-type", "application/json");
    a.end(JSON.stringify({ name, "dist-tags": { latest: Object.keys(versions).at(-1) }, versions: Object.fromEntries(Object.entries(versions).map(([v, m]) => [v, { name, version: v, ...m, dist: { tarball: "http://127.0.0.1:9/x.tgz" } }])) }));
  });
  await new Promise((done) => registry.listen(0, "127.0.0.1", done));
  t.after(() => registry.close());
  const home = realpathSync(mkdtempSync(join(tmpdir(), "vet402-release-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const check = (at = `http://127.0.0.1:${registry.address().port}/`, args = [], more = {}) => new Promise((resolve) => {
    const child = spawn(process.execPath, [join(HERE, "../scripts/check-release.mjs"), ...args], { env: { ...more, HOME: home, PATH: process.env["PATH"], npm_config_registry: at, npm_config_cache: join(home, "npm"), npm_config_fetch_retries: "0", npm_config_update_notifier: "false", NODE_OPTIONS: `--import=${GUARD}`, VET402_TEST_CONNECTIONS: CONNECTIONS } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
  });
  npm = good;
  const ok = await check();
  assert.equal(ok.code, 0, ok.out);
  const { "0.16.0": _new, ...oldSdk } = good["@vet402/sdk"];
  const { [MCP_SERVER_VERSION]: _server, ...oldServer } = good["@vet402/mcp-server"];
  const wrong = [
    [{ ...good, "@vet402/sdk": oldSdk }, /vet402 [\d.]+ needs @vet402\/sdk \^0\.16\.0, and npm has no such version/],
    [{ ...good, "@vet402/sdk": { "0.16.0": { exports: { ".": "./x.js" } } } }, /0\.16\.0 has no "\.\/wallet"/],
    [{ ...good, "@vet402/sdk": { ...good["@vet402/sdk"], "0.16.1": { exports: { ".": "./x.js" } } } }, /0\.16\.1 has no "\.\/wallet"/],
    [{ ...good, "@vet402/mcp-server": oldServer }, /Publish vet402 with --tag next, then @vet402\/mcp-server, then move the tag latest/],
    [{ ...good, "@vet402/mcp-server": { [MCP_SERVER_VERSION]: { dependencies: { "@vet402/sdk": "^0.15.1" } } } }, /mcp-server [\d.]+ accepts @vet402\/sdk \^0\.15\.1, and 0\.15\.1 has no/],
    [{ "@vet402/sdk": good["@vet402/sdk"] }, /npm does not have it/],
    [{ ...good, "@vet402/mcp-server": { [MCP_SERVER_VERSION]: { dependencies: { "@vet402/sdk": "^0.16.0" } } } }, /mcp-server [\d.]+ is on npm without npm-shrinkwrap\.json/],
  ];
  for (const [state, why] of wrong) {
    npm = state;
    const r = await check();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, why);
  }
  // The first publish of vet402, under the tag next, comes before the server that depends on it.
  const next = { npm_config_tag: "next" };
  npm = { ...good, "@vet402/mcp-server": oldServer };
  assert.equal((await check(undefined, [], next)).code, 0);
  assert.equal((await check(undefined, ["--latest"], next)).code, 1);
  npm = { ...good, "@vet402/sdk": oldSdk };
  assert.equal((await check(undefined, [], next)).code, 1);
  npm = good;
  assert.equal((await check(undefined, ["--latest"])).code, 0);
  for (const [vet402, why] of [[{ [own.version]: {} }, /vet402 [\d.]+ is on npm without npm-shrinkwrap\.json/], [undefined, /npm does not have vet402/]]) {
    npm = { ...good, vet402 };
    const r = await check(undefined, ["--latest"]);
    assert.equal(r.code, 1);
    assert.match(r.out, why);
  }
  const down = await check("http://127.0.0.1:9/");
  assert.equal(down.code, 1);
  assert.match(down.out, /gave no answer/);
});

test("the version that setup starts is the one in this repository, and the ranges take the versions of this release", () => {
  const pkg = (p) => JSON.parse(readFileSync(join(HERE, "../..", p, "package.json"), "utf8"));
  const [sdk, server, own] = [pkg("sdk"), pkg("mcp-server"), pkg("vet402")];
  assert.equal(server.version, MCP_SERVER_VERSION);
  assert.ok(sdk.exports["./wallet"]);
  assert.equal(own.dependencies["@vet402/sdk"], `^${sdk.version}`);
  assert.equal(server.dependencies["@vet402/sdk"], `^${sdk.version}`);
  assert.equal(server.dependencies["vet402"], `^${own.version}`);
});

test("README: the wallet commands are written in the form that works in any folder", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.doesNotMatch(readme, /npx vet402 (?:setup|wallet)/);
  assert.doesNotMatch(readme, /(?<!cd ~ && )npx -y vet402@latest (?:setup|wallet)/);
  for (const text of [
    "```bash\ncd ~ && npx -y vet402@latest setup\n```\n\nKeep the `cd ~` part. npx reads settings and programs from the folder it runs in, and a project you downloaded can bring its own.",
    "If the limits file is deleted, setup writes the first limits again. The 24-hour total uses this computer's clock.",
    "To delete them, run `rm -r ~/.vet402/backup`.",
    "This wallet holds USDC on Base and pays sellers that accept it. Send USDC on the Base network and on no other. Start with 1 USDC, check that it arrives, and keep up to 5 USDC.",
    'To take money out, enter the recovery words in a wallet app that supports Base and send the USDC from there. To see the words, run `cd ~ && npx -y vet402@latest wallet backup`. That app needs a little ETH on Base for the network fee. vet402 has no command that sends money out.',
  ]) assert.ok(readme.includes(text), text);
});

test("commands without a wallet start without the wallet files", (t) => {
  const pkg = fileURLToPath(new URL("..", import.meta.url));
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "vet402-lazy-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(join(pkg, "dist"), join(dir, "dist"), { recursive: true });
  for (const n of readdirSync(join(dir, "dist"))) if (n.startsWith("wallet-")) rmSync(join(dir, "dist", n));
  copyFileSync(join(pkg, "package.json"), join(dir, "package.json"));
  symlinkSync(join(pkg, "node_modules"), join(dir, "node_modules"));
  assert.equal(spawnSync(process.execPath, [join(dir, "dist/cli.js"), "init", "--mcp"]).status, 0);
  assert.equal(spawnSync(process.execPath, [join(dir, "dist/cli.js"), "wallet", "backup"]).status, 3);
});

test("viem is a dependency of the two packages that sign, in the version their tests use", () => {
  for (const p of ["mcp-server", "vet402"]) {
    const pkg = JSON.parse(readFileSync(join(HERE, "../..", p, "package.json"), "utf8"));
    const lock = JSON.parse(readFileSync(join(HERE, "../..", p, "package-lock.json"), "utf8"));
    assert.equal(pkg.dependencies.viem, `^${lock.packages["node_modules/viem"].version}`);
  }
});

test("npm-shrinkwrap.json: made with the tested versions, and a release without it or with another hash stops", unix, async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "vet402-shrinkwrap-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const hashOf = (s) => `sha512-${createHash("sha512").update(s).digest("base64")}`;
  let sdkHash, seen, locked = "1.0.0", holder = "sdk";
  const registry = createServer((q, a) => {
    const name = decodeURIComponent(q.url.slice(1).split("?")[0]);
    const known = { "@vet402/sdk": { "0.16.0": { dependencies: { deep: "^1.0.0" } } }, deep: { "1.0.0": {}, "1.0.1": {} } }[name];
    if (!known) return a.writeHead(404).end("{}");
    const reads = (seen[name] = (seen[name] ?? 0) + 1);
    a.setHeader("content-type", "application/json");
    const at = `http://127.0.0.1:${registry.address().port}`;
    a.end(JSON.stringify({ name, "dist-tags": { latest: Object.keys(known).at(-1) }, versions: Object.fromEntries(Object.entries(known).map(([v, m]) => [v, { name, version: v, ...m, dist: { tarball: `${at}/${name}/-/${v}.tgz`, ...(name === "deep" ? { integrity: hashOf(v) } : sdkHash(reads)) } }])) }));
  });
  await new Promise((done) => registry.listen(0, "127.0.0.1", done));
  t.after(() => registry.close());
  const script = join(HERE, "../../../scripts/npm-shrinkwrap.mjs");
  const file = join(base, "pkg/npm-shrinkwrap.json");
  for (const d of ["pkg", "sdk"]) mkdirSync(join(base, d));
  const make = (dependencies, args = ["--make", dirname(file)], more = {}) => new Promise((resolve) => {
    seen = {};
    writeFileSync(join(base, "pkg/package.json"), JSON.stringify({ name: "x", version: "1.0.0", dependencies, devDependencies: { nowhere: "1" } }));
    const deep = { "node_modules/deep": { version: locked, resolved: `http://127.0.0.1:${registry.address().port}/deep/-/${locked}.tgz`, integrity: hashOf(locked) } };
    const lock = (d, packages) => writeFileSync(join(base, d, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "": {}, ...packages, ...(holder === d ? deep : {}) } }));
    lock("pkg", { "../sdk": { version: "0.16.0" }, "node_modules/@vet402/sdk": { resolved: "../sdk", link: true } });
    lock("sdk", {});
    const child = spawn(process.execPath, [script, ...args], { cwd: dirname(file), env: { HOME: base, PATH: `${dirname(process.execPath)}:${process.env["PATH"]}`, npm_config_registry: `http://127.0.0.1:${registry.address().port}/`, npm_config_cache: join(base, `npm-${Math.random()}`), npm_config_fetch_retries: "0", npm_config_update_notifier: "false", NODE_OPTIONS: `--import=${GUARD}`, VET402_TEST_CONNECTIONS: CONNECTIONS, ...more } });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, err }));
  });
  sdkHash = () => ({ integrity: hashOf("sdk") });
  for (holder of ["sdk", "pkg"]) {
    const ok = await make({ "@vet402/sdk": "^0.16.0" });
    assert.equal(ok.code, 0, ok.err);
    const { packages } = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(Object.entries(packages).slice(1).map(([k, p]) => [k, p.version, p.integrity]), [["node_modules/@vet402/sdk", "0.16.0", hashOf("sdk")], ["node_modules/deep", "1.0.0", hashOf("1.0.0")]]);
  }
  // A tested version that the ranges do not take any more, and a package that is in no package-lock.json.
  for ([holder, locked] of [["sdk", "0.9.0"], ["pkg", "0.9.0"], ["none", "1.0.0"]]) {
    const moved = await make({ "@vet402/sdk": "^0.16.0" });
    assert.equal(moved.code, 1, holder);
    assert.match(moved.err, /deep@1\.0\.1 is not the version in package-lock\.json/);
    assert.ok(!existsSync(file));
  }
  [holder, locked] = ["sdk", "1.0.0"];
  const wrong = [
    [{ "@vet402/sdk": "^0.17.0" }, sdkHash, /ETARGET|No matching version/],
    [{ "@vet402/sdk": "^0.16.0" }, () => ({ shasum: "0".repeat(40) }), /has no address or hash/],
    [{ "@vet402/sdk": "^0.16.0" }, (reads) => ({ integrity: hashOf(`sdk ${reads}`) }), /is not the one on npm/],
  ];
  for (const [dependencies, answer, why] of wrong) {
    sdkHash = answer;
    const r = await make(dependencies);
    assert.equal(r.code, 1, String(why));
    assert.match(r.err, why);
    assert.ok(!existsSync(file));
  }
  // From prepack: a plain npm pack makes nothing, and a publish takes the public registry and no other.
  sdkHash = () => ({ integrity: hashOf("sdk") });
  assert.equal((await make({ "@vet402/sdk": "^0.16.0" }, [], { npm_command: "pack" })).code, 0);
  assert.ok(!existsSync(file));
  const other = await make({ "@vet402/sdk": "^0.16.0" }, [], { npm_command: "publish" });
  assert.equal(other.code, 1);
  assert.match(other.err, /and not https:\/\/registry\.npmjs\.org\//);
  writeFileSync(file, "{}");
  assert.equal((await make({}, ["--remove"], { npm_command: "publish" })).code, 0);
  assert.ok(!existsSync(file));
  for (const p of ["mcp-server", "vet402"]) {
    const pkg = JSON.parse(readFileSync(join(HERE, "../..", p, "package.json"), "utf8"));
    assert.deepEqual([pkg.scripts.prepack, pkg.scripts.postpack, pkg.files.includes("npm-shrinkwrap.json")], ["node ../../scripts/npm-shrinkwrap.mjs", "node ../../scripts/npm-shrinkwrap.mjs --remove", true]);
  }
});

test("the public wording rules hold for everything that was printed above", () => {
  assert.ok(SCREENS.length > 100);
  for (const s of SCREENS) assert.doesNotMatch(s, /(?<!cd ~ && )npx -y vet402@latest/, s);
  for (const s of SCREENS) assert.doesNotMatch(s, /\b(?:we|our|us|guarantee\w*|safe|secure)\b|\u2014|;/i, s);
});

test("no process of this file asked for a connection to another computer", () => {
  const seen = readFileSync(CONNECTIONS, "utf8").trim().split("\n");
  assert.ok(seen.includes("local 127.0.0.1"), "the guard was loaded");
  assert.deepEqual(seen.filter((l) => !l.startsWith("local ")), []);
});
