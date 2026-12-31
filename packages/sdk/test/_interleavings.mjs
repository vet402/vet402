// Runs several paying calls of the real guard side by side, one read or write at a time, and visits every state they can
// reach. Each call has its own copy of the guard module, so it stands for its own process. The journal keeps what the
// file journal keeps, and the ledger uses the package's own rules. No network, no key, no money.
//
// A call that is never moved again is a process that died there, so every state also covers a crash at that point.
import { mock } from "node:test";
import { finishedPaymentsOnLedger, finishPaymentOnLedger, reservePaymentOnLedger, SpendLedgerRefusal } from "../dist/spend-ledger.js";
import { CHAIN_PROFILES } from "../dist/chain-profile.js";

export const PAYER = `0x${"a1".repeat(20)}`;
export const PAY_TO = `0x${"b2".repeat(20)}`;
const URL_ = "https://seller.test/data";
const T0 = 1_800_000_000_000;

const digest = crypto.subtle.digest.bind(crypto.subtle);
const digests = new Map();
/** The same few texts are hashed in every run. */
function memoizeDigest() {
  Object.defineProperty(crypto.subtle, "digest", {
    configurable: true,
    value: async (algorithm, bytes) => {
      const text = Buffer.from(bytes).toString("latin1");
      if (!digests.has(text)) digests.set(text, await digest(algorithm, bytes));
      return digests.get(text);
    },
  });
}

/**
 * calls: [{ chain: "base" | "celo", row }]. `row: false` is a call without a spend ledger.
 * failures: the copy and the delivery mark may also fail to be written.
 * once: the journal has `create` and `swap`. `"steps"` runs them the way the file journal does: lock, read, write, unlock.
 * Returns what was seen: `states`, `double` (two signatures of which neither call started after the other was answered),
 * `lost` (a signature that can still settle and is in no record), `twiceBought` (ends with two signatures or more),
 * `nobody` (ends without a signature although no wallet refused: every call was stopped).
 */
export async function explore(calls, { failures = false, named = false, once = true, maxStates = 400_000 } = {}) {
  memoizeDigest();
  mock.timers.enable({ apis: ["Date"], now: T0 });
  const guards = await Promise.all(calls.map((_, i) => import(`../dist/payment-guard.js?process=${i}`)));
  const seen = new Set();
  const found = { states: 0, double: [], lost: [], twiceBought: 0, nobody: 0, finished: 0 };
  try {
    const todo = [[]];
    while (todo.length > 0) {
      const prefix = todo.pop();
      const w = start(calls, guards, { failures, named, once });
      await w.settled();
      for (const step of prefix) await w.take(step);
      for (;;) {
        const key = w.key();
        if (seen.has(key)) break;
        seen.add(key);
        if (seen.size > maxStates) throw new Error(`more than ${maxStates} states`);
        w.judge(found);
        const next = w.choices();
        if (next.length === 0) {
          found.finished += 1;
          if (w.signedCount() > 1) found.twiceBought += 1;
          if (w.signedCount() === 0 && !w.refusedByWallet()) found.nobody += 1;
          break;
        }
        for (const other of next.slice(1)) todo.push([...w.path, other]);
        await w.take(next[0]);
      }
    }
  } finally {
    mock.timers.reset();
  }
  found.states = seen.size;
  return found;
}

