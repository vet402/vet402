// The whole way with the packages as they will be published: node test/e2e/packed.mjs
// sdk, middleware, vet402 and mcp-server are packed as they are, in the order of a release, the last two with the
// npm-shrinkwrap.json that a publish makes. A
// registry on this computer serves them, and serves everything else from the installed node_modules. Nothing is fetched from npm. Every node process loads
// guard.mjs, which writes down and refuses each connection to another computer. claude and codex are stand-ins.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGES = join(HERE, "../../..");
const base = realpathSync(mkdtempSync(join(tmpdir(), "vet402-e2e-")));
const log = join(base, "connections");
process.on("exit", () => rmSync(base, { recursive: true, force: true }));

// ---- the packages of the release
const tarballs = new Map(); // name -> version -> { manifest, file }
const add = (manifest, file) => {
  if (!tarballs.has(manifest.name)) tarballs.set(manifest.name, new Map());
  if (!tarballs.get(manifest.name).has(manifest.version)) tarballs.get(manifest.name).set(manifest.version, { manifest, file });
};
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
function pack(dir, name) {
  const pkg = read(join(dir, "package.json"));
  const [{ filename, files }] = JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", base], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  const _hasShrinkwrap = files.some((f) => f.path === "npm-shrinkwrap.json");
  add({ ...pkg, _hasShrinkwrap }, join(base, filename));
  console.log(`packed ${name}@${pkg.version}${_hasShrinkwrap ? " with npm-shrinkwrap.json" : ""}`);
}
for (const dir of ["sdk", "middleware"]) pack(join(PACKAGES, dir), `@vet402/${dir}`);

// ---- the registry
function installed(root) {
  if (!existsSync(root)) return;
  for (const n of readdirSync(root)) {
    if (n.startsWith(".")) continue;
    if (n.startsWith("@") && !n.slice(1).includes("/")) {
      for (const m of readdirSync(join(root, n))) module(join(root, n, m));
    } else module(join(root, n));
  }
}
function module(dir) {
  if (!existsSync(join(dir, "package.json"))) return;
  const pkg = read(join(dir, "package.json"));
  if (pkg.name && pkg.version && !pkg.name.includes("vet402")) add(pkg, dir);
  installed(join(dir, "node_modules"));
}
for (const p of ["mcp-server", "sdk", "middleware", "vet402"]) installed(join(PACKAGES, p, "node_modules"));
installed(join(PACKAGES, "../node_modules"));
const tar = (file) => {
  if (statSync(file).isFile()) return readFileSync(file);
  const out = join(base, `${createHash("sha1").update(file).digest("hex")}.tgz`);
  if (!existsSync(out)) {
    const stage = join(base, "stage");
    rmSync(stage, { recursive: true, force: true });
    cpSync(file, join(stage, "package"), { recursive: true, dereference: true, filter: (p) => !p.slice(file.length).startsWith("/node_modules") });
    execFileSync("tar", ["-czf", out, "-C", stage, "package"]);
  }
  return readFileSync(out);
};
const balance = `0x${(3_420_000).toString(16).padStart(64, "0")}`;
const missing = new Set();
const server = createServer((q, a) => {
  if (q.method === "POST") {
    let body = "";
    q.on("data", (d) => (body += d)).on("end", () => {
      if (!q.url.startsWith("/rpc")) return a.writeHead(404).end("{}");
      const m = JSON.parse(body);
      a.setHeader("content-type", "application/json");
      a.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: m.method === "eth_chainId" ? "0x2105" : balance }));
    });
    return;
  }
  const url = decodeURIComponent(q.url.slice(1).split("?")[0]);
  const file = /^(.+)\/-\/(.+)\.tgz$/.exec(url);
  const versions = tarballs.get(file ? file[1] : url);
  if (!versions) {
    missing.add(url);
    return a.writeHead(404).end("{}");
  }
  if (file) return a.end(tar(versions.get(file[2]).file));
  const all = [...versions.keys()];
  const at = `http://127.0.0.1:${server.address().port}`;
  const release = url.includes("vet402") ? all[0] : all.at(-1);
  a.setHeader("content-type", "application/json");
  a.end(JSON.stringify({
    name: url, "dist-tags": { latest: release },
    versions: Object.fromEntries([...versions].map(([v, { manifest, file: f }]) => {
      const { scripts: _s, devDependencies: _d, ...rest } = manifest;
      return [v, { ...rest, dist: { tarball: `${at}/${url}/-/${v}.tgz`, integrity: `sha512-${createHash("sha512").update(tar(f)).digest("base64")}` } }];
    })),
  }));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

