// Of the calls that start the same unnamed request at the same time, one asks the wallet. The journal writes a record only
// where there is none (`create`), changes only the record of the call that wrote it (`swap`), and a call that was already
// running sees a delivery by its mark. No network, no key, no money.
import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { hostname } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { acknowledgePayment, createFilePaymentJournal, createMemoryPaymentJournal, paymentRequestKey, payOrRefuse, recordAnswerSavedPath, safePay } from "../dist/index.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import { BASE, begin, CELO, nextNonce, stores, tempDir } from "./_cross-network.mjs";
import { basicSeller } from "./_find-and-buy-harness.mjs";
import { explore } from "./_interleavings.mjs";
import { payToOf, world } from "./_safe-pay-harness.mjs";

const CHILD = fileURLToPath(new URL("./_journal-once-child.mjs", import.meta.url));
const otherProcess = () => resetPaymentGuardForTests();
const pathOf = (dir, key) => join(dir, `${createHash("sha256").update(key).digest("hex")}.json`);

// ---------- every order ----------

const b = { chain: "base" };
const n = { chain: "base", row: false };
const c = { chain: "celo" };
for (const [title, calls, once] of [
  ["Base with and without a ledger", [n, b], "steps"],
  ["Base twice without a ledger", [n, n], "steps"],
  ["Base twice", [b, b], "steps"],
  ["Base and Celo", [b, c], "steps"],
  ["Base with and without a ledger, and Celo", [n, b, c], true],
  ["Base twice without a ledger, and Celo", [n, n, c], true],
  ["Base three times without a ledger", [n, n, n], "steps"],
  ["Base with a ledger, and twice without", [n, n, b], "steps"],
  ["Base twice, and Celo", [b, b, c], true],
  ["Base without a ledger, and Celo twice", [n, c, c], true],
]) {
  test(`journal once: every interleaving signs at most once (${title})`, async () => {
    const seen = await explore(calls, { once, failures: calls.length === 2 });
    assert.deepEqual(seen.double.slice(0, 1), [], `${seen.double.length} of ${seen.states} states: two signatures for one request`);
    assert.deepEqual(seen.lost.slice(0, 1), [], `${seen.lost.length} of ${seen.states} states: a signature in no record`);
    assert.ok(seen.twiceBought > 0, "buying again after an answer stays possible");
    // A Base call and a Celo call can each see the other's record and both stop. On one chain the first one goes on.
    if (!calls.includes(c)) assert.equal(seen.nobody, 0, "one of the calls buys");
    else assert.ok(seen.nobody * 100 < seen.finished, `${seen.nobody} of ${seen.finished} ends without a purchase`);
  });
}

// ---------- two calls, step by step ----------

/** Two processes that both looked before either wrote. */
async function bothLooked(first, second) {
  const a = await begin(BASE, first);
  otherProcess();
  const z = await begin(BASE, second);
  assert.equal(a.earlier.ok && z.earlier.ok, true);
  return [a, z];
}

for (const [name, make] of [["file", () => stores().journal], ["memory", createMemoryPaymentJournal]]) {
  test(`journal once: the second of two calls stops, and leaves the record of the first (${name})`, async () => {
    const journal = make();
    const [a, z] = await bothLooked({ journal }, { journal });
    assert.equal(await a.sign(), true);
    assert.equal(await z.sign(), false);
    assert.equal(z.asked, false);
    assert.equal(z.refusal.code, "previous_payment_pending");
    assert.equal(z.refusal.record.nonce, a.nonce);
    assert.equal((await journal.get(a.key)).nonce, a.nonce);
    await a.claim.hold({ settled: false, txHash: null });
    assert.equal((await journal.get(a.key)).state, "failed");
  });

  test(`journal once: create and swap write only over the record they name (${name})`, async () => {
    const journal = make();
    const a = await begin(BASE, { journal });
    assert.equal(await a.sign(), true);
    const mine = await journal.get(a.key);
    const other = { ...mine, nonce: nextNonce() };
    for (const after of [null, other.nonce]) {
      assert.equal(await journal.create(a.key, other, after), false, String(after));
      assert.deepEqual(await journal.get(a.key), mine, String(after));
    }
    assert.equal(await journal.swap(a.key, other, other.nonce), false);
    assert.deepEqual(await journal.get(a.key), mine);
    assert.equal(await journal.create(a.key, other, mine.nonce), true);
    assert.deepEqual(await journal.get(a.key), other);
  });

  test(`journal once: a late write of one call leaves the record of the next (${name})`, async () => {
    for (const end of [(x) => x.claim.release(), (x) => x.claim.hold({ settled: false, txHash: null }), (x) => x.claim.complete(null), (x) => x.claim.dead(), (x) => x.claim.releaseUnsent()]) {
      otherProcess();
      const journal = make();
      const a = await begin(BASE, { journal });
      assert.equal(await a.sign(), true);
      const next = { ...(await journal.get(a.key)), nonce: nextNonce() };
      await journal.put(a.key, next);
      await end(a);
      assert.deepEqual(await journal.get(a.key), next, String(end));
    }
  });
}