function start(calls, guards, { failures, named, once }) {
  const store = new Map();
  let ledger = { version: 1, rows: [], rulesSeen: false };
  const path = [];
  const signed = new Set();
  const open = new Set();
  const answered = new Set();
  let clock = T0;

  const players = calls.map((call, i) => {
    const p = { i, call, nonce: `0x${String(i + 1).repeat(64)}`, waiting: null, done: false, history: [], knew: new Set(), startedAt: null, wake: null };
    guards[i].resetPaymentGuardForTests();
    return p;
  });

  const locks = new Map();
  const always = () => true;
  const gate = (p, label, options, act, ready = always) => new Promise((resolve, reject) => {
    p.waiting = { label, options, act, ready, resolve, reject };
    p.wake?.();
  });
  const settled = async () => {
    for (const p of players) {
      while (!p.done && p.waiting === null) await new Promise((r) => { p.wake = r; });
    }
  };

  const run = async (p) => {
    const guard = guards[p.i];
    const profile = CHAIN_PROFILES[p.call.chain];
    const journal = {
      durable: () => true,
      get: (key) => gate(p, `get ${key}`, ["ok"], () => store.get(key) ?? null),
      put: (key, record) => {
        const mayFail = failures && (key.startsWith("done:") || (record.network !== CHAIN_PROFILES.base.network && record.idempotencyKey !== p.key));
        return gate(p, `put ${key}`, mayFail ? ["ok", "fail"] : ["ok"], (option) => {
          if (option === "fail") throw new Error("disk full");
          const gone = record.state === "unsigned" || (record.state === "paid" && record.delivered && !record.answerPending && key.startsWith("vet402:request:"));
          if (gone) store.delete(key);
          else store.set(key, { ...record });
          return undefined;
        });
      },
    };
    const over = (key, record) =>
      record.state === "unsigned" || (record.state === "paid" && record.delivered && !record.answerPending && key.startsWith("vet402:request:"));
    const write = (key, record) => (over(key, record) ? store.delete(key) : store.set(key, { ...record }));
    const conditional = (name, allowed) => async (key, record, nonce) => {
      if (once !== "steps") {
        return gate(p, `${name} ${key}`, ["ok"], () => {
          if (!allowed(store.get(key), nonce)) return false;
          write(key, record);
          return true;
        });
      }
      await gate(p, `lock ${key}`, ["ok"], () => { locks.set(key, p.i); }, () => !locks.has(key));
      const mine = await gate(p, `read ${key}`, ["ok"], () => allowed(store.get(key), nonce));
      if (mine) await gate(p, `write ${key}`, ["ok"], () => { write(key, record); });
      await gate(p, `unlock ${key}`, ["ok"], () => { locks.delete(key); });
      return mine;
    };
    if (once !== false) {
      journal.create = conditional("create", (stored, after) => stored === undefined || stored.nonce === after);
      journal.swap = conditional("swap", (stored, nonce) => stored?.nonce === nonce);
    }
    const kept = {
      reservePayment: (input) => gate(p, "reserve", ["ok"], () => {
        const got = reservePaymentOnLedger(ledger, { ...input, rules: null, rulesEnforced: false });
        if (!got.ok) return got;
        const rows = got.ledger.rows.map((r) => (r.id === got.row.id ? { ...r, id: `row ${p.i}` } : r));
        ledger = { ...got.ledger, rows };
        return { ok: true, rowId: `row ${p.i}` };
      }),
      finishPayment: (input) => gate(p, "finish", ["ok"], () => {
        const got = finishPaymentOnLedger(ledger, input);
        if (got.ok) ledger = got.ledger;
        return { ok: true };
      }),
      finishPaymentIfUnchanged: async () => ({ ok: false }),
    };
    const callStart = await gate(p, "start", ["ok"], () => {
      p.startedAt = clock;
      p.knew = new Set(answered);
      return { atMs: clock, finishedIds: finishedPaymentsOnLedger(ledger.rows, clock) };
    });
    const request = {
      ...(named ? { idempotencyKey: "order-1" } : {}), network: profile.network, payer: PAYER, resource: URL_, request: { method: "GET" },
    };
    p.key = await guard.paymentRequestKey(request);
    const crossChain = await guard.crossChainOf(request, { journal, startedAtMs: callStart.atMs });
    const { claim } = await guard.claimPayment({
      key: p.key, profile, rpcUrl: null, fetch: async () => { throw new Error("no network"); }, journal, scope: null, named, allowRepeatPayment: false, crossChain,
      spendLedger: p.call.row === false ? null : kept,
      ledgerFacts: p.call.row === false ? null : {
        nowMs: Date.now(), amountMicros: "10000", network: profile.network, testnet: false, payer: PAYER, payTo: PAY_TO, asset: profile.asset,
        host: "seller.test", resourceId: "d".repeat(64), requestKey: await guard.spendLedgerRequestKey(p.key, named, profile.network, PAYER), named,
        jobKeys: crossChain.siblings.map((s) => s.ledgerKey), tool: null,
        intent: { payTo: PAY_TO, host: "seller.test", resourceId: "d".repeat(64), recommendation: "ALLOW", deliveryRate: null },
        callStart,
      },
    });
    if (claim === null) return;
    try {
      await claim.signingEvm({
        resource: URL_, network: profile.network, chainId: profile.chainId, payer: PAYER, payTo: PAY_TO, asset: profile.asset, amount: "10000",
        nonce: p.nonce, validAfter: "0", validBefore: String(T0 / 1000 + 1_000_000),
      });
      await gate(p, "wallet", ["sign", "refuse"], (option) => {
        if (option === "refuse") throw new Error("User rejected the request.");
        signed.add(p.i);
        open.add(p.i);
      });
    } catch (error) {
      if (!(error instanceof SpendLedgerRefusal) && !/User rejected/.test(error.message)) throw error;
      await claim.release();
      return;
    }
    await claim.signedEvm();
    const answer = await gate(p, "seller", ["answers", "is silent"], (option) => {
      if (option === "answers") {
        open.delete(p.i);
        answered.add(p.i);
      }
      return option;
    });
    if (answer === "answers") await claim.complete(null);
    else await claim.hold({ settled: false, txHash: null });
  };
  for (const p of players) {
    run(p).then(() => { p.done = true; p.wake?.(); }, (error) => { p.failed = error; p.done = true; p.wake?.(); });
  }

  return {
    path,
    settled,
    signedCount: () => signed.size,
    refusedByWallet: () => path.some(([, option]) => option === "refuse"),
    choices: () => players.flatMap((p) => (p.waiting === null || !p.waiting.ready() ? [] : p.waiting.options.map((option) => [p.i, option]))),
    take: async ([i, option]) => {
      const p = players[i];
      const { label, act, resolve, reject } = p.waiting;
      clock += 1000;
      mock.timers.setTime(clock);
      p.waiting = null;
      path.push([i, option]);
      let out;
      try {
        out = act(option);
        // Whether a mark is older than the call decides what it means.
        const newer = label.startsWith("get done:") && out !== null && Date.parse(out.recordedAt) >= p.startedAt ? "newer " : "";
        p.history.push(`${label} ${option} ${newer}${JSON.stringify(out ?? null, (k, v) => (k === "recordedAt" || k === "atMs" || k === "updatedAt" || k === "at" ? undefined : v))}`);
        resolve(out);
      } catch (error) {
        p.history.push(`${label} ${option} threw`);
        reject(error);
      }
      while (!p.done && p.waiting === null) await new Promise((r) => { p.wake = r; });
      if (p.failed) throw p.failed;
    },
    key: () => JSON.stringify([
      [...store].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, r]) =>
        [k, r.nonce, r.state, k.startsWith("done:") ? players.map((p) => p.startedAt !== null && Date.parse(r.recordedAt) >= p.startedAt) : 0]),
      ledger.rows.map((r) => [r.id, r.state]),
      players.map((p) => [p.history, [...p.knew]]), [...locks],
      [...open], [...answered],
    ]),
    judge: (found) => {
      const told = () => path.map(([i, option], n) => `${n} ${calls[i].chain}${i} ${option}`).join(", ");
      for (const a of signed) for (const b of signed) {
        if (a < b && !players[a].knew.has(b) && !players[b].knew.has(a)) found.double.push(told());
      }
      for (const i of open) {
        const { nonce } = players[i];
        const inJournal = [...store.values()].some((r) => r.nonce === nonce && r.state !== "paid" && r.state !== "unsigned");
        const inLedger = ledger.rows.some((r) => r.evm.nonce === nonce && (r.state === "reserved" || r.state === "unknown"));
        if (!inJournal && !inLedger) found.lost.push(told());
      }
    },
  };
}
