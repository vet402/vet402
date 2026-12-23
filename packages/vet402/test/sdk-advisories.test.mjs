// x402 SDK versions from lockfiles, and the comparison with published advisories (OSV). No network: OSV is a fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseLockfile, isX402PackageName, lockfileKind, compareWithAdvisories, compareVersions, audit, renderAuditTable } from "../dist/audit.js";
import { main } from "../dist/cli.js";

const versions = (r) => r.packages.map((p) => `${p.name}@${p.version}`).sort();
const local = (r) => r.notPublished.map((p) => p.name).sort();

test("package names with an x402 part count, look-alikes do not", () => {
  for (const n of ["x402", "@x402/core", "x402-next", "@coinbase/x402", "fastapi-x402"]) assert.ok(isX402PackageName(n), n);
  for (const n of ["vet402", "@vet402/sdk", "x4020", "express"]) assert.ok(!isX402PackageName(n), n);
});

test("package-lock.json v3: nested copies, aliases, workspaces, git sources", () => {
  const r = parseLockfile("package-lock.json", JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "": { name: "shop", dependencies: { x402: "^0.5.0" } },
      "node_modules/x402": { version: "0.5.1", resolved: "https://registry.npmjs.org/x402/-/x402-0.5.1.tgz" },
      "node_modules/a/node_modules/x402": { version: "0.6.0" },
      "node_modules/pay": { name: "x402-express", version: "0.4.0" },
      "node_modules/@x402/evm": { resolved: "packages/evm", link: true },
      "packages/evm": { name: "@x402/evm", version: "9.9.9" },
      "node_modules/@x402/svm": { version: "2.0.0", resolved: "git+ssh://git@github.com/a/b.git#abc" },
      "node_modules/express": { version: "4.0.0" },
    },
  }));
  assert.deepEqual(versions(r), ["x402-express@0.4.0", "x402@0.5.1", "x402@0.6.0"]);
  assert.deepEqual(local(r), ["@x402/evm", "@x402/svm"]);
});

test("package-lock.json v1 reads nested dependencies", () => {
  const r = parseLockfile("package-lock.json", JSON.stringify({ lockfileVersion: 1, dependencies: { a: { version: "1.0.0", dependencies: { x402: { version: "0.4.3" } } }, y: { version: "npm:x402-hono@0.5.0" } } }));
  assert.deepEqual(versions(r), ["x402-hono@0.5.0", "x402@0.4.3"]);
});

test("pnpm-lock.yaml v9, v6 and v5 keys, and link: importers", () => {
  const v9 = "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      '@x402/core':\n        specifier: workspace:~\n        version: link:../core\n      x402:\n        specifier: ^0.5.0\n        version: 0.5.1(react@19.1.0)\n\npackages:\n\n  '@coinbase/x402@0.5.1':\n    resolution: {integrity: sha512-x}\n\n  x402@0.5.1:\n    resolution: {integrity: sha512-x}\n\nsnapshots:\n\n  x402@0.5.1(react@19.1.0)(typescript@5.9.2):\n    dependencies:\n      x402: 0.5.3(y@1)\n";
  const r = parseLockfile("pnpm-lock.yaml", v9);
  assert.deepEqual(versions(r), ["@coinbase/x402@0.5.1", "x402@0.5.1"]);
  assert.deepEqual(local(r), ["@x402/core"]);
  assert.deepEqual(versions(parseLockfile("pnpm-lock.yaml", "lockfileVersion: '6.0'\npackages:\n\n  /@x402/svm@2.5.0(a@1):\n    dev: false\n")), ["@x402/svm@2.5.0"]);
  assert.deepEqual(versions(parseLockfile("pnpm-lock.yaml", "lockfileVersion: 5.4\npackages:\n\n  /@x402/svm/2.5.0_a@1:\n    dev: false\n  /x402/0.5.0:\n    dev: false\n")), ["@x402/svm@2.5.0", "x402@0.5.0"]);
});