test("journal once: a call that was running at a delivery stops, with and without a ledger row", async () => {
  for (const withRow of [false, true]) for (const looksAgain of [false, true]) {
    otherProcess();
    const { journal, ledger } = stores();
    const early = Date.now() - 1_000;
    const slow = looksAgain ? null : await begin(BASE, { journal, callStart: { atMs: early, finishedIds: [] } });
    otherProcess();
    const a = await begin(BASE, withRow ? { journal, ledger } : { journal });
    assert.equal(await a.sign(), true);
    await a.claim.complete(null);
    otherProcess();
    // The mark is there when the call first looks, or it comes between the two looks.
    const z = slow ?? await begin(BASE, { journal, callStart: { atMs: early, finishedIds: [] } });
    const why = `row ${withRow}, looks again ${looksAgain}`;
    if (looksAgain) assert.equal(z.earlier.reason, "previous_payment_settled", why);
    else {
      assert.equal(await z.sign(), false, why);
      assert.equal(z.refusal.code, "previous_payment_settled", why);
    }
    otherProcess();
    const later = await begin(BASE, { journal, callStart: { atMs: Date.now() + 1, finishedIds: [] } });
    assert.equal(await later.sign(), true, `${why}: a new purchase goes on`);
  }
});

test("journal once: a purchase in the millisecond of the last delivery goes on", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { journal } = stores();
  for (let i = 0; i < 3; i += 1) {
    const call = await begin(BASE, { journal });
    assert.equal(await call.sign(), true, `purchase ${i + 1}`);
    await call.claim.complete(null);
  }
});

test("journal once: allowRepeatPayment does not pass a payment that is open", async () => {
  const { journal } = stores();
  const [a, z] = await bothLooked({ journal, allowRepeatPayment: true }, { journal, allowRepeatPayment: true });
  assert.equal(await a.sign(), true);
  assert.equal(await z.sign(), false);
});

test("journal once: a journal with only one of the two writes is used as one with neither", async () => {
  for (const left of ["create", "swap"]) {
    otherProcess();
    const { journal: files } = stores();
    const puts = [];
    const journal = { ...files, put: async (key, record) => { puts.push(record.state); await files.put(key, record); }, [left]: undefined };
    const other = left === "create" ? "swap" : "create";
    journal[other] = () => assert.fail(`${other} without ${left}`);
    const a = await begin(BASE, { journal });
    assert.equal(await a.sign(), true);
    await a.claim.complete(null);
    assert.deepEqual(puts, ["signing", "paid", "paid"]);
  }
});

test("journal once: payOrRefuse names the payment that was there first", async () => {
  const { journal: files } = stores();
  const url = "https://seller-a.test/api/data";
  const w = world({ [url]: basicSeller() });
  let first = null;
  // Another process writes its record after this call has looked and before it writes.
  const journal = { ...files, create: async (key, record, after) => {
    first = { ...record, nonce: nextNonce() };
    assert.equal(await files.create(key, first, after), true);
    return files.create(key, record, after);
  } };
  const result = await payOrRefuse({
    payee: payToOf(0), resource: url, amountUsd: 0.01, account: w.signer, fetch: w.fetchImpl, rpcUrl: null, chainCheckMs: 0, policy: { maxPerTxUsd: 1 }, paymentJournal: journal,
  });
  assert.equal(w.seen.eip3009.length, 0);
  assert.equal(result.paymentState, "may_have_paid");
  assert.equal(result.previousPayment.nonce, first.nonce);
  assert.equal((await files.list()).length, 1);
});

