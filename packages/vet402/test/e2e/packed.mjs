// The whole way with the packages as they will be published: node test/e2e/packed.mjs
// sdk, mcp-server and vet402 are packed from copies that carry the versions of the release. A registry on this computer serves
// them, and serves everything else from the installed node_modules. Nothing is fetched from npm. Every node process loads
// guard.mjs, which writes down and refuses each connection to another computer. claude and codex are stand-ins.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MCP_SERVER_VERSION } from "../../dist/setup-apps.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGES = join(HERE, "../../..");
const RELEASE = { sdk: "0.16.0", "mcp-server": MCP_SERVER_VERSION, vet402: "0.2.0", middleware: null };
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
for (const [dir, version] of Object.entries(RELEASE)) {
  const copy = join(base, "release", dir);
  cpSync(join(PACKAGES, dir), copy, { recursive: true, filter: (p) => !p.slice(PACKAGES.length).includes("/node_modules") });
  const pkg = read(join(copy, "package.json"));
  if (version) pkg.version = version;
  for (const [name, dep] of [["@vet402/sdk", "sdk"], ["vet402", "vet402"]]) if (pkg.dependencies?.[name]) pkg.dependencies[name] = `^${RELEASE[dep]}`;
  delete pkg.scripts;
  writeFileSync(join(copy, "package.json"), JSON.stringify(pkg));
  const [{ filename }] = JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", base], { cwd: copy, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  add(pkg, join(base, filename));
  console.log(`packed ${pkg.name}@${pkg.version}`);
}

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
  const release = ["@vet402/sdk", "@vet402/mcp-server", "vet402"].includes(url) ? all[0] : all.at(-1);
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
const plan = await run("1. an agent runs setup without --yes", [...CLI, "setup"]);
assert.equal(plan.code, 2, [...missing].join(" "));
assert.ok(!existsSync(join(home, ".vet402")) && readFileSync(cursor, "utf8") === old);

const first = await run("2. setup --yes", [...CLI, "setup", "--yes"]);
assert.equal(first.code, 0, [...missing].join(" "));
const address = JSON.parse(file(home, "wallet/wallet.json")).address;
assert.match(first.out, /^Wallet ready\.$/m);
assert.ok(first.out.includes(address));

const status = await run("3. wallet", [...CLI, "wallet"]);
assert.equal(status.code, 0);
assert.match(status.out, /Balance     3\.42 USDC/);

const kept = ["wallet/base.key", "wallet/words", "wallet/wallet.json", "spend-rules.json"].map((f) => file(home, f));
const settings = readFileSync(cursor, "utf8") + readFileSync(join(home, ".claude.json"), "utf8");
const again = await run("4. setup --yes, a second time", [...CLI, "setup", "--yes"]);
assert.equal(again.code, 0);
assert.deepEqual(["wallet/base.key", "wallet/words", "wallet/wallet.json", "spend-rules.json"].map((f) => file(home, f)).every((v, i) => v === kept[i]), true);
assert.equal(readFileSync(cursor, "utf8") + readFileSync(join(home, ".claude.json"), "utf8") === settings, true);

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

// ---- what must not be anywhere
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.isFile() ? [join(dir, e.name)] : []));
const files = [...walk(home), ...walk(second), join(base, "calls.jsonl")].filter((p) => !p.includes("/.vet402/wallet/"));
const leaking = files.filter((p) => holds(readFileSync(p, "latin1")));
assert.deepEqual(leaking, []);
assert.ok(!screens.some(holds));
const connections = readFileSync(log, "utf8").trim().split("\n");
const outside = connections.filter((l) => !l.startsWith("local "));
console.log(`\n=== checks\nkey and words: 0 places in ${files.length} files and ${screens.length} screens\nconnections: ${connections.length} to this computer, ${outside.length} to other computers`);
assert.deepEqual(outside, []);
server.close();