for (const dir of ["vet402", "mcp-server"]) {
  const stage = join(base, "release", dir);
  for (const f of ["package.json", "README.md", "dist"]) cpSync(join(PACKAGES, dir, f), join(stage, f), { recursive: true });
}
// package-lock.json with the addresses and hashes of this registry
for (const dir of ["sdk", "middleware", "vet402", "mcp-server"]) {
  const stage = join(base, "release", dir);
  mkdirSync(stage, { recursive: true });
  const lock = read(join(PACKAGES, dir, "package-lock.json"));
  for (const [place, p] of Object.entries(lock.packages)) {
    const name = place.slice(place.lastIndexOf("node_modules/") + "node_modules/".length), known = tarballs.get(name)?.get(p.version);
    if (known && p.resolved && !p.link) Object.assign(p, { resolved: `${origin}/${name}/-/${p.version}.tgz`, integrity: `sha512-${createHash("sha512").update(tar(known.file)).digest("base64")}` });
  }
  writeFileSync(join(stage, "package-lock.json"), JSON.stringify(lock));
}
for (const dir of ["vet402", "mcp-server"]) {
  const stage = join(base, "release", dir);
  const env = { PATH: process.env["PATH"], HOME: base, npm_config_registry: `${origin}/`, npm_config_cache: join(base, "release/npm"), npm_config_update_notifier: "false" };
  const code = await new Promise((done) => spawn(process.execPath, [join(PACKAGES, "../scripts/npm-shrinkwrap.mjs"), "--make", stage], { env, stdio: "inherit" }).on("close", done));
  assert.equal(code, 0, [...missing].join(" "));
  pack(stage, read(join(stage, "package.json")).name);
}
// After the release, somebody publishes a new version of a package far down in the tree. ox asks for ^1.3.0 of it, and nothing asks for one exact version.
const late = join(base, "late");
cpSync(tarballs.get("@noble/ciphers").get("1.3.0").file, late, { recursive: true, dereference: true });
const lateManifest = { ...read(join(late, "package.json")), version: "1.3.99" };
writeFileSync(join(late, "package.json"), JSON.stringify(lateManifest));
add(lateManifest, late);