test("journal once: safePay retries rollback when swap throws", async () => {
  otherProcess();
  const { journal: files } = stores();
  const [first, second] = ["https://seller-a.test/api/data", "https://seller-b.test/api/data"];
  const w = world({
    [first]: { verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: "9".repeat(64), alternatives: [{ url: second, hash: "9".repeat(64) }] },
    [second]: { verdict: "ALLOW", amount: "10000", payTo: payToOf(1), hash: "9".repeat(64) },
  });
  const keys = {};
  for (const url of [first, second]) keys[url] = await paymentRequestKey({ network: BASE.network, payer: w.signer.address, resource: url, request: { method: "GET" } });
  let swapThrowsLeft = 2;
  const swap = files.swap.bind(files);
  files.swap = async (key, record, nonce) => {
    if (key === keys[first] && record.state === "unsigned" && swapThrowsLeft > 0) {
      swapThrowsLeft -= 1;
      throw new Error("simulated_disk");
    }
    return swap(key, record, nonce);
  };
  const create = files.create.bind(files);
  files.create = async (key, record, after) => {
    if (key === keys[second]) throw new Error("stop_after_second_key");
    return create(key, record, after);
  };
  await assert.rejects(
    safePay(first, undefined, { account: w.signer, fetch: w.fetchImpl, rpcUrl: null, chainCheckMs: 0, maxUsd: 1, paymentJournal: files }),
    /stop_after_second_key/,
  );
  assert.equal(swapThrowsLeft, 0);
  assert.equal(await files.get(keys[first]), null);
  assert.equal(await files.get(keys[second]), null);
});

test("journal once: safePay takes both records back when a write says no", async () => {
  // The first try to put the first key back is refused, or the second key is written and then reported as not written.
  for (const fault of ["swap says no once", "second written, then no"]) {
    otherProcess();
    const { journal: files } = stores();
    const [first, second] = ["https://seller-a.test/api/data", "https://seller-b.test/api/data"];
    const w = world({
      [first]: { verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: "9".repeat(64), alternatives: [{ url: second, hash: "9".repeat(64) }] },
      [second]: { verdict: "ALLOW", amount: "10000", payTo: payToOf(1), hash: "9".repeat(64) },
    });
    const keys = {};
    for (const url of [first, second]) keys[url] = await paymentRequestKey({ network: BASE.network, payer: w.signer.address, resource: url, request: { method: "GET" } });
    let refusals = 0;
    const journal = {
      ...files,
      create: async (key, record, after) => {
        if (key !== keys[second]) return files.create(key, record, after);
        if (fault === "second written, then no") assert.equal(await files.create(key, record, after), true);
        return false;
      },
      swap: async (key, record, nonce) => {
        if (fault === "swap says no once" && key === keys[first] && refusals === 0) {
          refusals += 1;
          return false;
        }
        return files.swap(key, record, nonce);
      },
    };
    const result = await safePay(first, undefined, { account: w.signer, fetch: w.fetchImpl, rpcUrl: null, chainCheckMs: 0, maxUsd: 1, paymentJournal: journal });
    assert.equal(w.seen.eip3009.length, 0, fault);
    assert.notEqual(result.status, "paid", fault);
    assert.deepEqual(await files.list(), [], fault);
  }
});

test("file journal: a damaged record stops its request for a day, and not longer", async () => {
  const { root, journal } = stores();
  const dir = join(root, "payments");
  const call = await begin(BASE, { journal });
  const path = pathOf(dir, call.key);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, "{");
  await assert.rejects(journal.create(call.key, { nonce: nextNonce() }, null));
  const old = new Date(Date.now() - 25 * 3600_000);
  utimesSync(path, old, old);
  assert.equal(await call.sign(), true);
  const stored = await journal.get(call.key);
  assert.equal(stored.nonce, call.nonce);
  assert.equal(await journal.create(call.key, { ...stored, nonce: nextNonce() }, null), false);
  assert.equal((await journal.get(call.key)).nonce, call.nonce);
});

