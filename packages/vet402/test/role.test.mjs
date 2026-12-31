import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../dist/cli.js";
import { runRole } from "../dist/role.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const DRIVE = join(HERE, "fixtures/setup/drive.mjs");

function computer(t, name = "role-home") {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "vet402-role-")));
  t.after(() => {
    spawnSync("chmod", ["-R", "u+rwX", base]);
    rmSync(base, { recursive: true, force: true });
  });
  const home = join(base, name);
  mkdirSync(home, { recursive: true });
  const envBase = { HOME: home, VET402_ROLES: "1", PATH: "/usr/bin:/bin" };
  const sink = () => {
    let t = "";
    return { write: (s) => { t += s; return true; }, get text() { return t; } };
  };
  return {
    home,
    base,
    putKey(name, secret) {
      const p = join(home, name);
      writeFileSync(p, `${secret}\n`, { mode: 0o600 });
      return p;
    },
    mkEnv(more = {}) {
      return { ...envBase, ...more };
    },
    async role(argv, more = {}) {
      const out = sink();
      const err = sink();
      const code = await runRole(argv, out, err, { home, env: { ...envBase, ...more } });
      return { code, out: out.text, err: err.text, all: out.text + err.text };
    },
    spawnRole(argv, more = {}) {
      return spawnSync(process.execPath, [DRIVE, "role", ...argv], {
        encoding: "utf8",
        cwd: base,
        env: c.mkEnv(more),
      });
    },
    rolesJson() {
      return JSON.parse(readFileSync(join(home, ".vet402/roles.json"), "utf8"));
    },
  };
}

test("role without VET402_ROLES answers まだ開いていない", async () => {
  const err = { text: "", write(s) { this.text += s; return true; } };
  const code = await runRole(["list"], { write: () => true }, err, { env: {} });
  assert.equal(code, 3);
  assert.match(err.text, /まだ開いていない/);
});

test("role --help mentions stage note in Japanese", async () => {
  const out = { text: "", write(s) { this.text += s; return true; } };
  const code = await runRole(["--help"], out, { write: () => true }, { env: { VET402_ROLES: "1" } });
  assert.equal(code, 0);
  assert.match(out.text, /設定だけ。買う道にはまだつながっていない/);
});

test("main help does not list role at the top", async () => {
  const err = { text: "", write(s) { this.text += s; return true; } };
  const code = await main(["nope"], { write: () => true }, err);
  assert.equal(code, 3);
  assert.doesNotMatch(err.text, /role add/);
});

test("key file bytes never appear in errors or output", async (t) => {
  const c = computer(t);
  const secret = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef";
  const key = c.putKey("secret.key", secret);
  const r1 = await c.role([
    "add",
    "--name",
    "a",
    "--address",
    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "--key-file",
    join(c.home, "nope.key"),
    "--max-day",
    "0.50",
    "--machine-max-day",
    "2.00",
    "--allow-host",
    "api.example.com",
  ]);
  assert.equal(r1.code, 3);
  assert.ok(!r1.all.includes(secret));
  const r2 = await c.role([
    "add",
    "--name",
    "a",
    "--address",
    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "--key-file",
    key,
    "--max-day",
    "0.50",
    "--machine-max-day",
    "2.00",
    "--allow-host",
    "api.example.com",
  ]);
  assert.equal(r2.code, 0);
  assert.ok(!r2.all.includes("deadbeef"));
});

test("concurrent role add keeps both roles", async (t) => {
  const c = computer(t);
  const k1 = c.putKey("k1", "0x1111111111111111111111111111111111111111111111111111111111111111");
  const k2 = c.putKey("k2", "0x2222222222222222222222222222222222222222222222222222222222222222");
  const baseArgs = ["add", "--max-day", "0.25", "--allow-host", "api.example.com"];
  const p1 = spawn(process.execPath, [DRIVE, "role", ...baseArgs, "--name", "one", "--address", "0x1111111111111111111111111111111111111111", "--key-file", k1, "--machine-max-day", "1.00"], {
    cwd: c.base,
    env: c.mkEnv(),
  });
  const p2 = spawn(process.execPath, [DRIVE, "role", ...baseArgs, "--name", "two", "--address", "0x2222222222222222222222222222222222222222", "--key-file", k2, "--machine-max-day", "1.00"], {
    cwd: c.base,
    env: c.mkEnv(),
  });
  const codes = await Promise.all([
    new Promise((resolve) => p1.on("close", (s) => resolve(s))),
    new Promise((resolve) => p2.on("close", (s) => resolve(s))),
  ]);
  assert.deepEqual(codes, [0, 0]);
  const data = c.rolesJson();
  assert.equal(data.roles.length, 2);
  assert.deepEqual(data.roles.map((r) => r.name).sort(), ["one", "two"]);
});

