// One purchase on Base or on Celo through the guard, with a journal and a spend ledger on disk. No network, no key, no money.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { CHAIN_PROFILES } from "../dist/chain-profile.js";
import { createFilePaymentJournal } from "../dist/file-payment-journal.js";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";
import { ledgerTestnetForNetwork, spendLedgerCallStart, SpendLedgerRefusal } from "../dist/spend-ledger.js";
import * as guardOfThisProcess from "../dist/payment-guard.js";

export const PAYER = "0xDB62BD202914609830fA656F87996b91be3Aa673";
export const PAY_TO = `0x${"b2".repeat(20)}`;
export const URL_ = "https://seller-a.test/api/data";
export const BASE = CHAIN_PROFILES.base;
export const CELO = CHAIN_PROFILES.celo;

const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
export function tempDir() {
  const d = mkdtempSync(join(tmpdir(), "cross-network-"));
  dirs.push(d);
  return d;
}

/** A journal and a ledger that processes on one machine share. `rulesPath` is null unless a test sets limits. */
export function stores({ rulesPath = null } = {}) {
  const root = tempDir();
  const spend = join(root, "spend");
  mkdirSync(spend, { mode: 0o700 });
  return { root, spend, journal: createFilePaymentJournal(join(root, "payments")), ledger: createFileSpendLedger({ dir: spend, rulesPath }) };
}

let nonces = 0;
export const nextNonce = () => `0x${(nonces += 1).toString(16).padStart(64, "0")}`;

/** An RPC of one chain. `used` are the nonces that settled, `ageSec` how far its head is behind the clock. */
export function rpcOf(profile, { used = [], logs, headAheadSec = 0, chainId = profile.chainId } = {}) {
  const calls = [];
  const answer = (method, params) => {
    calls.push({ method, params });
    if (method === "eth_chainId") return `0x${chainId.toString(16)}`;
    if (method === "eth_blockNumber") return "0xf4240";
    if (method === "eth_getBlockByNumber") return { number: "0xf4240", timestamp: `0x${(Math.floor(Date.now() / 1000) + headAheadSec).toString(16)}` };
    if (method === "eth_call") return `0x${(used.some((n) => params[0].data.endsWith(n.slice(2))) ? "1" : "0").padStart(64, "0")}`;
    if (method === "eth_getLogs") return logs?.(params[0]) ?? [];
    return null;
  };
  return { calls, answer };
}

/** A fetch that knows only the RPCs it was given, by URL. */
export function fetchOf(rpcs) {
  return async (url, init) => {
    const rpc = rpcs[String(url)];
    if (rpc === undefined) throw new Error(`no RPC at ${url}`);
    const { method, params, id } = JSON.parse(init.body);
    return Response.json({ jsonrpc: "2.0", id, result: rpc.answer(method, params) });
  };
}

/**
 * Does what a paying function does around the guard: looks at earlier payments, takes the request, asks the wallet.
 * `sign()` is true when the wallet was asked. The caller then says how the payment ended through `claim`.
 */
export async function begin(profile, options = {}) {
  const {
    journal = null, ledger = null, named, resource = URL_, guard = guardOfThisProcess, fetch = fetchOf({}), rpcUrl = null, rpcUrls,
    allowRepeatPayment = false, holdUntilAcknowledged = false, amount = "10000", validBefore = Math.floor(Date.now() / 1000) + 60, keptIn, also, jobKeys = [], wallet = () => undefined,
  } = options;
  const callStart = Object.hasOwn(options, "callStart") ? options.callStart : ledger === null ? undefined : await spendLedgerCallStart(ledger);
  const request = {
    ...(named === undefined ? {} : { idempotencyKey: named }), network: profile.network, payer: PAYER, resource, request: { method: "GET" },
  };
  const key = await guard.paymentRequestKey(request);
  const looked = await guard.crossChainOf(request, { journal, startedAtMs: callStart?.atMs ?? Date.now(), keptIn, also });
  const crossChain = options.noSiblings === true ? { ...looked, siblings: [] } : looked;
  const facts = {
    nowMs: Date.now(), amountMicros: amount, network: profile.network, testnet: ledgerTestnetForNetwork(profile.network), payer: PAYER, payTo: PAY_TO, asset: profile.asset,
    host: new URL(resource).hostname, resourceId: "d".repeat(64),
    requestKey: await guard.spendLedgerRequestKey(key, named !== undefined, profile.network, PAYER), named: named !== undefined,
    jobKeys: [...jobKeys, ...crossChain.siblings.map((s) => s.ledgerKey)], tool: null,
    intent: { payTo: PAY_TO, host: new URL(resource).hostname, resourceId: "d".repeat(64), recommendation: "ALLOW", deliveryRate: null },
    ...(callStart === undefined ? {} : { callStart }),
  };
  const { earlier, claim } = await guard.claimPayment({
    key, profile, rpcUrl, rpcUrls, fetch, journal, scope: null, named: named !== undefined, allowRepeatPayment, holdUntilAcknowledged, crossChain,
    spendLedger: ledger, ledgerFacts: ledger === null ? null : facts,
  });
  const nonce = nextNonce();
  const out = { earlier, claim, key, crossChain, facts, nonce, asked: false, refusal: null, record: () => claim?.record() ?? null };
  out.sign = async () => {
    if (claim === null) return false;
    try {
      await claim.signingEvm({
        resource, network: profile.network, chainId: profile.chainId, payer: PAYER, payTo: PAY_TO, asset: profile.asset, amount, nonce,
        validAfter: "0", validBefore: String(validBefore),
      });
      out.asked = true;
      await wallet();
    } catch (error) {
      out.refusal = error;
      await claim.release();
      return false;
    }
    await claim.signedEvm();
    return true;
  };
  return out;
}

/** `begin` and `sign` in one step. True when the wallet was asked. */
export async function signs(profile, options) {
  return (await begin(profile, options)).sign();
}

export { SpendLedgerRefusal };