test("journal once: safePay that pays another seller holds both requests, or neither", async () => {
  const [first, second] = ["https://seller-a.test/api/data", "https://seller-b.test/api/data"];
  for (const taken of [null, first, second]) {
    otherProcess();
    const { journal: files } = stores();
    const w = world({
      [first]: { verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: "9".repeat(64), alternatives: [{ url: second, hash: "9".repeat(64) }] },
      [second]: { verdict: "ALLOW", amount: "10000", payTo: payToOf(1), hash: "9".repeat(64) },
    });
    const keys = {};
    for (const url of [first, second]) keys[url] = await paymentRequestKey({ network: BASE.network, payer: w.signer.address, resource: url, request: { method: "GET" } });
    let other = null;
    let atWallet = null;
    // Another process takes one of the two right before this call writes.
    const journal = { ...files, create: async (key, record, after) => {
      if (taken !== null && other === null) {
        other = { ...record, idempotencyKey: keys[taken], nonce: nextNonce() };
        assert.equal(await files.create(keys[taken], other, null), true);
      }
      return files.create(key, record, after);
    } };
    const account = { address: w.signer.address, signTypedData: async (typed) => {
      if (typed.primaryType === "TransferWithAuthorization") atWallet = await Promise.all([first, second].map(async (url) => (await files.get(keys[url]))?.nonce));
      return w.signer.signTypedData(typed);
    } };
    const result = await safePay(first, undefined, { account, fetch: w.fetchImpl, rpcUrl: null, chainCheckMs: 0, maxUsd: 1, paymentJournal: journal });
    if (taken === null) {
      assert.equal(result.status, "paid");
      assert.equal(atWallet[0], atWallet[1]);
      assert.deepEqual(await files.list(), []);
    } else {
      assert.equal(w.seen.eip3009.length, 0, taken);
      assert.deepEqual((await files.list()).map((r) => r.nonce), [other.nonce], taken);
    }
  }
});

test("journal once: an acknowledgement does not touch the record of a newer payment", async () => {
  const { journal: files } = stores();
  const a = await begin(BASE, { journal: files, holdUntilAcknowledged: true });
  assert.equal(await a.sign(), true);
  await a.claim.complete(null);
  otherProcess();
  const stored = await files.get(a.key);
  assert.equal(stored.answerPending, true);
  const newer = { ...stored, nonce: nextNonce(), state: "signing", delivered: false };
  // The newer record is written right after the old one was read.
  const journal = { ...files, get: async (key) => {
    const record = await files.get(key);
    await files.put(key, newer);
    return record;
  } };
  for (const act of [() => acknowledgePayment({ nonce: a.nonce, paymentJournal: journal }), () => recordAnswerSavedPath({ nonce: a.nonce, path: "/tmp/x", paymentJournal: journal })]) {
    await files.put(a.key, stored);
    assert.equal(await act(), false);
    assert.equal((await files.get(a.key)).nonce, newer.nonce);
  }
  await files.put(a.key, stored);
  assert.equal(await acknowledgePayment({ nonce: a.nonce, paymentJournal: files }), true);
  assert.equal(await files.get(a.key), null);
});

// ---------- the file journal, with real processes ----------

/** Delivers one purchase and returns its mark. */
async function markOf(journal) {
  const call = await begin(BASE, { journal });
  assert.equal(await call.sign(), true);
  await call.claim.complete(null);
  otherProcess();
  return journal.get(call.crossChain.ownMarks[0]);
}

async function processes(count, args) {
  const root = tempDir();
  const go = join(root, "go");
  const running = Array.from({ length: count }, (_, i) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CHILD, JSON.stringify({ ...args, count, dir: join(root, "payments"), go, me: `${i + 1}` })], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`exit ${code}`))));
  }));
  const ready = () => readdirSync(root).filter((f) => f.startsWith("go.ready-")).length;
  const until = Date.now() + 20_000;
  while (ready() < count && Date.now() < until) await new Promise((resolve) => { setTimeout(resolve, 5); });
  writeFileSync(go, String(Date.now() + 50));
  return { root, results: await Promise.all(running) };
}