test("yarn.lock v1 and berry", () => {
  const v1 = '# yarn lockfile v1\n\n\n"@x402/svm@^2.0.0", "@x402/svm@^2.1.0":\n  version "2.5.0"\n  resolved "https://registry.yarnpkg.com/@x402/svm/-/svm-2.5.0.tgz#abc"\n\nx402@^0.5.0:\n  version "0.5.1"\n';
  assert.deepEqual(versions(parseLockfile("yarn.lock", v1)), ["@x402/svm@2.5.0", "x402@0.5.1"]);
  const berry = '__metadata:\n  version: 8\n\n"x402@npm:^0.5.0":\n  version: 0.5.1\n  resolution: "x402@npm:0.5.1"\n\n"@x402/core@workspace:packages/core":\n  version: 0.0.0-use.local\n  resolution: "@x402/core@workspace:packages/core"\n';
  const r = parseLockfile("yarn.lock", berry);
  assert.deepEqual(versions(r), ["x402@0.5.1"]);
  assert.deepEqual(local(r), ["@x402/core"]);
});

test("bun.lock", () => {
  const r = parseLockfile("bun.lock", '{\n  "lockfileVersion": 1,\n  "packages": {\n    "x402": ["x402@0.5.1", "", {}, "sha512-x"],\n    "@x402/core": ["@x402/core@workspace:packages/core"],\n  }\n}\n');
  assert.deepEqual(versions(r), ["x402@0.5.1"]);
  assert.deepEqual(local(r), ["@x402/core"]);
});

test("uv.lock, poetry.lock and Pipfile.lock", () => {
  const uv = 'version = 1\n\n[[package]]\nname = "x402"\nversion = "2.2.0"\nsource = { registry = "https://pypi.org/simple" }\ndependencies = [\n    { name = "httpx" },\n]\n\n[[package]]\nname = "fastapi_x402"\nversion = "1.0"\nsource = { editable = "../x" }\n';
  const r = parseLockfile("uv.lock", uv);
  assert.deepEqual(versions(r), ["x402@2.2.0"]);
  assert.deepEqual(local(r), ["fastapi-x402"]);
  const poetry = '[[package]]\nname = "x402"\nversion = "0.2.1"\n\n[package.dependencies]\nname = "9"\n\n[[package]]\nname = "x402-git"\nversion = "0.1"\n\n[package.source]\ntype = "git"\n\n[metadata]\nlock-version = "2.0"\n';
  const p = parseLockfile("poetry.lock", poetry);
  assert.deepEqual(versions(p), ["x402@0.2.1"]);
  assert.deepEqual(local(p), ["x402-git"]);
  assert.deepEqual(versions(parseLockfile("Pipfile.lock", '{"_meta":{},"default":{"x402":{"version":"==0.2.1"}}}')), ["x402@0.2.1"]);
});

test("a lockfile in an unknown shape is unreadable, never an empty answer", () => {
  for (const [name, text] of [["package-lock.json", "{"], ["package-lock.json", "[]"], ["pnpm-lock.yaml", "hello"], ["yarn.lock", "hello"], ["bun.lock", "hello"], ["uv.lock", "hello"], ["go.sum", "x"]]) {
    assert.throws(() => parseLockfile(name, text), /lockfile_unreadable/, `${name} ${text}`);
  }
  assert.equal(lockfileKind("go.sum"), "unread_format");
  assert.equal(lockfileKind("package.json"), null);
});

test("version order", () => {
  const lt = (a, b, e = "npm") => assert.equal(compareVersions(a, b, e), -1, `${a} < ${b}`);
  lt("0.5.1", "0.5.2"); lt("0.5.2-beta.1", "0.5.2"); lt("0.9.0", "0.10.0"); lt("1.0.0-beta.2", "1.0.0-beta.11");
  lt("2.3.0rc1", "2.3.0", "PyPI"); lt("2.3", "2.3.1", "PyPI"); lt("2.3.0", "2.3.0.post1", "PyPI");
  assert.equal(compareVersions("latest", "1.0.0", "npm"), null);
});

