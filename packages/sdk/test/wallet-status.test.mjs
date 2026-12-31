// readWalletStatus: what counts, what is null, that it writes nothing, and that can_spend is what the ledger really allows.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createFileSpendLedger } from "@vet402/sdk";
import { formatWalletStatus, readWalletStatus, readWalletStatusForAddress, walletPaths } from "@vet402/sdk/wallet";

const root = mkdtempSync(join(tmpdir(), "wallet-status-"));
after(() => rmSync(root, { recursive: true, force: true }));
const KEY = generatePrivateKey();
const ADDRESS = privateKeyToAccount(KEY).address;
const NOW = Date.UTC(2026, 11, 29, 9);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const BASE = "eip155:8453";
const sha = (s) => createHash("sha256").update(s).digest("hex");
const micros = (usd) => BigInt(usd.replace(".", "").padEnd(usd.indexOf(".") + 6, "0"));

function row(over = {}) {
  return {
    id: randomUUID(), state: "settled", kind: "payment", at: NOW - HOUR, updatedAt: NOW - HOUR, amountMicros: "100000", network: BASE,
    testnet: false, payer: ADDRESS, payTo: `0x${"cc".repeat(20)}`, asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", host: "seller.test",
    resourceId: "", requestKey: sha(randomUUID()), named: false, jobKeys: [], evm: { nonce: "0x1", validAfter: "0", validBefore: "1" },
    svm: null, txHash: null, delivered: true, tool: "safe_pay", ...over,
  };
}

/** A home with a wallet, the limits of the setup, and these ledger rows. */
function home({ rows, rules = { maxPerTxUsd: 0.5, maxPerDayUsd: 2 }, rulesSeen = true } = {}) {
  const p = walletPaths(mkdtempSync(join(root, "h-")));
  mkdirSync(p.dir, { recursive: true, mode: 0o700 });
  writeFileSync(p.keyFile, `${KEY}\n`, { mode: 0o600 });
  if (rules !== null) writeFileSync(p.rulesFile, JSON.stringify({ version: 1, rules }), { mode: 0o600 });
  if (rows !== undefined) {
    mkdirSync(p.spendDir, { mode: 0o700 });
    writeFileSync(join(p.spendDir, "ledger-v1.json"), JSON.stringify({ version: 1, rulesSeen, rows }), { mode: 0o600 });
    writeFileSync(join(p.spendDir, "initialized"), "1\n", { mode: 0o600 });
  }
  return p;
}

const word = (v) => `0x${BigInt(v).toString(16).padStart(64, "0")}`;
function rpc({ balance = 3_420_000n, chainId = "0x2105", balanceResult, calls = [] } = {}) {
  return async (url, init) => {
    const { id, method, params } = JSON.parse(init.body);
    calls.push({ url: String(url), method, params });
    return Response.json({ jsonrpc: "2.0", id, result: method === "eth_chainId" ? chainId : (balanceResult ?? word(balance)) });
  };
}
const status = (p, over = {}) =>
  readWalletStatus({ keyFile: p.keyFile, rulesPath: p.rulesFile, spendDir: p.spendDir, fetch: rpc(), nowMs: () => NOW, ...over });