test("file journal: of several processes that create one record, one does", async () => {
  const { root, results } = await processes(4, { mode: "create", rounds: 15 });
  for (let i = 0; i < 15; i += 1) assert.equal(results.filter((r) => r[i]).length, 1, `key ${i}`);
  assert.equal(results.filter((r) => r.includes(true)).length > 1, true, "the processes ran at the same time");
  assert.equal(readdirSync(join(root, "payments")).length, 15, "no lock and no part of a file is left");
});

test("file journal: processes that replace one record do it one after the other", async () => {
  const { root, results } = await processes(4, { mode: "replace", rounds: 40 });
  const links = new Map();
  for (const { after, nonce } of results.flat()) {
    assert.equal(links.has(after), false, "two calls replaced the same record");
    links.set(after, nonce);
  }
  // From no record, each write follows the one before it, and none is missing.
  let last = null;
  let length = 0;
  while (links.has(last)) {
    last = links.get(last);
    length += 1;
  }
  assert.equal(length, results.flat().length);
  assert.ok(results.filter((r) => r.length > 0).length > 1, "the processes ran at the same time");
  const [record] = await createFilePaymentJournal(join(root, "payments")).list();
  assert.equal(record.nonce, last);
});

test("file journal: a mark that is written during the clean-up is there from then on", async () => {
  const { journal, root } = stores();
  const dir = join(root, "payments");
  const mark = { ...(await markOf(journal)), nonce: nextNonce() };
  const [name] = readdirSync(dir);
  const path = join(dir, name);
  for (const moment of ["stat", "rename"]) {
    mark.nonce = nextNonce();
    const old = new Date(Date.now() - 25 * 3_600_000);
    utimesSync(path, old, old);
    const real = fsPromises[moment];
    let written = null;
    let early = null;
    let calls = 0;
    fsPromises[moment] = async (target, ...rest) => {
      const result = await real(target, ...rest);
      // The second look at the age is the one under the lock.
      if (target === path && (calls += 1) === (moment === "stat" ? 2 : 1)) {
        written = journal.put(mark.idempotencyKey, mark);
        await new Promise((resolve) => { setTimeout(resolve, 150); });
        early = existsSync(path) && readFileSync(path, "utf8").includes(mark.nonce);
      }
      return result;
    };
    syncBuiltinESMExports();
    try {
      otherProcess();
      const other = await begin(BASE, { journal, resource: "https://seller-d.test/a" });
      assert.equal(await other.sign(), true);
      await other.claim.complete(null);
      assert.notEqual(written, null, moment);
      await written;
    } finally {
      fsPromises[moment] = real;
      syncBuiltinESMExports();
    }
    assert.equal(early, false, `${moment}: the new mark waits for the clean-up`);
    assert.equal((await journal.get(mark.idempotencyKey)).nonce, mark.nonce, moment);
  }
});

test("file journal: a new file goes back to its place where links do not work", async () => {
  const { journal, root } = stores();
  const dir = join(root, "payments");
  const mark = await markOf(journal);
  const [name] = readdirSync(dir);
  const path = join(dir, name);
  const text = readFileSync(path, "utf8");
  const old = new Date(Date.now() - 25 * 3_600_000);
  utimesSync(path, old, old);
  const nonce = nextNonce();
  const real = { link: fsPromises.link, rename: fsPromises.rename };
  fsPromises.link = async () => { throw Object.assign(new Error("not supported"), { code: "ENOTSUP" }); };
  let wrote = false;
  fsPromises.rename = async (from, to) => {
    // A writer that takes no lock.
    if (from === path && !wrote) {
      wrote = true;
      writeFileSync(path, text.replace(mark.nonce, nonce), { mode: 0o600 });
    }
    return real.rename(from, to);
  };
  syncBuiltinESMExports();
  try {
    otherProcess();
    const other = await begin(BASE, { journal, resource: "https://seller-d.test/a" });
    assert.equal(await other.sign(), true);
    await other.claim.complete(null);
  } finally {
    Object.assign(fsPromises, real);
    syncBuiltinESMExports();
  }
  assert.equal(wrote, true);
  assert.equal((await journal.get(mark.idempotencyKey)).nonce, nonce);
  assert.equal(readdirSync(dir).length, 2);
});