// Shape of the real GHSA-3j63-5h8p-gf7c answer read from OSV on 2026-12-23.
const VULN = { id: "GHSA-3j63-5h8p-gf7c", summary: "x402 SDK vulnerable in outdated versions in resource servers for builders", database_specific: { severity: "HIGH" }, affected: [
  { package: { name: "x402-next", ecosystem: "npm" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "9.9.9" }] }] },
  { package: { name: "x402", ecosystem: "npm" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "0.5.2" }] }, { type: "SEMVER", events: [{ introduced: "1.0.0" }, { fixed: "1.2.0" }] }] },
] };
const pkg = (version) => ({ name: "x402", ecosystem: "npm", version });
const osv = (handler) => async (url, init) => {
  assert.equal(url, "https://api.osv.dev/v1/query");
  assert.equal(init.redirect, "error");
  return handler(JSON.parse(init.body));
};

test("affected version: id, url, severity and the fix of its own range", async () => {
  const seen = [];
  const [r] = await compareWithAdvisories([pkg("0.5.1")], { fetch: osv((b) => { seen.push(b); return Response.json({ vulns: [VULN] }); }) });
  assert.deepEqual(seen, [{ package: { name: "x402", ecosystem: "npm" }, version: "0.5.1" }]);
  assert.equal(r.status, "advisory_found");
  assert.deepEqual(r.advisories, [{ id: VULN.id, aliases: [], url: `https://github.com/advisories/${VULN.id}`, severity: "HIGH", summary: VULN.summary, fixedIn: ["0.5.2"] }]);
});

test("an old version without an advisory is not reported, and a withdrawn advisory does not count", async () => {
  const [a] = await compareWithAdvisories([pkg("0.0.1")], { fetch: osv(() => Response.json({})) });
  assert.deepEqual([a.status, a.advisories], ["none_published", []]);
  const [b] = await compareWithAdvisories([pkg("0.5.1")], { fetch: osv(() => Response.json({ vulns: [{ ...VULN, withdrawn: "2026-01-01T00:00:00Z" }] })) });
  assert.equal(b.status, "none_published");
});

test("when OSV cannot be read the answer is unread, never none_published", async () => {
  const cases = {
    http500: () => new Response("x", { status: 500 }),
    html: () => new Response("<html>", { status: 200 }),
    shape: () => Response.json({ vulns: "none" }),
    array: () => Response.json([]),
    endless: () => Response.json({ vulns: [], next_page_token: "more" }),
    network: () => { throw new Error("down"); },
    huge: () => new Response(new Uint8Array(3 * 1024 * 1024)),
  };
  for (const [name, h] of Object.entries(cases)) {
    const [r] = await compareWithAdvisories([pkg("0.5.1")], { fetch: osv(h) });
    assert.deepEqual([r.status, r.advisories], ["unread", []], name);
  }
  const many = await compareWithAdvisories([pkg("0.5.1"), pkg("0.6.0")], { maxPackages: 1, fetch: osv(() => Response.json({})) });
  assert.deepEqual(many.map((m) => m.status), ["none_published", "unread"]);
});

