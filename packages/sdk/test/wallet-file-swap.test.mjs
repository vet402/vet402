// The file changes between the first look and the open. The first look is made to see a good file.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey } from "viem/accounts";
import { readWalletKeyFile } from "../dist/wallet-file.js";

const dir = fs.mkdtempSync(join(tmpdir(), "wallet-swap-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (name, mode) => {
  fs.writeFileSync(join(dir, name), `${generatePrivateKey()}\n`, { mode });
  fs.chmodSync(join(dir, name), mode);
  return join(dir, name);
};
const good = put("good", 0o600);

async function readAfterGoodLook(path) {
  const real = fs.promises.lstat;
  fs.promises.lstat = () => real(good);
  syncBuiltinESMExports();
  try {
    return await readWalletKeyFile(path);
  } finally {
    fs.promises.lstat = real;
    syncBuiltinESMExports();
  }
}

test("the stand-in for the first look works: a good file is read", async () => {
  assert.equal((await readAfterGoodLook(good)).ok, true);
});

test("a file that others can open and that was put there after the first look is refused", async () => {
  assert.deepEqual(await readAfterGoodLook(put("open", 0o644)), { ok: false, reason: "wallet_file_unsafe" });
});

test("a link that was put there after the first look is refused", async () => {
  fs.symlinkSync(good, join(dir, "link"));
  assert.deepEqual(await readAfterGoodLook(join(dir, "link")), { ok: false, reason: "wallet_file_unsafe" });
});

test("a file of another user is refused, without the need for a second user", async () => {
  const real = process.getuid;
  process.getuid = () => real() + 1;
  try {
    assert.deepEqual(await readWalletKeyFile(good), { ok: false, reason: "wallet_file_unsafe" });
  } finally {
    process.getuid = real;
  }
});