test("the example of the design: figures and text", async () => {
  const p = home({ rows: [row({ amountMicros: "600000" }), row({ amountMicros: "500000", state: "reserved", evm: null, tool: "protect_pay", delivered: null })] });
  const calls = [];
  const s = await status(p, { fetch: rpc({ calls }), rpcUrl: "https://rpc.test/x" });
  assert.deepEqual(s, {
    address: ADDRESS,
    rails: [{ network: BASE, asset: "USDC", address: ADDRESS, balance: "3.42", balance_error: null }],
    limits: { per_payment_usd: "0.50", per_24h_usd: "2.00" },
    used_24h_usd: "1.10",
    can_spend_usd: "0.90",
    unconfirmed: { count: 1, usd: "0.50", protect_count: 1, older_than_24h_usd: "0.00" },
    allowed_sellers: null,
    problems: [],
    notes: [],
  });
  assert.equal(formatWalletStatus(s), [
    `Address     ${ADDRESS}   (Base, USDC)`,
    "Balance     3.42 USDC",
    "Limits      $0.50 per payment, $2.00 per 24 hours",
    "Sellers     Any seller",
    "Used        $1.10 in the last 24 hours",
    "Can spend   $0.90 now, up to $0.50 per payment",
    "Unconfirmed $0.50 in 1 payment (Protect: 1). It may be paid or returned.",
    "Add funds   Send USDC on Base only to the address above.",
  ].join("\n"));
  assert.deepEqual(new Set(calls.map((c) => c.url)), new Set(["https://rpc.test/x"]));
  const call = calls.find((c) => c.method === "eth_call");
  assert.equal(call.params[0].to, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
  assert.equal(call.params[0].data, `0x70a08231${"0".repeat(24)}${ADDRESS.slice(2).toLowerCase()}`);
});

test("unconfirmed: reserved and unknown payments, also without chain facts. Not sent, settled, released, holds and testnet are left out", async () => {
  const p = home({
    rows: [
      row({ state: "reserved", evm: null, svm: null, amountMicros: "10000" }),
      row({ state: "unknown", amountMicros: "20000" }),
      row({ state: "unknown", sent: true, tool: "protect_pay", amountMicros: "40000" }),
      row({ state: "unknown", at: NOW - DAY - 1, evm: null, amountMicros: "500000" }),
      row({ state: "unknown", at: NOW - DAY, amountMicros: "80000" }),
      row({ state: "unknown", sent: false, amountMicros: "1000000" }),
      row({ state: "settled", delivered: true, answerPending: true, amountMicros: "7" }),
      row({ state: "settled", delivered: false, amountMicros: "7" }),
      row({ state: "released", amountMicros: "7" }),
      row({ kind: "approval_hold", state: "reserved", amountMicros: "0" }),
      row({ state: "reserved", network: "eip155:84532", testnet: true, amountMicros: "7" }),
    ],
  });
  const s = await status(p);
  assert.deepEqual(s.unconfirmed, { count: 5, usd: "0.65", protect_count: 1, older_than_24h_usd: "0.50" });
  assert.deepEqual(s.notes, ["$0.50 is older than 24 hours and no longer counts toward the limit."]);
  // The limit counts every payment of the last 24 hours that was not released, sent or not.
  assert.equal(s.used_24h_usd, "1.150014");
  assert.match(formatWalletStatus(s), /^Unconfirmed \$0\.65 in 5 payments \(Protect: 1\)\. Each may be paid or returned\.$/m);
});

test("a balance that could not be read is null, not zero", async () => {
  const p = home({ rows: [] });
  const bad = {
    "network error": async () => { throw new Error("down"); },
    "http 500": async () => new Response("", { status: 500 }),
    "not json": async () => new Response("<html>"),
    "rpc error": async () => Response.json({ id: 1, error: { code: -1 } }),
    "other chain": rpc({ chainId: "0x1" }),
    "chain id as a number": rpc({ chainId: 8453 }),
    "empty answer": rpc({ balanceResult: "0x" }),
    "31 bytes": rpc({ balanceResult: `0x${"00".repeat(31)}` }),
    "64 bytes": rpc({ balanceResult: `0x${"00".repeat(64)}` }),
    "short zero": rpc({ balanceResult: "0x0" }),
  };
  for (const [label, fetch] of Object.entries(bad)) {
    const s = await status(p, { fetch });
    assert.equal(s.rails[0].balance, null, label);
    assert.equal(s.rails[0].balance_error, "rpc_unreadable", label);
    assert.equal(s.can_spend_usd, null, label);
    assert.deepEqual(s.problems, ["rpc_unreadable"], label);
    assert.equal(s.used_24h_usd, "0.00", label);
    const text = formatWalletStatus(s);
    assert.match(text, /^Balance: could not be read\. This does not mean zero\.$/m);
    assert.match(text, /^Can spend: not known/m);
  }
  const zero = await status(p, { fetch: rpc({ balance: 0n }) });
  assert.equal(zero.rails[0].balance, "0.00");
  assert.equal(zero.can_spend_usd, "0.00");
});

test("a ledger that could not be read makes used, can_spend and unconfirmed null", async () => {
  const ledger = (p) => join(p.spendDir, "ledger-v1.json");
  const cases = {
    broken: (p) => writeFileSync(ledger(p), "{"),
    "unknown version": (p) => writeFileSync(ledger(p), JSON.stringify({ version: 2, rulesSeen: true, rows: [] })),
    "one bad row": (p) => writeFileSync(ledger(p), JSON.stringify({ version: 1, rulesSeen: true, rows: [row(), { id: "x" }] })),
    "writable by others": (p) => chmodSync(ledger(p), 0o622),
    "deleted after use": (p) => rmSync(ledger(p)),
    "a link": (p) => { writeFileSync(join(p.dir, "l"), readFileSync(ledger(p)), { mode: 0o600 }); rmSync(ledger(p)); symlinkSync(join(p.dir, "l"), ledger(p)); },
    "folder is a link": (p) => { mkdirSync(join(p.dir, "s")); rmSync(p.spendDir, { recursive: true }); symlinkSync(join(p.dir, "s"), p.spendDir); },
    "folder is a file": (p) => { rmSync(p.spendDir, { recursive: true }); writeFileSync(p.spendDir, ""); },
  };
  for (const [label, damage] of Object.entries(cases)) {
    const p = home({ rows: [row()] });
    damage(p);
    const s = await status(p);
    assert.deepEqual([s.used_24h_usd, s.can_spend_usd, s.unconfirmed], [null, null, null], label);
    assert.deepEqual(s.problems, ["spend_ledger_unreadable"], label);
    assert.equal(s.rails[0].balance, "3.42", label);
    const reserved = await createFileSpendLedger({ dir: p.spendDir, rulesPath: p.rulesFile, rulesEnforced: true }).reservePayment(reserve(1n));
    assert.equal(reserved.ok, false, `${label}: a payment is refused too`);
  }
});

test("a lock that no payment here takes over: nothing can be spent now, as for a payment", async () => {
  const lock = (p) => join(p.spendDir, "ledger.lock");
  const held = (host, pid) => (p) => writeFileSync(lock(p), JSON.stringify({ pid, hostname: host, token: "t" }), { mode: 0o600 });
  const cases = [
    ["another computer", held("another-computer", 1), true],
    ["not a lock", (p) => writeFileSync(lock(p), "x"), true],
    ["a folder", (p) => mkdirSync(lock(p)), true],
    ["a process of this computer that ended", held(hostname(), 2_147_483_646), false],
  ];
  for (const [label, put, stops] of cases) {
    const p = home({ rows: [row()] });
    put(p);
    const s = await status(p);
    assert.deepEqual([s.can_spend_usd, s.problems], stops ? [null, ["spend_ledger_busy"]] : ["1.90", []], label);
    assert.equal(s.used_24h_usd, "0.10", label);
    if (stops) {
      assert.match(formatWalletStatus(s), /^Can spend: nothing can be paid now, see below\.$/m);
      assert.ok(formatWalletStatus(s).endsWith("Another computer or program holds the payment record, so no payment is signed now."));
    }
    const ledger = createFileSpendLedger({ dir: p.spendDir, rulesPath: p.rulesFile, rulesEnforced: true, testing: { lockWaitMs: 200 } });
    assert.equal((await ledger.reservePayment(reserve(1n))).ok, !stops, `${label}: a payment`);
  }
});

test("another limit per payment counts when it is the lower one", async () => {
  const read = async (rules, ceiling) => {
    const p = home({ rows: [], rules });
    return (await readWalletStatusForAddress(ADDRESS, { rulesPath: p.rulesFile, spendDir: p.spendDir, fetch: rpc(), nowMs: () => NOW, perPaymentCeilingUsd: ceiling })).limits.per_payment_usd;
  };
  assert.equal(await read({ maxPerTxUsd: 0.5, maxPerDayUsd: 2 }, undefined), "0.50");
  assert.equal(await read({ maxPerTxUsd: 0.5, maxPerDayUsd: 2 }, 0.2), "0.20");
  assert.equal(await read({ maxPerTxUsd: 0.5, maxPerDayUsd: 2 }, 1), "0.50");
  assert.equal(await read({ maxPerDayUsd: 2 }, 1), "1.00");
});

test("rules that could not be read make the limits and can_spend null", async () => {
  const cases = {
    spend_rules_missing: (p) => rmSync(p.rulesFile),
    spend_rules_unreadable: (p) => writeFileSync(p.rulesFile, "{"),
    spend_rules_invalid: (p) => chmodSync(p.rulesFile, 0o666),
  };
  for (const [problem, damage] of Object.entries(cases)) {
    const p = home({ rows: [row()] });
    damage(p);
    const s = await status(p);
    assert.deepEqual(s.limits, { per_payment_usd: null, per_24h_usd: null }, problem);
    assert.equal(s.can_spend_usd, null, problem);
    assert.equal(s.used_24h_usd, "0.10", problem);
    assert.deepEqual(s.problems, [problem]);
    assert.match(formatWalletStatus(s), /^Limits: could not be read\.$/m);
    assert.match(formatWalletStatus(s), /^Sellers: could not be read\. This does not mean zero\.$/m);
    assert.equal(s.allowed_sellers, null, problem);
  }
  const p = home({ rows: [], rules: null, rulesSeen: false });
  const optional = { rulesPath: p.rulesFile, rulesOptional: true, spendDir: p.spendDir, fetch: rpc(), nowMs: () => NOW };
  assert.deepEqual((await readWalletStatusForAddress(ADDRESS, optional)).problems, ["spend_rules_not_set"]);
  const off = await readWalletStatusForAddress(ADDRESS, { ...optional, rulesPath: null, spendDir: null });
  assert.deepEqual(off.problems, ["spend_ledger_off", "spend_rules_off"]);
  assert.equal(off.can_spend_usd, null);
  assert.match(formatWalletStatus(off), /^Sellers     Any seller$/m);
});

test("above 5 USDC, the amount that setup and the README name, the note is added, at 5 it is not", async () => {
  const p = home({ rows: [] });
  assert.deepEqual((await status(p, { fetch: rpc({ balance: 5_000_000n }) })).notes, []);
  assert.deepEqual((await status(p, { fetch: rpc({ balance: 5_000_001n }) })).notes, [
    "This wallet holds more than suggested. Move the rest to a wallet that AI agents cannot reach.",
  ]);
});

/** Every path below `dir` with its type, mode, times and content hash. */
function snapshot(dir) {
  const out = {};
  for (const name of ["", ...readdirSync(dir, { recursive: true })].sort()) {
    const path = join(dir, name);
    const st = statSync(path, { bigint: true });
    out[name] = [String(st.mode), String(st.mtimeNs), String(st.ctimeNs), String(st.ino), st.isFile() ? sha(readFileSync(path)) : "dir"];
  }
  return out;
}

test("reading changes nothing, creates nothing, and does not wait for the lock", async () => {
  for (const rows of [undefined, [], [row(), row({ state: "unknown" })]]) {
    const p = home({ rows });
    const base = join(p.dir, "..", "..");
    if (rows !== undefined) {
      // A live lock of this very process: a payment would wait for it.
      writeFileSync(join(p.spendDir, "ledger.lock"), JSON.stringify({ pid: process.pid, hostname: hostname(), token: "t" }), { mode: 0o600 });
    }
    const before = snapshot(base);
    const s = await status(p);
    assert.deepEqual(s.problems, []);
    assert.deepEqual(snapshot(base), before);
  }
});

function reserve(amount) {
  const { id, state, kind, at, updatedAt, txHash, delivered, ...facts } = row();
  return {
    ...facts, nowMs: NOW, amountMicros: String(amount),
    intent: { payTo: facts.payTo, host: facts.host, resourceId: "", recommendation: "ALLOW", deliveryRate: 1 },
  };
}

function generator(seed) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: (list) => list[Math.floor(next() * list.length)] };
}