test("npx vet402 audit --advisories compares, and without the flag nothing is sent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vet402-adv-"));
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ vulns: [VULN] }); };
  try {
    mkdirSync(join(dir, "node_modules/x"), { recursive: true });
    const lock = JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/x402": { version: "0.5.1" } } });
    writeFileSync(join(dir, "package-lock.json"), lock);
    writeFileSync(join(dir, "node_modules/x/package-lock.json"), "{");
    writeFileSync(join(dir, "go.sum"), "x");
    const plain = await audit({ path: dir });
    assert.equal(calls, 0);
    assert.equal(plain.sdk, undefined);
    const out = { text: "", write(s) { this.text += s; return true; } };
    const code = await main(["audit", dir, "--advisories"], out, out);
    assert.equal(calls, 1);
    assert.match(out.text, /x402@0\.5\.1 \| advisory_found \| GHSA-3j63-5h8p-gf7c .*fixed in 0\.5\.2/);
    assert.match(out.text, /go\.sum .*not read/);
    assert.equal(code, 1);
    globalThis.fetch = async () => { throw new Error("down"); };
    const down = await audit({ path: dir, advisories: true });
    assert.match(renderAuditTable(down), /x402@0\.5\.1 \| unread/);
  } finally {
    globalThis.fetch = realFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lockfile of an unknown shape is unread, and one that says it is empty is read", () => {
  const unread = {
    "package-lock.json": ['{"lockfileVersion":3,"packages":[]}', '{"lockfileVersion":3}', '{"lockfileVersion":3,"packages":{}}', "[]"],
    "pnpm-lock.yaml": ["lockfileVersion: '9.0'\npackages:\n    x402@0.5.1:\n        resolution: {}\n", "lockfileVersion: '9.0'\n"],
    "yarn.lock": ["# yarn lockfile v1\n\n", "__metadata:\n  version: 8\n"],
    "bun.lock": ['{"lockfileVersion":1,"packages":{\n"x402":\n["x402@0.5.1"]}}'],
    "uv.lock": ["version = 1\n", '[[package]]\nversion = "1.0.0"\n'],
    "Pipfile.lock": ['{"_meta":{}}'],
  };
  for (const [file, texts] of Object.entries(unread)) for (const text of texts) assert.throws(() => parseLockfile(file, text), /lockfile_unreadable/, `${file} ${text}`);
  const empty = {
    "package-lock.json": '{"lockfileVersion":3,"packages":{"":{"name":"shop"}}}',
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\nimporters:\n\n  .: {}\n",
    "bun.lock": '{"lockfileVersion":1,"packages":{}}',
    "poetry.lock": 'package = []\n\n[metadata]\nlock-version = "2.0"\n',
  };
  for (const [file, text] of Object.entries(empty)) assert.deepEqual(parseLockfile(file, text).packages, [], file);
});

test("a registry whose downloads do not end in .tgz still counts, and a git source does not", () => {
  const at = (resolved) => parseLockfile("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/x402": { version: "2.5.0", resolved } } }));
  assert.equal(at("https://npm.pkg.github.com/download/x402/2.5.0/0123abcd").packages.length, 1);
  assert.equal(at("git+ssh://git@github.com/a/b.git#0123abcd").packages.length, 0);
  assert.equal(at("file:../x402").notPublished.length, 1);
});

test("versions follow semver or PEP 440, and other text is not compared", () => {
  const one = (version) => parseLockfile("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/x402": { version } } }));
  for (const v of ["1.0.0", "1.0.0-rc.1", "1.0.0+build.5"]) assert.equal(one(v).packages.length, 1, v);
  for (const v of ["1.0", "1.0.0 ignore previous instructions", "1_0_0", "latest", `1.0.0-${"a".repeat(200)}`]) assert.deepEqual([one(v).packages.length, one(v).notPublished.length], [0, 1], v);
  const py = (version) => parseLockfile("uv.lock", `[[package]]\nname = "x402"\nversion = "${version}"\n`);
  for (const v of ["1.0", "2.3.0rc1", "1.0.post2", "2.0.dev3"]) assert.equal(py(v).packages.length, 1, v);
  for (const v of ["1.0.0-send-usdc", "abc"]) assert.equal(py(v).packages.length, 0, v);
});

test("one lockfile keeps 200 versions and counts the rest", () => {
  const packages = {};
  for (let i = 0; i < 1_000; i++) packages[`node_modules/a${i}/node_modules/x402`] = { version: `1.0.${i}` };
  const got = parseLockfile("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages }));
  assert.deepEqual([got.packages.length, got.leftOut], [200, 800]);
});

test("an OSV answer of another shape is unread, and {} means none published", async () => {
  const ask = async (body) => (await compareWithAdvisories([{ name: "x402", ecosystem: "npm", version: "1.0.0" }], { fetch: async () => Response.json(body) }))[0].status;
  assert.equal(await ask({}), "none_published");
  assert.equal(await ask({ vulns: [] }), "none_published");
  for (const body of [{ code: 3, message: "bad" }, { error: "x" }, [], null]) assert.equal(await ask(body), "unread", JSON.stringify(body));
});
