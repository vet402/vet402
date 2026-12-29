// The wallet key file: what is accepted, what is refused, and that no refusal carries the key or the path.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { readWalletKeyFile, readWalletStatus, WalletFileError, walletPaths } from "@vet402/sdk/wallet";

const root = mkdtempSync(join(tmpdir(), "wallet-file-"));
after(() => rmSync(root, { recursive: true, force: true }));
const KEY = generatePrivateKey();
const ADDRESS = privateKeyToAccount(KEY).address;
let n = 0;

function keyFile(content = `${KEY}\n`, mode = 0o600) {
  const dir = join(root, `w${++n}`);
  mkdirSync(dir, { mode: 0o700 });
  const path = join(dir, "base.key");
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
}
async function refused(path, reason, label) {
  const out = await readWalletKeyFile(path);
  assert.deepEqual(out, { ok: false, reason }, label);
}

test("walletPaths names the agreed places", () => {
  assert.deepEqual(walletPaths("/h"), {
    dir: "/h/.vet402/wallet",
    keyFile: "/h/.vet402/wallet/base.key",
    wordsFile: "/h/.vet402/wallet/words",
    infoFile: "/h/.vet402/wallet/wallet.json",
    rulesFile: "/h/.vet402/spend-rules.json",
    spendDir: "/h/.vet402/spend",
  });
});

test("one key line with mode 600 or 400 is read", async () => {
  for (const [content, mode] of [[`${KEY}\n`, 0o600], [KEY, 0o400], [`${KEY}\r\n`, 0o600]]) {
    const out = await readWalletKeyFile(keyFile(content, mode));
    assert.equal(out.ok, true);
    assert.equal(out.address, ADDRESS);
    assert.ok(out.privateKey === KEY);
  }
});

test("a file that others can open, a link, a folder, a pipe and a missing file are refused", async () => {
  for (const mode of [0o644, 0o640, 0o660, 0o604, 0o602, 0o700, 0o000, 0o200]) await refused(keyFile(undefined, mode), "wallet_file_unsafe", mode.toString(8));
  const target = keyFile();
  const link = join(root, "link.key");
  symlinkSync(target, link);
  await refused(link, "wallet_file_unsafe", "link");
  const folder = join(root, "folder.key");
  mkdirSync(folder, { mode: 0o600 });
  await refused(folder, "wallet_file_unsafe", "folder");
  const pipe = join(root, "pipe.key");
  execFileSync("mkfifo", ["-m", "600", pipe]);
  await refused(pipe, "wallet_file_unsafe", "pipe");
  await refused(join(root, "none.key"), "wallet_file_missing", "missing");
  await refused(join(target, "below.key"), "wallet_file_missing", "below a file");
});

test("a file of another user is refused", async (t) => {
  const path = keyFile();
  const real = process.getuid();
  t.mock.method(process, "getuid", () => real + 1);
  await refused(path, "wallet_file_unsafe");
});

test("content that is not exactly one key is refused", async () => {
  const cases = {
    empty: "", newline: "\n", short: KEY.slice(0, -1), long: `${KEY}0`, "no 0x": KEY.slice(2), "two lines": `${KEY}\n${KEY}\n`,
    "extra blank line": `${KEY}\n\n`, "leading space": ` ${KEY}`, "not hex": `0x${"zz".repeat(32)}`, zero: `0x${"00".repeat(32)}`,
    "above the curve order": `0x${"ff".repeat(32)}`, json: "{}", huge: "a".repeat(5000),
  };
  for (const [label, content] of Object.entries(cases)) await refused(keyFile(content), "wallet_file_invalid", label);
});

test("wallet.json next to the key must not name another address", async () => {
  const path = keyFile();
  const info = (body) => writeFileSync(join(path, "..", "wallet.json"), body, { mode: 0o600 });
  const other = privateKeyToAccount(generatePrivateKey()).address;
  info(JSON.stringify({ version: 1, address: other, createdAt: "2026-12-29T00:00:00Z", origin: "generated" }));
  await refused(path, "wallet_address_mismatch");
  for (const ok of [JSON.stringify({ version: 1, address: ADDRESS.toLowerCase() }), "{ broken", JSON.stringify({ address: other, version: 9 })]) {
    info(ok);
    assert.equal((await readWalletKeyFile(path)).ok, true, ok.slice(0, 12));
  }
});

test("readWalletStatus throws the refusal code, without the path or the content", async () => {
  const path = keyFile(undefined, 0o644);
  await assert.rejects(readWalletStatus({ keyFile: path, rulesPath: "/none", spendDir: "/none", fetch: () => assert.fail("no request") }), (e) => {
    assert.ok(e instanceof WalletFileError);
    assert.equal(e.reason, "wallet_file_unsafe");
    assert.equal(e.message, "wallet_file_unsafe");
    assert.ok(!String(e.stack).includes(KEY.slice(2)) && !e.message.includes(path));
    return true;
  });
});