test("property: payments up to can_spend are reserved by the real ledger, and one micro-dollar more is refused", async () => {
  const seen = { zero: 0, positive: 0, byCount: 0, byPayment: 0 };
  for (let seed = 1; seed <= 150; seed += 1) {
    const g = generator(seed);
    const perPayment = g.pick([undefined, 0, g.int(50_000, 900_000)]);
    const rules = {
      maxPerDayUsd: g.int(0, 3_000_000) / 1e6,
      ...(perPayment === undefined ? {} : { maxPerTxUsd: perPayment / 1e6 }),
      ...(g.int(0, 2) === 0 ? { maxCountPerHour: g.int(0, 6) } : {}),
      ...(g.int(0, 9) === 0 ? { expiresAt: new Date(NOW + g.pick([-1, 0, 1])).toISOString() } : {}),
    };
    const rows = Array.from({ length: g.int(0, 6) }, () =>
      row({
        state: g.pick(["reserved", "unknown", "settled", "released"]), amountMicros: String(g.int(0, 700_000)),
        at: NOW - g.pick([0, 1, HOUR - 1, HOUR, HOUR + 1, 5 * HOUR, DAY - 1, DAY, DAY + 1, 9 * DAY]) + g.pick([0, 0, 0, 2 * HOUR]),
        ...g.pick([{}, {}, { evm: null }, { sent: false }, { network: "eip155:84532", testnet: true }, { network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" }]),
      }),
    );
    const p = home({ rows, rules });
    const s = await status(p, { fetch: rpc({ balance: 10n ** 12n }) });
    const can = micros(s.can_spend_usd);
    const label = `seed ${seed} ${JSON.stringify(rules)} can ${can}`;
    const ledger = createFileSpendLedger({ dir: p.spendDir, rulesPath: p.rulesFile, rulesEnforced: true });
    const tries = async (amount) => (await ledger.reservePayment(reserve(amount))).ok;

    if (perPayment === undefined || can < BigInt(perPayment)) assert.equal(await tries(can + 1n), false, `${label}: +1 before`);
    let left = can;
    while (left > 0n) {
      const amount = perPayment === undefined || left < BigInt(perPayment) ? left : BigInt(perPayment);
      assert.equal(await tries(amount), true, `${label}: ${amount} of ${left} left`);
      left -= amount;
    }
    assert.equal(await tries(1n), false, `${label}: one more`);
    // What is reserved now is what the next status counts.
    const after = await status(p, { fetch: rpc({ balance: 10n ** 12n }) });
    assert.equal(after.can_spend_usd, "0.00", label);
    assert.equal(micros(after.used_24h_usd), micros(s.used_24h_usd) + can, label);

    seen[can === 0n ? "zero" : "positive"] += 1;
    if (rules.maxCountPerHour !== undefined && can > 0n) seen.byCount += 1;
    if (perPayment !== undefined && can > BigInt(perPayment)) seen.byPayment += 1;

    const small = await status(p, { fetch: rpc({ balance: 0n }) });
    assert.equal(small.can_spend_usd, "0.00");
  }
  for (const [kind, count] of Object.entries(seen)) assert.ok(count >= 10, `${kind}: ${count}`);
});

test("can_spend is the balance when the balance is smaller, to the micro-dollar", async () => {
  const p = home({ rows: [] });
  for (const [balance, want] of [[1_999_999n, "1.999999"], [2_000_000n, "2.00"], [2_000_001n, "2.00"]]) {
    assert.equal((await status(p, { fetch: rpc({ balance }) })).can_spend_usd, want);
  }
});

test("a spend folder that cannot be written: used is known, can_spend is not", async () => {
  if (process.getuid?.() === 0) return;
  const p = home({ rows: [row()] });
  chmodSync(p.spendDir, 0o500);
  try {
    const s = await status(p);
    assert.deepEqual([s.used_24h_usd, s.can_spend_usd, s.problems], ["0.10", null, ["spend_ledger_unwritable"]]);
  } finally {
    chmodSync(p.spendDir, 0o700);
  }
});