test("machine cap boundary: sum exactly at cap ok, one micro over fails", async (t) => {
  const c = computer(t);
  const k = c.putKey("k", "0x1111111111111111111111111111111111111111111111111111111111111111");
  assert.equal(
    (
      await c.role([
        "add",
        "--name",
        "a",
        "--address",
        "0x1111111111111111111111111111111111111111",
        "--key-file",
        k,
        "--max-day",
        "1.00",
        "--machine-max-day",
        "1.00",
        "--allow-host",
        "h.example",
      ])
    ).code,
    0,
  );
  const k2 = c.putKey("k2", "0x2222222222222222222222222222222222222222222222222222222222222222");
  const fail = await c.role([
    "add",
    "--name",
    "b",
    "--address",
    "0x2222222222222222222222222222222222222222",
    "--key-file",
    k2,
    "--max-day",
    "0.000001",
    "--allow-host",
    "h.example",
  ]);
  assert.equal(fail.code, 3);
  assert.match(fail.err, /machine daily cap/);
});

test("reject ~/.vet402 symlink on write", async (t) => {
  const c = computer(t);
  const real = join(c.home, "vet402-real");
  mkdirSync(real, { mode: 0o700 });
  symlinkSync(real, join(c.home, ".vet402"));
  const k = c.putKey("k", "0x1111111111111111111111111111111111111111111111111111111111111111");
  const r = await c.role([
    "add",
    "--name",
    "a",
    "--address",
    "0x1111111111111111111111111111111111111111",
    "--key-file",
    k,
    "--max-day",
    "0.50",
    "--machine-max-day",
    "2.00",
    "--allow-host",
    "api.example.com",
  ]);
  assert.equal(r.code, 3);
  assert.match(r.err, /link/);
});

test("stop file corruption modes leave role stopped", async (t) => {
  const c = computer(t);
  const k = c.putKey("k", "0x1111111111111111111111111111111111111111111111111111111111111111");
  await c.role([
    "add",
    "--name",
    "weather",
    "--address",
    "0x1111111111111111111111111111111111111111",
    "--key-file",
    k,
    "--max-day",
    "0.50",
    "--machine-max-day",
    "2.00",
    "--allow-host",
    "api.example.com",
  ]);
  const stop = join(c.home, ".vet402/role-stop");
  const cases = ["BAD\n", "weather\n\n", "weather"];
  for (const body of cases) {
    writeFileSync(stop, body, { mode: 0o600 });
    const listed = await c.role(["list", "--json"]);
    assert.equal(listed.code, 0);
    assert.match(listed.out, /"stopped": true/);
  }
});

test("role stop and start", async (t) => {
  const c = computer(t);
  const k = c.putKey("k", "0x1111111111111111111111111111111111111111111111111111111111111111");
  await c.role([
    "add",
    "--name",
    "w",
    "--address",
    "0x1111111111111111111111111111111111111111",
    "--key-file",
    k,
    "--max-day",
    "0.50",
    "--machine-max-day",
    "2.00",
    "--allow-host",
    "api.example.com",
  ]);
  assert.equal((await c.role(["stop", "w"])).code, 0);
  assert.match((await c.role(["list", "--json"])).out, /"stopped": true/);
  assert.equal((await c.role(["start", "w"])).code, 0);
  assert.match((await c.role(["list", "--json"])).out, /"stopped": false/);
});

test("role add rejects invalid role names", async (t) => {
  const c = computer(t);
  const k = c.putKey("k", "0x1111111111111111111111111111111111111111111111111111111111111111");
  for (const name of ["A", "../x", "a".repeat(33), "天気"]) {
    const r = await c.role([
      "add",
      "--name",
      name,
      "--address",
      "0x1111111111111111111111111111111111111111",
      "--key-file",
      k,
      "--max-day",
      "0.50",
      "--machine-max-day",
      "2.00",
      "--allow-host",
      "api.example.com",
    ]);
    assert.equal(r.code, 3);
    assert.equal(existsSync(join(c.home, ".vet402/roles.json")), false);
  }
});

