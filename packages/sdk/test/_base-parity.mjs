// Runs the paying functions on Base in fixed situations and writes down everything they did: what the wallet was asked,
// what the seller, vet402 and the RPC saw, the answers, and every read and write of the journal and the ledger.
// No network, no key, no money. `node test/_base-parity.mjs <dist folder>` prints the record as JSON.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { API, json, payToOf, world } from "./_safe-pay-harness.mjs";

export const SELLER = "https://seller-a.test/api/data";
export const ALTERNATIVE = "https://seller-b.test/api/data";
const RPC = "https://mainnet.base.org";
const HASH = "9".repeat(64);

export const FUNCTIONS = ["payOrRefuse", "pay", "safePay", "findAndPay", "findAndBuy"];
export const SITUATIONS = [
  "paid", "still402", "error500", "cut", "wallet_refuses", "ledger_busy", "over_cap", "no_ledger", "no_ledger_cut", "held_until_read", "named", "named_cut", "named_no_ledger", "alternative", "alternative_cut",
];
const HAS_JOURNAL = new Set(["payOrRefuse", "pay", "safePay"]);
/** Which situations a function can be put in. */
export function applies(fn, situation) {
  if (situation.startsWith("alternative")) return fn === "safePay";
  if (situation.startsWith("named")) return HAS_JOURNAL.has(fn);
  if (situation === "held_until_read") return fn !== "findAndPay";
  if (situation.startsWith("no_ledger")) return fn !== "findAndBuy";
  return true;
}

/** `conditional`: the journal has `create` and `swap`. A write through them is noted down as the write it is. */
export async function runScene(distDir, fn, situation, { conditional = false } = {}) {
  const load = (file) => import(pathToFileURL(resolve(distDir, file)).href);
  const sdk = await load("index.js");
  const guard = await load("payment-guard.js");
  guard.resetPaymentGuardForTests();
  const root = mkdtempSync(join(tmpdir(), "base-parity-"));
  // The clock stands still in a scene, so the length of a validity window is the same number in every run.
  const clock = Date.now;
  const second = Math.floor(clock() / 1000);
  Date.now = () => second * 1000 + 500;
  try {
    const spend = join(root, "spend");
    mkdirSync(spend, { mode: 0o700 });
    const alt = situation.startsWith("alternative");
    const named = situation.startsWith("named");
    const cut = situation === "cut" || situation.endsWith("_cut");
    const sellers = {
      [SELLER]: {
        verdict: alt ? "BLOCK" : "ALLOW", amount: "10000", payTo: payToOf(0), hash: HASH,
        ...(alt ? { alternatives: [{ url: ALTERNATIVE, hash: HASH }] } : {}),
      },
      [ALTERNATIVE]: { verdict: "ALLOW", amount: "10000", payTo: payToOf(1), hash: HASH },
    };
    const w = world(sellers);
    const events = [];
    const account = {
      address: w.signer.address,
      signTypedData: async (typed) => {
        events.push({ wallet: JSON.parse(JSON.stringify(typed, (_, v) => (typeof v === "bigint" ? v.toString() : v))) });
        if (situation === "wallet_refuses" && typed.primaryType === "TransferWithAuthorization") throw new Error("User rejected the request.");
        return w.signer.signTypedData(typed);
      },
    };
    const fetchImpl = async (input, init = {}) => {
      const url = String(input instanceof Request ? input.url : input);
      const headers = Object.fromEntries([...new Headers(init.headers)].filter(([k]) => k !== "user-agent"));
      if (headers["payment-signature"]) headers["payment-signature"] = JSON.parse(atob(headers["payment-signature"]));
      if (url === RPC) {
        const { method, params } = JSON.parse(init.body);
        events.push({ rpc: method, params });
        return new Response("{}", { status: 502 });
      }
      if (!url.startsWith("https://seller-") && !url.startsWith(API)) throw new Error(`request to a host outside the scene: ${url}`);
      events.push({ request: url, method: init.method ?? "GET", headers, body: init.body ? JSON.parse(init.body) : null });
      if (url.startsWith(`${API}/find?`)) return json(200, { call: "plain_get", alternatives: [{ url: SELLER, host: new URL(SELLER).host }] });
      if (headers["payment-signature"]) {
        if (cut) throw new TypeError("fetch failed");
        if (situation === "error500") return new Response("boom", { status: 500 });
        if (situation === "still402") return new Response("{}", { status: 402 });
      }
      return w.fetchImpl(input, init);
    };

    const files = sdk.createFilePaymentJournal(join(root, "payments"));
    const note = (key, record) => events.push({ journal: "put", key, record: { ...record } });
    const conditionalOf = {
      create: async (key, record, after) => {
        const written = await files.create(key, record, after);
        if (written) note(key, record);
        return written;
      },
      swap: async (key, record, nonce) => {
        const written = await files.swap(key, record, nonce);
        if (written) note(key, record);
        return written;
      },
    };
    const journal = {
      list: files.list,
      ...(files.durable ? { durable: files.durable } : {}),
      ...(conditional ? conditionalOf : {}),
      get: async (key) => {
        const record = await files.get(key);
        events.push({ journal: "get", key, record });
        return record;
      },
      put: async (key, record) => {
        note(key, record);
        await files.put(key, record);
      },
    };
    const kept = sdk.createFileSpendLedger({ dir: spend, rulesPath: null });
    const ledger = Object.fromEntries(Object.entries(kept).map(([name, call]) => [name, async (...args) => {
      const [input] = args;
      if (name === "reservePayment" && situation === "ledger_busy") {
        events.push({ ledger: name, input });
        return { ok: false, refusal: new sdk.SpendLedgerRefusal("spend_ledger_busy", { rulesActive: false }) };
      }
      const out = await call(...args);
      events.push({ ledger: name, input: input ?? null, ok: typeof out === "boolean" ? out : out?.ok ?? null });
      return out;
    }]));

    const withLedger = !situation.includes("no_ledger");
    const maxUsd = situation === "over_cap" ? 0.001 : 0.05;
    const common = {
      account, fetch: fetchImpl,
      ...(withLedger ? { spendLedger: ledger } : {}),
      ...(situation === "held_until_read" ? { holdUntilAcknowledged: true } : {}),
    };
    const journaled = {
      ...common, chainCheckMs: 0, paymentJournal: journal, ...(named ? { idempotencyKey: "order-1" } : {}),
    };
    const once = () => {
      switch (fn) {
        case "payOrRefuse":
          return sdk.payOrRefuse({ ...journaled, payee: payToOf(0), resource: SELLER, amountUsd: 0.01, policy: { maxPerTxUsd: maxUsd } });
        case "pay":
          return sdk.pay(SELLER, undefined, { ...journaled, maxUsd });
        case "safePay":
          return sdk.safePay(SELLER, undefined, { ...journaled, maxUsd });
        case "findAndPay":
          return sdk.findAndPay({ q: "weather" }, undefined, { ...common, chainCheckMs: 0, maxUsd, signatureStore: store });
        default:
          return buy();
      }
    };
    const store = sdk.createFindAndPaySignatureStore();
    const buy = async () => {
      const quote = await sdk.quoteFindAndBuy({ q: "weather" }, { account, spendDir: spend, fetch: fetchImpl, maxUsd: 0.05 });
      return sdk.buyFindAndBuy({ q: "weather" }, { ...common, spendDir: spend, quoteId: quote.quoteId, maxUsd });
    };
    // Twice, because what the second call reads is the other half of the promise.
    for (let i = 0; i < 2; i += 1) {
      let out;
      try {
        out = await once();
      } catch (error) {
        out = { thrown: String(error?.message ?? error) };
      }
      events.push({
        result: {
          thrown: out.thrown ?? null, status: out.status ?? null, paymentState: out.paymentState ?? null,
          reasonCodes: out.reasonCodes ?? out.decision?.reason_codes ?? null, signed: out.signed ?? null,
          previousPayment: out.previousPayment ?? null, body: out.response ? await out.response.text() : null,
        },
      });
    }
    let rows = [];
    try {
      rows = JSON.parse(readFileSync(join(spend, "ledger-v1.json"), "utf8")).rows;
    } catch {
      // No ledger file in this situation.
    }
    return normalized(second, { events, rows, records: (await files.list()).sort((a, b) => (a.idempotencyKey < b.idempotencyKey ? -1 : 1)) });
  } finally {
    Date.now = clock;
    rmSync(root, { recursive: true, force: true });
  }
}