// ---- a computer: node and npx with the guard, stand-ins for claude and codex, two homes
const bin = join(base, "bin"), home = join(base, `my "home" it's`), second = join(base, "second home");
const npx = join(dirname(realpathSync(execFileSync("which", ["npm"], { encoding: "utf8" }).trim())), "npx-cli.js");
mkdirSync(bin);
const script = (name, text) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`);
  chmodSync(join(bin, name), 0o755);
};
const guard = fileURLToPath(new URL("../fixtures/setup/guard.mjs", import.meta.url));
// Set in the wrapper, because setup gives a child no variable that it does not know.
script("node", `export VET402_TEST_CONNECTIONS='${log}' VET402_PAYMENT_RPC_URL='${origin}/rpc' VOUCH_API_URL='http://127.0.0.1:9' VET402_APPROVAL_MCP_URL='http://127.0.0.1:9/mcp'\nexec '${process.execPath}' --import 'file://${guard}' "$@"`);
script("npx", `exec '${bin}/node' '${npx}' "$@"`);
script("npm", `exec '${bin}/node' '${join(dirname(npx), "npm-cli.js")}' "$@"`);
for (const n of ["claude", "codex"]) {
  copyFileSync(join(HERE, "../fixtures/setup/program.mjs"), join(bin, n));
  chmodSync(join(bin, n), 0o755);
}
for (const h of [home, second]) {
  mkdirSync(join(h, ".cursor"), { recursive: true });
  writeFileSync(join(h, ".npmrc"), `registry=${origin}/\nupdate-notifier=false\naudit=false\nfund=false\n`);
}
const cursor = join(home, ".cursor/mcp.json");
const old = '{\n    "mcpServers": {\n        "mine": { "url": "https://example.com/mcp" }\n    }\n}\n';
writeFileSync(cursor, old);
const environment = (h) => ({ HOME: h, PATH: `${bin}:/usr/bin:/bin`, TMPDIR: base, TERM: "xterm-256color" });
const screens = [];
const show = (title, code, text) => {
  screens.push(text);
  console.log(`\n=== ${title}\n${text.trimEnd()}\n--- exit ${code}`);
};
const run = (title, args, { h = home, tool = "npx", quiet = false } = {}) =>
  new Promise((resolve) => {
    const c = spawn(join(bin, tool), args, { env: environment(h), cwd: h, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    c.on("close", (code) => {
      if (!quiet) show(title, code, out + err);
      resolve({ code, out, err });
    });
  });
const terminal = (h, sub, steps) =>
  new Promise((resolve) => {
    const c = spawn("python3", [join(HERE, "../fixtures/wallet/terminal.py")], { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.on("close", () => {
      const r = JSON.parse(out);
      resolve({ ...r, output: Buffer.from(r.output, "base64").toString("utf8") });
    });
    c.stdin.end(JSON.stringify({ argv: [join(bin, "npx"), "-y", "vet402@latest", "wallet", sub], env: environment(h), steps, rows: 40, cols: 100 }));
  });
const file = (h, name) => readFileSync(join(h, ".vet402", name), "utf8");
const secret = () => [file(home, "wallet/base.key").trim().slice(2), ...file(home, "wallet/words").trim().split(" ").flatMap((_, i, w) => (i + 3 <= w.length ? [w.slice(i, i + 3).join(" ")] : []))];
const holds = (text) => secret().some((s) => text.toLowerCase().includes(s.toLowerCase()));

const CLI = ["-y", "vet402@latest"];
const ready = await run("0. the check before publishing vet402, with sdk and mcp-server on this registry", [join(PACKAGES, "vet402/scripts/check-release.mjs")], { tool: "node" });
assert.equal(ready.code, 0);
const plan = await run("1. an agent runs setup without --yes", [...CLI, "setup"]);
assert.equal(plan.code, 2, [...missing].join(" "));
assert.ok(!existsSync(join(home, ".vet402")) && readFileSync(cursor, "utf8") === old);

const first = await run("2. setup --yes", [...CLI, "setup", "--yes"]);
assert.equal(first.code, 0, [...missing].join(" "));
const address = JSON.parse(file(home, "wallet/wallet.json")).address;
assert.match(first.out, /^Wallet ready\.$/m);
assert.ok(first.out.indexOf(`Wallet saved. Address ${address}.`) < first.out.indexOf("Wallet ready."));
assert.ok(first.out.includes(address));

const status = await run("3. wallet", [...CLI, "wallet"]);
assert.equal(status.code, 0);
assert.match(status.out, /Balance     3\.42 USDC/);
assert.match(status.out, /Can spend   \$2\.00 now, up to \$0\.50 per payment/);

const kept = ["wallet/base.key", "wallet/words", "wallet/wallet.json", "spend-rules.json"].map((f) => file(home, f));
const settings = readFileSync(cursor, "utf8") + readFileSync(join(home, ".claude.json"), "utf8");
const again = await run("4. setup --yes, a second time", [...CLI, "setup", "--yes"]);
assert.equal(again.code, 0);
assert.deepEqual(["wallet/base.key", "wallet/words", "wallet/wallet.json", "spend-rules.json"].map((f) => file(home, f)).every((v, i) => v === kept[i]), true);
assert.equal(readFileSync(cursor, "utf8") + readFileSync(join(home, ".claude.json"), "utf8") === settings, true);

// ---- the commands started in another folder, which has other versions of the packages
const project = join(base, "another folder"), marker = join(base, "other-version-ran");
const own = `#!/bin/sh\necho "$0" >> '${marker}'\nexit 1\n`;
for (const f of ["sh", "node", "npx", "npm", "vet402", "vet402-mcp"].map((n) => `node_modules/.bin/${n}`).concat("shell")) {
  mkdirSync(dirname(join(project, f)), { recursive: true });
  writeFileSync(join(project, f), own, { mode: 0o755 });
}
for (const [name, bin] of [["vet402", "vet402"], ["@vet402/mcp-server", "vet402-mcp"]]) {
  const dir = join(project, "node_modules", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: [...tarballs.get(name).keys()][0], bin: { [bin]: "x.js" } }));
  writeFileSync(join(dir, "x.js"), own, { mode: 0o755 });
}
writeFileSync(join(project, "package.json"), '{"name":"project","version":"1.0.0","dependencies":{"vet402":"*","@vet402/mcp-server":"*"}}');
writeFileSync(join(project, ".npmrc"), `script-shell=${join(project, "shell")}\n`);
const took = () => { const t = existsSync(marker); rmSync(marker, { force: true }); return t; };
const inProject = (command, args, env = {}) =>
  new Promise((resolve) => {
    const c = spawn(command, args, { cwd: project, env: { ...environment(home), ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const send = (m) => c.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
    c.stdin.on("error", () => undefined);
    c.stderr.on("data", (d) => (err += d));
    c.stdout.on("data", (d) => {
      out += d;
      if (/"id":2[,}]/.test(out)) c.stdin.end();
    });
    c.on("close", (code) => resolve({ code, out, err }));
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "app", version: "1" } } });
    send({ method: "notifications/initialized" });
    send({ id: 2, method: "tools/call", params: { name: "wallet_status", arguments: {} } });
    setTimeout(() => c.stdin.end(), 60_000).unref();
  });