test("role add refuses to replace corrupt roles.json", async (t) => {
  const c = computer(t);
  const k1 = c.putKey("k1", "0x1111111111111111111111111111111111111111111111111111111111111111");
  const k2 = c.putKey("k2", "0x2222222222222222222222222222222222222222222222222222222222222222");
  const rolesPath = join(c.home, ".vet402/roles.json");
  mkdirSync(join(c.home, ".vet402"), { recursive: true, mode: 0o700 });
  const corrupt = {
    version: 1,
    machineMaxPerDayUsd: "5.00",
    roles: [
      {
        name: "a",
        address: "0x1111111111111111111111111111111111111111",
        keyFile: k1,
        allowHosts: ["h.example"],
        maxPerDayUsd: "0.50",
      },
      {
        name: "b",
        address: "0x2222222222222222222222222222222222222222",
        keyFile: k2,
        allowHosts: ["h.example"],
        maxPerDayUsd: "0.50",
      },
    ],
    note: "x",
  };
  writeFileSync(rolesPath, `${JSON.stringify(corrupt, null, 2)}\n`, { mode: 0o600 });
  const before = readFileSync(rolesPath, "utf8");
  const k3 = c.putKey("k3", "0x3333333333333333333333333333333333333333333333333333333333333333");
  const r = await c.role([
    "add",
    "--name",
    "c",
    "--address",
    "0x3333333333333333333333333333333333333333",
    "--key-file",
    k3,
    "--max-day",
    "0.10",
    "--machine-max-day",
    "5",
    "--allow-host",
    "h.example",
  ]);
  assert.equal(r.code, 3);
  assert.match(r.err, /Refusing to replace/);
  assert.equal(readFileSync(rolesPath, "utf8"), before);
});

test("role add rejects hardlinked key files", async (t) => {
  const c = computer(t);
  const k1 = c.putKey("k1", "0x1111111111111111111111111111111111111111111111111111111111111111");
  await c.role([
    "add",
    "--name",
    "a",
    "--address",
    "0x1111111111111111111111111111111111111111",
    "--key-file",
    k1,
    "--max-day",
    "0.50",
    "--machine-max-day",
    "2.00",
    "--allow-host",
    "api.example.com",
  ]);
  const k2 = join(c.home, "k2");
  linkSync(k1, k2);
  const r = await c.role([
    "add",
    "--name",
    "b",
    "--address",
    "0x2222222222222222222222222222222222222222",
    "--key-file",
    k2,
    "--max-day",
    "0.50",
    "--allow-host",
    "api.example.com",
  ]);
  assert.equal(r.code, 3);
  assert.match(r.err, /key file/);
  assert.equal(c.rolesJson().roles.length, 1);
});

test("role add rejects key in world-writable directory", async (t) => {
  const c = computer(t);
  const loose = join(c.home, "loose");
  mkdirSync(loose, { mode: 0o777 });
  const key = join(loose, "k");
  writeFileSync(key, "0x1111111111111111111111111111111111111111111111111111111111111111\n", { mode: 0o600 });
  chmodSync(loose, 0o777);
  const r = await c.role([
    "add",
    "--name",
    "a",
    "--address",
    "0x1111111111111111111111111111111111111111",
    "--key-file",
    key,
    "--max-day",
    "0.50",
    "--machine-max-day",
    "2.00",
    "--allow-host",
    "api.example.com",
  ]);
  assert.equal(r.code, 3);
  assert.match(r.err, /not a private regular file/);
});

test("roles.json symlink blocks load and add", async (t) => {
  const c = computer(t);
  const k = c.putKey("k", "0x1111111111111111111111111111111111111111111111111111111111111111");
  const realDir = join(c.home, "roles-real");
  mkdirSync(realDir, { recursive: true });
  const realFile = join(realDir, "roles.json");
  const { loadRoles, rolesPaths } = await import("@vet402/sdk/roles");
  const good = {
    version: 1,
    machineMaxPerDayUsd: "2.00",
    roles: [
      {
        name: "weather",
        address: "0x1111111111111111111111111111111111111111",
        keyFile: k,
        allowHosts: ["api.example.com"],
        maxPerDayUsd: "0.50",
      },
    ],
  };
  writeFileSync(realFile, `${JSON.stringify(good, null, 2)}\n`, { mode: 0o600 });
  mkdirSync(join(c.home, ".vet402"), { recursive: true, mode: 0o700 });
  symlinkSync(realFile, join(c.home, ".vet402/roles.json"));
  const loaded = await loadRoles(rolesPaths(c.home));
  assert.equal(loaded.ok, false);
  assert.equal(loaded.code, "roles_invalid");
  const k2 = c.putKey("k2", "0x2222222222222222222222222222222222222222222222222222222222222222");
  const add = await c.role([
    "add",
    "--name",
    "b",
    "--address",
    "0x2222222222222222222222222222222222222222",
    "--key-file",
    k2,
    "--max-day",
    "0.50",
    "--allow-host",
    "api.example.com",
  ]);
  assert.equal(add.code, 3);
  assert.match(add.err, /link/);
});

