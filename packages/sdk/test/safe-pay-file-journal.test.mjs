// File payment journal with safePay alternatives (0.13.0). Subprocess SIGKILL where noted.
import "./_fresh-guard.mjs";
import { resetPaymentGuardForTests, paymentRequestKey } from "../dist/payment-guard.js";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createFilePaymentJournal, safePay } from "../dist/index.js";
import { world, payToOf } from "./_safe-pay-harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const CHILD = join(here, "_safe-pay-file-child.mjs");
const A = "https://a.example/v1/q";
const B = "https://b.example/v1/q";
const H = "f".repeat(64);
const RPC = "https://rpc.example/base";
const PAYER = "0xDB62BD202914609830fA656F87996b91be3Aa673";
const allow = (i, over = {}) => ({ verdict: "ALLOW", amount: "10000", payTo: payToOf(i), hash: H, ...over });
const blockWith = (alts) => ({ verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: H, alternatives: alts });

const dirs = [];
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "spfj-"));
  dirs.push(d);
  return d;
};
test.after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

async function requestKey(resource) {
  return paymentRequestKey({ network: "eip155:8453", payer: PAYER, resource, request: { method: "GET", headers: {}, body: null } });
}

test("alt seller: SIGKILL after alias journal A put leaves no B key, and a new process signs 0 for A", async () => {
  const journalDir = dir();
  const r = spawnSync(process.execPath, [CHILD], {
    env: {
      ...process.env,
      JOURNAL_DIR: journalDir,
      URL_A: A,
      URL_B: B,
      HASH: H,
      RPC_URL: RPC,
      KILL_AFTER_FIRST_PUT: "1",
    },
    encoding: "utf8",
  });
  assert.notEqual(r.status, 0);
  const journal = createFilePaymentJournal(journalDir);
  const keyB = await requestKey(B);
  assert.equal(await journal.get(keyB), null);
  resetPaymentGuardForTests();
  const w = world({ [A]: allow(0) });
  const again = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, paymentJournal: journal, rpcUrl: RPC, chainCheckMs: 0 });
  assert.equal(again.status, "authorization_pending");
  assert.equal(w.seen.eip3009.length, 0);
});

test("alt seller: alias journal A put throws so B is not written and nothing is signed", async () => {
  const journalDir = dir();
  const r = spawnSync(process.execPath, [CHILD], {
    env: {
      ...process.env,
      JOURNAL_DIR: journalDir,
      URL_A: A,
      URL_B: B,
      HASH: H,
      RPC_URL: RPC,
      FAIL_FIRST_PUT: "1",
    },
    encoding: "utf8",
  });
  assert.notEqual(r.status, 0);
  const journal = createFilePaymentJournal(journalDir);
  assert.equal(await journal.get(await requestKey(B)), null);
  assert.deepEqual(await journal.list(), []);
  resetPaymentGuardForTests();
  const w = world({ [A]: allow(0) });
  const paid = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, paymentJournal: journal, rpcUrl: RPC, chainCheckMs: 0 });
  assert.equal(paid.status, "paid");
  assert.equal(w.seen.eip3009.length, 1);
});

test("alt seller: SIGKILL after B signs leaves the same nonce on A and B journal keys; restart signs 0", async () => {
  const journalDir = dir();
  const signal = join(journalDir, "signed.signal");
  const r = spawnSync(process.execPath, [CHILD], {
    env: { ...process.env, JOURNAL_DIR: journalDir, SIGNAL_FILE: signal, KILL_AFTER_SIGN: "1", URL_A: A, URL_B: B, HASH: H, RPC_URL: RPC },
    encoding: "utf8",
  });
  assert.notEqual(r.status, 0);
  assert.equal(existsSync(signal), true);
  const journal = createFilePaymentJournal(journalDir);
  const recA = await journal.get(await requestKey(A));
  const recB = await journal.get(await requestKey(B));
  assert.equal(recA?.nonce, recB?.nonce);
  assert.match(String(recA?.nonce), /^0x[0-9a-f]{64}$/);
  resetPaymentGuardForTests();
  const w = world({ [A]: allow(0) });
  const again = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, paymentJournal: journal, rpcUrl: RPC, chainCheckMs: 0 });
  assert.equal(again.status, "authorization_pending");
  assert.equal(w.seen.eip3009.length, 0);
});

test("alt seller: full delivery removes both alias files; the next visit is a new purchase", async () => {
  const journalDir = dir();
  const journal = createFilePaymentJournal(journalDir);
  const w = world({ [A]: blockWith([{ url: B, hash: H }]), [B]: allow(1) });
  const first = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, paymentJournal: journal, rpcUrl: RPC, chainCheckMs: 0 });
  assert.equal(first.status, "paid");
  assert.equal(w.seen.eip3009.length, 1);
  assert.deepEqual(await journal.list(), []);
  resetPaymentGuardForTests();
  const w2 = world({ [A]: allow(0) });
  const second = await safePay(A, undefined, { account: w2.signer, fetch: w2.fetchImpl, paymentJournal: journal, rpcUrl: RPC, chainCheckMs: 0 });
  assert.equal(second.status, "paid");
  assert.equal(w2.seen.eip3009.length, 1);
});

test("alt seller: paying B leaves two journal files so A can be looked up after restart", async () => {
  const journalDir = dir();
  const journal = createFilePaymentJournal(journalDir);
  const w = world({ [A]: blockWith([{ url: B, hash: H }]), [B]: allow(1, { paid: "fail500" }) });
  await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, paymentJournal: journal, rpcUrl: RPC, chainCheckMs: 0 });
  assert.equal(readdirSync(journalDir).filter((n) => n.endsWith(".json")).length, 2);
  assert.notEqual(await journal.get(await requestKey(A)), null);
  resetPaymentGuardForTests();
  const w2 = world({ [A]: allow(0) });
  const again = await safePay(A, undefined, { account: w2.signer, fetch: w2.fetchImpl, paymentJournal: journal, rpcUrl: RPC, chainCheckMs: 0 });
  assert.equal(again.status, "authorization_pending");
  assert.equal(w2.seen.eip3009.length, 0);
});

test("alt seller: B wallet refuses to sign; next A pays and neither key keeps a record", async () => {
  const journalDir = dir();
  const journal = createFilePaymentJournal(journalDir);
  const base = world({ [A]: blockWith([{ url: B, hash: H }]), [B]: allow(1, { paid: "fail500" }) });
  const payToB = payToOf(1);
  const signer = {
    address: base.signer.address,
    signTypedData: async (t) => {
      if (t.message.to.toLowerCase() === payToB.toLowerCase()) throw new Error("user rejected");
      return base.signer.signTypedData(t);
    },
  };
  // The wallet's own error reaches the caller. safePay does not turn a thrown error into "not_paid".
  await assert.rejects(
    safePay(A, undefined, { account: signer, fetch: base.fetchImpl, paymentJournal: journal, rpcUrl: RPC, chainCheckMs: 0 }),
    /user rejected/,
  );
  assert.deepEqual(await journal.list(), []);
  resetPaymentGuardForTests();
  const w = world({ [A]: allow(0) });
  const paid = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, paymentJournal: journal, rpcUrl: RPC, chainCheckMs: 0 });
  assert.equal(paid.status, "paid");
  assert.equal(w.seen.eip3009.length, 1);
});