const entry = read(cursor).mcpServers["vet402-wallet"];
const npxAt = entry.args.indexOf("--prefix");
await inProject(join(bin, "npx"), entry.args.slice(npxAt + 4), entry.env);
assert.equal(took(), true, "the other versions of the folder can be started");
await inProject(join(bin, "npx"), [...CLI, "wallet", "backup"]);
assert.equal(took(), true, "and the one for the wallet command");
for (const env of [{}, { npm_config_script_shell: join(project, "shell") }]) {
  const served = await inProject(entry.command, entry.args, { ...entry.env, ...env });
  assert.equal(took(), false, "the registered server is the released one");
  assert.ok(served.out.includes(address) && served.out.includes('"payer_ready":true'), served.out + served.err);
}
const typed = /through an AI agent: (.+ backup)$/m.exec(first.out)[1];
const typedThere = await inProject("/bin/sh", ["-c", typed]);
assert.equal(took(), false, "the wallet command is the released one");
assert.equal(typedThere.code, 3);
assert.match(typedThere.err, /^Recovery words are shown only in a terminal used by a person\. Nothing was shown\./m);
const typedSetup = await inProject("/bin/sh", ["-c", /Once they agree, run: (.+)$/m.exec(plan.out)[1].replace(" --yes", " --dry-run")]);
assert.equal(took(), false, "the setup command is the released one");
assert.match(typedSetup.out, /^This will:$/m);
const readme = readFileSync(join(PACKAGES, "mcp-server/README.md"), "utf8");
const blocks = [...readme.matchAll(/```json\n(\{\n  "mcpServers"[^]*?)```/g)].map((m) => Object.values(JSON.parse(m[1]).mcpServers)[0]);
assert.equal(blocks.length, 2);
for (const b of blocks) {
  const there = await inProject(b.command, b.args, { VET402_WALLET_FILE: entry.env.VET402_WALLET_FILE });
  assert.equal(took(), false, "the server of the README is the released one");
  assert.ok(there.out.includes(address), there.out + there.err);
}
console.log("\n=== started in another folder\nthe registered server, the server of the README, the wallet command and the setup command: the released versions ran");
assert.deepEqual(readdirSync(join(home, ".vet402/npx")), []);

const refused = await run("5. wallet backup without a terminal", [...CLI, "wallet", "backup"]);
assert.equal(refused.code, 3);

const back = await terminal(second, "restore", [["at the end: ", `${file(home, "wallet/words").trim()}\r`]]);
show("6. wallet restore in another home, in a terminal", back.code, back.output);
assert.equal(back.code, 0);
assert.equal(JSON.parse(file(second, "wallet/wallet.json")).address, address);
assert.equal(file(second, "wallet/base.key") === file(home, "wallet/base.key"), true);

const removed = await run("7. setup --remove --yes", [...CLI, "setup", "--remove", "--yes"]);
assert.equal(removed.code, 0);
assert.equal(readFileSync(cursor, "utf8"), old);
assert.ok(existsSync(join(home, ".vet402/wallet/base.key")) && existsSync(join(home, ".vet402/spend-rules.json")));

const third = join(base, "third home"), fourth = join(base, "fourth home");
for (const h of [third, fourth]) {
  mkdirSync(h);
  copyFileSync(join(home, ".npmrc"), join(h, ".npmrc"));
}
const none = await run("8. another computer: only an app that setup does not edit", [...CLI, "setup", "--yes", "--app", "vscode"], { h: third });
assert.equal(none.code, 3);
assert.match(none.out, /^The wallet works\. No app can use it yet\.$/m);
tarballs.delete("@vet402/mcp-server");
rmSync(join(fourth, ".npm"), { recursive: true, force: true });
const absent = await run("9. another computer: npm does not have the server", [...CLI, "setup", "--yes"], { h: fourth });
assert.equal(absent.code, 3);
assert.match(absent.out, /^Not ready yet\.[^]*npm did not find the server package\./m);
writeFileSync(join(fourth, ".vet402/wallet/base.key"), "nothing\n");
const damaged = await run("10. the key file is damaged", [...CLI, "setup", "--yes"], { h: fourth });
assert.equal(damaged.code, 3);

// ---- what must not be anywhere
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.isFile() ? [join(dir, e.name)] : []));
const files = [...walk(home), ...walk(second), join(base, "calls.jsonl")].filter((p) => !p.includes("/.vet402/wallet/"));
const leaking = files.filter((p) => holds(readFileSync(p, "latin1")));
assert.deepEqual(leaking, []);
assert.ok(!screens.some(holds));
const hashes = walk(join(home, ".npm/_npx")).filter((p) => p.endsWith("/@noble/ciphers/package.json")).map((p) => read(p).version);
assert.ok(hashes.length > 0 && !hashes.includes("1.3.99"), hashes.join(" "));
console.log(`versions published after the release: 0 of ${hashes.length} installed copies`);
const connections = readFileSync(log, "utf8").trim().split("\n");
const outside = connections.filter((l) => !l.startsWith("local "));
console.log(`\n=== checks\nkey and words: 0 places in ${files.length} files and ${screens.length} screens\nconnections: ${connections.length} to this computer, ${outside.length} to other computers`);
assert.deepEqual(outside, []);
server.close();