// The child writes "paused" and stops right after it. Wait for the stop: a SIGCONT that comes before it is lost, and the child then stays stopped for good.
async function stopped(child) {
  const until = Date.now() + 20_000;
  while (!/^T/.test(spawnSync("ps", ["-o", "state=", "-p", String(child.pid)], { encoding: "utf8" }).stdout.trim())) {
    if (Date.now() > until) throw new Error("the child did not stop");
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}
// A child that is still stopped when its test fails keeps the pipe open, and the run then never ends.
const pausing = new Set();
test.after(() => { for (const child of pausing) child.kill("SIGKILL"); });

test("file journal: the lock of a process that was killed is taken over, the one of a running process is not", async (t) => {
  const dir = join(tempDir(), "payments");
  mkdirSync(dir, { mode: 0o700 });
  const journal = createFilePaymentJournal(dir);
  const call = await begin(BASE, { journal });
  const lock = `${pathOf(dir, call.key)}.lock`;
  const child = spawn(process.execPath, [CHILD, JSON.stringify({ dir, mode: "hold", me: "1", lock })], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  for await (const line of createInterface({ input: child.stdout })) if (line === "held") break;
  let ended = false;
  const signing = call.sign().then((asked) => { ended = true; return asked; });
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.equal(ended, false, "it waits for the running process");
  assert.equal(existsSync(lock), true);
  child.kill("SIGKILL");
  assert.equal(await signing, true);
  assert.equal(existsSync(lock), false);
  assert.equal((await journal.get(call.key)).nonce, call.nonce);
});

test("file journal: an old mtime does not drop a lock that a live process on this computer holds", async () => {
  const dir = join(tempDir(), "payments");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = `vet402:request:${"0".repeat(64)}`;
  const nonceA = `0x${"11".repeat(32)}`;
  const nonceB = `0x${"22".repeat(32)}`;
  const lock = `${pathOf(dir, key)}.lock`;
  const child1 = spawn(process.execPath, [CHILD, JSON.stringify({ dir, mode: "create_pause", key, nonce: nonceA, pause: "after_get", me: "1" })], { stdio: ["ignore", "pipe", "inherit"] });
  pausing.add(child1);
  let line = "";
  const paused = new Promise((resolve, reject) => {
    child1.stdout.on("data", (chunk) => {
      line += chunk;
      if (line.includes("paused\n")) resolve();
    });
    child1.on("error", reject);
    child1.on("close", (code) => { if (!line.includes("paused\n")) reject(new Error(`child1 exit ${code}`)); });
  });
  await paused;
  await stopped(child1);
  const old = new Date(Date.now() - 25 * 3_600_000);
  utimesSync(lock, old, old);
  const child2 = spawn(process.execPath, [CHILD, JSON.stringify({ dir, mode: "create_one", key, nonce: nonceB, me: "2" })], { stdio: ["ignore", "pipe", "inherit"] });
  let child2Done = false;
  const second = new Promise((resolve, reject) => {
    let out = "";
    child2.stdout.on("data", (c) => { out += c; });
    child2.on("error", reject);
    child2.on("close", (code) => {
      child2Done = true;
      if (code === 0) resolve(JSON.parse(out.trim()));
      else reject(new Error(`child2 exit ${code}: ${out}`));
    });
  });
  await new Promise((resolve) => { setTimeout(resolve, 400); });
  assert.equal(child2Done, false, "the second create waits while the first still holds the lock");
  process.kill(child1.pid, "SIGCONT");
  let out1 = "";
  child1.stdout.on("data", (c) => { out1 += c; });
  const first = await new Promise((resolve, reject) => {
    child1.on("close", (code) => (code === 0 ? resolve(JSON.parse(out1.trim().split("\n").pop())) : reject(new Error(`child1 end ${code}`))));
  });
  assert.equal(first.result, true);
  assert.equal((await second).result, false);
  assert.equal((await createFilePaymentJournal(dir).get(key)).nonce, nonceA);
});

test("file journal: create stops when the lock is taken before publish", async () => {
  const dir = join(tempDir(), "payments");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = `vet402:request:${"2".repeat(64)}`;
  const nonceA = `0x${"cc".repeat(32)}`;
  const nonceB = `0x${"dd".repeat(32)}`;
  const lock = `${pathOf(dir, key)}.lock`;
  const child1 = spawn(process.execPath, [CHILD, JSON.stringify({ dir, mode: "create_pause", key, nonce: nonceA, pause: "before_publish", me: "1" })], { stdio: ["ignore", "pipe", "inherit"] });
  pausing.add(child1);
  let buf = "";
  await new Promise((resolve, reject) => {
    child1.stdout.on("data", (chunk) => {
      buf += chunk;
      if (buf.includes("paused\n")) resolve();
    });
    child1.on("error", reject);
  });
  await stopped(child1);
  const old = new Date(Date.now() - 25 * 3_600_000);
  writeFileSync(lock, JSON.stringify({ pid: process.pid, hostname: `foreign-${hostname()}`, token: "other" }), { mode: 0o600 });
  utimesSync(lock, old, old);
  const child2 = spawn(process.execPath, [CHILD, JSON.stringify({ dir, mode: "create_one", key, nonce: nonceB, me: "2" })], { stdio: ["ignore", "pipe", "inherit"] });
  const second = await new Promise((resolve, reject) => {
    let out = "";
    child2.stdout.on("data", (c) => { out += c; });
    child2.on("error", reject);
    child2.on("close", (code) => (code === 0 ? resolve(JSON.parse(out.trim())) : reject(new Error(`child2 ${code}`))));
  });
  assert.equal(second.result, true);
  process.kill(child1.pid, "SIGCONT");
  let out1 = "";
  child1.stdout.on("data", (c) => { out1 += c; });
  const first = await new Promise((resolve, reject) => {
    child1.on("close", (code) => (code === 0 ? resolve(JSON.parse(out1.trim().split("\n").pop())) : reject(new Error(`child1 ${code}`))));
  });
  assert.equal(first.result, false);
  assert.equal((await createFilePaymentJournal(dir).get(key)).nonce, nonceB);
});

test("file journal: create does not claim success when the lock is stolen after publish", async () => {
  const dir = join(tempDir(), "payments");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = `vet402:request:${"4".repeat(64)}`;
  const nonceA = `0x${"ab".repeat(32)}`;
  const lock = `${pathOf(dir, key)}.lock`;
  const child1 = spawn(process.execPath, [CHILD, JSON.stringify({ dir, mode: "create_pause", key, nonce: nonceA, pause: "after_publish", me: "1" })], { stdio: ["ignore", "pipe", "inherit"] });
  pausing.add(child1);
  let buf = "";
  await new Promise((resolve, reject) => {
    child1.stdout.on("data", (chunk) => {
      buf += chunk;
      if (buf.includes("paused\n")) resolve();
    });
    child1.on("error", reject);
  });
  await stopped(child1);
  writeFileSync(lock, JSON.stringify({ pid: process.pid, hostname: `foreign-${hostname()}`, token: "other" }), { mode: 0o600 });
  process.kill(child1.pid, "SIGCONT");
  let out1 = "";
  child1.stdout.on("data", (c) => { out1 += c; });
  const first = await new Promise((resolve, reject) => {
    child1.on("close", (code) => (code === 0 ? resolve(JSON.parse(out1.trim().split("\n").pop())) : reject(new Error(`child1 ${code}`))));
  });
  assert.equal(first.result, false);
  assert.equal((await createFilePaymentJournal(dir).get(key)).nonce, nonceA);
});

test("file journal: create does not overwrite a record that appears without the lock", async () => {
  const dir = join(tempDir(), "payments");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const journal = createFilePaymentJournal(dir);
  const key = `vet402:request:${"3".repeat(64)}`;
  const nonceA = `0x${"ee".repeat(32)}`;
  const other = {
    idempotencyKey: key, resource: "https://seller-a.test/api/data", network: "eip155:8453", chainId: 8453, payer: `0x${"a1".repeat(20)}`, payTo: `0x${"b2".repeat(20)}`,
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "10000", nonce: `0x${"ff".repeat(32)}`, validAfter: "0", validBefore: "9999999999", recordedAt: new Date().toISOString(), state: "signing", txHash: null,
  };
  const child1 = spawn(process.execPath, [CHILD, JSON.stringify({ dir, mode: "create_pause", key, nonce: nonceA, pause: "after_get", me: "1" })], { stdio: ["ignore", "pipe", "inherit"] });
  pausing.add(child1);
  let buf = "";
  await new Promise((resolve, reject) => {
    child1.stdout.on("data", (chunk) => {
      buf += chunk;
      if (buf.includes("paused\n")) resolve();
    });
    child1.on("error", reject);
  });
  await stopped(child1);
  await journal.put(key, other);
  process.kill(child1.pid, "SIGCONT");
  let out1 = "";
  child1.stdout.on("data", (c) => { out1 += c; });
  const first = await new Promise((resolve, reject) => {
    child1.on("close", (code) => (code === 0 ? resolve(JSON.parse(out1.trim().split("\n").pop())) : reject(new Error(`child1 ${code}`))));
  });
  assert.equal(first.result, false);
  assert.equal((await journal.get(key)).nonce, other.nonce);
});

test("file journal: after a foreign lock replaces a paused holder, only the second create succeeds", async () => {
  const dir = join(tempDir(), "payments");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = `vet402:request:${"1".repeat(64)}`;
  const nonceA = `0x${"aa".repeat(32)}`;
  const nonceB = `0x${"bb".repeat(32)}`;
  const lock = `${pathOf(dir, key)}.lock`;
  const child1 = spawn(process.execPath, [CHILD, JSON.stringify({ dir, mode: "create_pause", key, nonce: nonceA, pause: "after_get", me: "1" })], { stdio: ["ignore", "pipe", "inherit"] });
  pausing.add(child1);
  let buf = "";
  await new Promise((resolve, reject) => {
    child1.stdout.on("data", (chunk) => {
      buf += chunk;
      if (buf.includes("paused\n")) resolve();
    });
    child1.on("error", reject);
  });
  await stopped(child1);
  const old = new Date(Date.now() - 25 * 3_600_000);
  writeFileSync(lock, JSON.stringify({ pid: process.pid, hostname: `foreign-${hostname()}`, token: "other" }), { mode: 0o600 });
  utimesSync(lock, old, old);
  const child2 = spawn(process.execPath, [CHILD, JSON.stringify({ dir, mode: "create_one", key, nonce: nonceB, me: "2" })], { stdio: ["ignore", "pipe", "inherit"] });
  const second = await new Promise((resolve, reject) => {
    let out = "";
    child2.stdout.on("data", (c) => { out += c; });
    child2.on("error", reject);
    child2.on("close", (code) => (code === 0 ? resolve(JSON.parse(out.trim())) : reject(new Error(`child2 ${code}`))));
  });
  assert.equal(second.result, true);
  process.kill(child1.pid, "SIGCONT");
  let out1 = "";
  child1.stdout.on("data", (c) => { out1 += c; });
  const first = await new Promise((resolve, reject) => {
    child1.on("close", (code) => (code === 0 ? resolve(JSON.parse(out1.trim().split("\n").pop())) : reject(new Error(`child1 ${code}`))));
  });
  assert.equal(first.result, false);
  assert.equal((await createFilePaymentJournal(dir).get(key)).nonce, nonceB);
});

test("file journal: the lock of another computer stops the call, and goes after a day", async () => {
  const dir = join(tempDir(), "payments");
  mkdirSync(dir, { mode: 0o700 });
  const journal = createFilePaymentJournal(dir);
  const call = await begin(BASE, { journal });
  const lock = `${pathOf(dir, call.key)}.lock`;
  writeFileSync(lock, JSON.stringify({ pid: process.pid, hostname: `not-${hostname()}`, token: "t" }), { mode: 0o600 });
  assert.equal(await call.sign(), false);
  assert.match(call.refusal.message, /payment_journal_unwritable: file_lock_busy/);
  otherProcess();
  const old = new Date(Date.now() - 25 * 3_600_000);
  utimesSync(lock, old, old);
  assert.equal(await (await begin(BASE, { journal })).sign(), true);
  assert.deepEqual(readdirSync(dir).length, 1);
});

test("file journal: Celo and Base share the records of one request", async () => {
  const { journal, ledger } = stores();
  const celo = await begin(CELO, { journal, ledger });
  otherProcess();
  const base = await begin(BASE, { journal });
  assert.equal(await celo.sign(), true);
  assert.equal(await base.sign(), false);
  assert.equal((await journal.get(base.key)).nonce, celo.nonce, "the copy of the Celo payment stays");
});