test("role stop unknown name fails without creating stop file", async (t) => {
  const c = computer(t);
  const k = c.putKey("k", "0x1111111111111111111111111111111111111111111111111111111111111111");
  await c.role([
    "add",
    "--name",
    "weather",
    "--address",
    "0x1111111111111111111111111111111111111111",
    "--key-file",
    k,
    "--max-day",
    "0.50",
    "--machine-max-day",
    "2.00",
    "--allow-host",
    "api.example.com",
  ]);
  const r = await c.role(["stop", "weathr"]);
  assert.equal(r.code, 3);
  assert.equal(existsSync(join(c.home, ".vet402/role-stop")), false);
});

test("remove clears stop line for removed role", async (t) => {
  const c = computer(t);
  const k = c.putKey("k", "0x1111111111111111111111111111111111111111111111111111111111111111");
  await c.role([
    "add",
    "--name",
    "weather",
    "--address",
    "0x1111111111111111111111111111111111111111",
    "--key-file",
    k,
    "--max-day",
    "0.50",
    "--machine-max-day",
    "2.00",
    "--allow-host",
    "api.example.com",
  ]);
  assert.equal((await c.role(["stop", "weather"])).code, 0);
  assert.equal((await c.role(["remove", "--name", "weather"])).code, 0);
  const stopPath = join(c.home, ".vet402/role-stop");
  assert.ok(!existsSync(stopPath) || readFileSync(stopPath, "utf8") === "");
});

test("missing existing role key blocks add", async (t) => {
  const c = computer(t);
  const k1 = c.putKey("k1", "0x1111111111111111111111111111111111111111111111111111111111111111");
  await c.role([
    "add",
    "--name",
    "a",
    "--address",
    "0x1111111111111111111111111111111111111111",
    "--key-file",
    k1,
    "--max-day",
    "0.50",
    "--machine-max-day",
    "2.00",
    "--allow-host",
    "api.example.com",
  ]);
  unlinkSync(k1);
  const k2 = c.putKey("k2", "0x2222222222222222222222222222222222222222222222222222222222222222");
  const r = await c.role([
    "add",
    "--name",
    "b",
    "--address",
    "0x2222222222222222222222222222222222222222",
    "--key-file",
    k2,
    "--max-day",
    "0.50",
    "--allow-host",
    "api.example.com",
  ]);
  assert.equal(r.code, 3);
  assert.match(r.err, /cannot be identified/);
});

test("cmdRemove writes roles.json before it rewrites role-stop", () => {
  const src = readFileSync(new URL("../src/role.ts", import.meta.url), "utf8");
  const fn = src.slice(src.indexOf("async function cmdRemove"), src.indexOf("async function cmdStopStart"));
  const roleWrite = fn.indexOf("atomicWriteJson(paths.rolesFile, body)");
  const stopWrite = fn.indexOf("writeStopLines(");
  assert.notEqual(roleWrite, -1);
  assert.notEqual(stopWrite, -1);
  assert.ok(roleWrite < stopWrite);
  assert.equal(fn.indexOf("writeStopLines(", stopWrite + 1), -1);
});

test("remove leaves the role and the stop file when the stop file is corrupt", async (t) => {
  const c = computer(t);
  const k = c.putKey("k", "0x1111111111111111111111111111111111111111111111111111111111111111");
  assert.equal(
    (
      await c.role([
        "add",
        "--name",
        "weather",
        "--address",
        "0x1111111111111111111111111111111111111111",
        "--key-file",
        k,
        "--max-day",
        "0.50",
        "--machine-max-day",
        "2.00",
        "--allow-host",
        "api.example.com",
      ])
    ).code,
    0,
  );
  const rolesPath = join(c.home, ".vet402/roles.json");
  const stopPath = join(c.home, ".vet402/role-stop");
  writeFileSync(stopPath, "BAD\n", { mode: 0o600 });
  const beforeRoles = readFileSync(rolesPath, "utf8");
  const beforeStop = readFileSync(stopPath, "utf8");
  const r = await c.role(["remove", "--name", "weather"]);
  assert.equal(r.code, 3);
  assert.equal(readFileSync(rolesPath, "utf8"), beforeRoles);
  assert.equal(readFileSync(stopPath, "utf8"), beforeStop);
});