/** Replaces what differs in every run (nonce, clock, row id) and writes the end of a validity window as seconds from now. */
function normalized(second, value) {
  const names = new Map();
  const name = (kind, raw) => {
    if (!names.has(raw)) names.set(raw, `${kind}${[...names.values()].filter((n) => n.startsWith(kind)).length + 1}`);
    return names.get(raw);
  };
  const walk = (v, key) => {
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v === undefined) return null;
    if (v !== null && typeof v === "object") {
      const out = {};
      for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k] = walk(x, k);
      if (v.validBefore !== undefined) out.validBefore = `now + ${Number(v.validBefore) - second}`;
      return out;
    }
    if ((key === "nonce" || key === "authNonce") && typeof v === "string") return name("nonce", v.toLowerCase());
    if ((key === "id" || key === "rowId" || key === "finishedIds") && typeof v === "string") return name("row", v);
    if (["at", "atMs", "updatedAt", "nowMs", "recordedAt", "issuedAt", "expectedUpdatedAt", "quoteIssuedAtMs"].includes(key)) return "time";
    if (typeof v === "string" && /^0xe94a0102[0-9a-f]{128}$/.test(v)) return `authorizationState ${name("nonce", `0x${v.slice(-64)}`)}`;
    return v;
  };
  return walk(value, "");
}

/** Scenes as lists of numbers into one pool, because the same request and the same record come back many times. */
export function packed(scenes) {
  const pool = [];
  const index = new Map();
  const put = (item) => {
    const text = JSON.stringify(item);
    if (!index.has(text)) index.set(text, pool.push(item) - 1);
    return index.get(text);
  };
  const out = {};
  for (const [name, scene] of Object.entries(scenes)) {
    out[name] = Object.fromEntries(Object.entries(scene).map(([part, items]) => [part, items.map(put)]));
  }
  return { pool, scenes: out };
}

export function unpacked({ pool, scenes }) {
  return Object.fromEntries(Object.entries(scenes).map(([name, scene]) =>
    [name, Object.fromEntries(Object.entries(scene).map(([part, items]) => [part, items.map((i) => pool[i])]))]));
}

export async function runAll(distDir) {
  const out = {};
  for (const fn of FUNCTIONS) for (const situation of SITUATIONS) {
    if (applies(fn, situation)) out[`${fn}: ${situation}`] = await runScene(distDir, fn, situation);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { pool, scenes } = packed(await runAll(process.argv[2] ?? "dist"));
  const lines = (items) => items.map((x) => JSON.stringify(x)).join(",\n");
  process.stdout.write(`{"pool":[\n${lines(pool)}\n],\n"scenes":{\n${Object.entries(scenes).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(",\n")}\n}}\n`);
}
