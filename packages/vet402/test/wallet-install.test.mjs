// What stands in the way when a wallet is put in place, and a disk that does not keep permissions.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installWallet } from "../dist/wallet-store.js";
import { newSecret } from "../dist/wallet-words.js";

const unix = { skip: process.platform === "win32" };
const home = (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "wallet-install-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("an empty folder in the place of the wallet is not replaced", unix, async (t) => {
  const h = home(t);
  fs.mkdirSync(join(h, ".vet402", "wallet"), { recursive: true, mode: 0o700 });
  assert.equal(await installWallet(h, await newSecret(), "generated"), "exists");
  assert.deepEqual(fs.readdirSync(join(h, ".vet402")), ["wallet"]);
  assert.deepEqual(fs.readdirSync(join(h, ".vet402", "wallet")), []);
});

test("a disk that opens the files to others: no wallet is put in place", unix, async (t) => {
  const h = home(t);
  const real = fs.fchmodSync;
  fs.fchmodSync = (fd, mode) => real(fd, mode === 0o600 ? 0o644 : mode);
  syncBuiltinESMExports();
  try {
    await assert.rejects(installWallet(h, await newSecret(), "generated"), /^Error: read_back_failed$/);
  } finally {
    fs.fchmodSync = real;
    syncBuiltinESMExports();
  }
  assert.deepEqual(fs.readdirSync(join(h, ".vet402")), []);
});

test("the key and the words are on the disk before the wallet is put in place", unix, async (t) => {
  const h = home(t);
  const real = { openSync: fs.openSync, fsyncSync: fs.fsyncSync, renameSync: fs.renameSync, linkSync: fs.linkSync };
  const names = new Map();
  const seen = [];
  fs.openSync = (path, ...rest) => { const fd = real.openSync(path, ...rest); names.set(fd, String(path).split("/").at(-1)); return fd; };
  fs.fsyncSync = (fd) => { seen.push(names.get(fd)); return real.fsyncSync(fd); };
  fs.renameSync = (from, to) => { seen.push(`put ${String(to).split("/").at(-1)}`); return real.renameSync(from, to); };
  syncBuiltinESMExports();
  try {
    assert.equal(await installWallet(h, await newSecret(), "generated"), "installed");
  } finally {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  }
  const put = seen.indexOf("put wallet");
  assert.ok(put > 0, seen.join(", "));
  for (const name of ["base.key", "words", "wallet.json"]) assert.ok(seen.slice(0, put).includes(name), `${name}: ${seen.join(", ")}`);
});
