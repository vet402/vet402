// One seller, one vet402 and two chains (Base and Solana) for tests of what a second call does about an earlier payment.
// No network and no money. `chain` says what the chain shows about every payment signed so far.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keypairFromSeedFill } from "./_solana-keypair.mjs";

export const URL_A = "https://seller.test/api/data";
export const EVM_RPC = "https://mainnet.base.org";
export const SOL_RPC = "https://rpc.solana.example/";
export const BASE = "eip155:8453";
export const SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
export const EVM_PAYEE = `0x${"cc".repeat(20)}`;
const EVM_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const API = "https://vet402.com/api/v1";
const RESOURCE_ID = "d".repeat(64);
const LAST_VALID = 100;
/** The slot a Solana payment is signed at. */
export const SIGNED_SLOT = 40;
export const SOLANA_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

const solPayer = await keypairFromSeedFill(1);
const b58 = async (fill) => (await keypairFromSeedFill(fill)).publicKey.toBase58();
export const SOL_PAYEE = await b58(7);
const SOL_FEE_PAYER = await b58(9);
const BLOCKHASH = await b58(3);

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** What the chain shows: "live" (unused, can still settle), "expired" (unused, can never settle), "used", "broken" (no answer). */
export const CHAIN_STATES = ["expired", "used", "live", "broken"];

export function earlierPaymentWorld({ rail = "evm", amount = "10000", verdict = "ALLOW" } = {}) {
  const svm = rail === "svm";
  const accept = svm
    ? { scheme: "exact", network: SOLANA, amount, asset: SOL_USDC, payTo: SOL_PAYEE, maxTimeoutSeconds: 60, extra: { feePayer: SOL_FEE_PAYER } }
    : { scheme: "exact", network: BASE, amount, asset: EVM_USDC, payTo: EVM_PAYEE, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } };
  const w = {
    chain: "broken",
    /** "lost": the paid request is cut. "ok": it is answered. */
    seller: "lost",
    /** "sign": signs. "decline": throws and signs nothing. "submits": signs, sends the payment itself, then throws. */
    wallet: "sign",
    decisionDown: false,
    /** The seller answers every request with 500. */
    sellerDown: false,
    /** What the Solana RPC keeps: its chain, its oldest block, and whether the wallet's history reaches back to an older transaction and to this payment. */
    sol: { genesis: SOLANA_GENESIS, first: 0, older: true, landed: true },
    /** `{ on: "resolve" | "decision", status, error }`: vet402 answers that read with this error. */
    limit: null,
    /** Verdict per network the read names. "" is a read that names none. */
    verdicts: {},
    /** Every read of vet402: `{ url, authorization }`. */
    api: [],
    amount,
    /** USDC units the wallet holds. Undefined: the balance cannot be read. "none": Solana without a token account. "slow": no answer. */
    balance: undefined,
    signs: 0,
    rpc: [],
    sent: [],
  };
  const signedNonces = new Set();
  const account = {
    address: `0x${"dd".repeat(20)}`,
    signTypedData: async (typed) => {
      if (typed.primaryType !== "TransferWithAuthorization") return `0x${"ab".repeat(65)}`;
      if (w.wallet === "decline") throw Object.assign(new Error("User rejected the request."), { code: w.walletErrorCode ?? 4001 });
      w.signs += 1;
      signedNonces.add(typed.message.nonce.toLowerCase());
      if (w.wallet === "submits") throw new Error("The wallet did not answer in time.");
      return `0x${"ab".repeat(65)}`;
    },
  };
  const svmAccount = {
    address: solPayer.publicKey.toBase58(),
    signTransaction: async (tx) => {
      if (w.wallet === "decline") throw Object.assign(new Error("User rejected the request."), { code: w.walletErrorCode ?? 4001 });
      w.signs += 1;
      await tx.sign([solPayer]);
      if (w.wallet === "submits") {
        w.sent.push(Buffer.from(tx.serialize()).toString("base64"));
        throw new Error("The wallet did not answer in time.");
      }
      return tx;
    },
  };
  const evmRpc = ({ method, params, id }) => {
    const reads = method === "eth_call" && params[0].data.startsWith("0x70a08231");
    if (w.balance !== undefined && (reads || method === "eth_chainId")) {
      if (w.balance === "slow") return new Promise(() => {});
      if (!reads) return json(200, { jsonrpc: "2.0", id, result: w.chainId ?? "0x2105" });
      w.balanceOf = { token: params[0].to, owner: `0x${params[0].data.slice(-40)}` };
      return json(200, { jsonrpc: "2.0", id, result: `0x${BigInt(w.balance).toString(16).padStart(64, "0")}` });
    }
    if (w.chain === "broken") return json(502, {});
    let result = null;
    if (method === "eth_getBlockByNumber") {
      result = { number: "0x10", timestamp: `0x${(Math.floor(Date.now() / 1000) + (w.chain === "expired" ? 100_000 : 0)).toString(16)}` };
    } else if (method === "eth_call") {
      const nonce = `0x${params[0].data.slice(-64)}`.toLowerCase();
      result = `0x${(w.chain === "used" && signedNonces.has(nonce) ? "1" : "0").padStart(64, "0")}`;
    } else if (method === "eth_blockNumber") {
      result = "0x10";
    } else if (method === "eth_getLogs") {
      const topics = Array.isArray(params[0]?.topics) ? params[0].topics : [];
      result = [{ transactionHash: `0x${"77".repeat(32)}`, topics }];
    }
    return json(200, { jsonrpc: "2.0", id, result });
  };
  const solRpc = ({ method, params, id }) => {
    const answer = (result) => json(200, { jsonrpc: "2.0", id, result });
    if (method === "getLatestBlockhash") return answer({ context: { slot: SIGNED_SLOT }, value: { blockhash: BLOCKHASH, lastValidBlockHeight: LAST_VALID } });
    if (w.balance !== undefined && method === "getGenesisHash") return answer(w.sol.genesis);
    if (w.balance !== undefined && method === "getAccountInfo") {
      if (w.balance === "slow") return new Promise(() => {});
      w.tokenAccount = params[0];
      const data = Buffer.alloc(165);
      if (w.balance !== "none") data.writeBigUInt64LE(BigInt(w.balance), 64);
      return answer({ context: { slot: 1 }, value: w.balance === "none" ? null : { data: [data.toString("base64"), "base64"], owner: "" } });
    }
    if (w.chain === "broken") return json(502, {});
    const height = w.chain === "expired" || w.chain === "used" ? LAST_VALID + 1 : LAST_VALID - 10;
    if (method === "getEpochInfo") return answer({ absoluteSlot: height + 10, blockHeight: height });
    const landed = w.chain === "used" ? w.sent : [];
    if (method === "getSignaturesForAddress") {
      const now = Math.floor(Date.now() / 1000);
      return answer([
        ...(w.sol.landed ? landed.map((_, i) => ({ signature: `sig${i}`, slot: SIGNED_SLOT + 1, err: null, memo: null, blockTime: now })) : []),
        ...(w.sol.older ? [{ signature: "older", slot: SIGNED_SLOT - 1, err: null, memo: null, blockTime: now - 86_400 }] : []),
      ]);
    }
    if (method === "getGenesisHash") return answer(w.sol.genesis);
    if (method === "getFirstAvailableBlock") return answer(w.sol.first);
    if (method === "getTransaction") return answer({ slot: 41, transaction: [landed[Number(params[0].slice(3))], "base64"] });
    return answer(null);
  };
  const fetchImpl = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === EVM_RPC || url === SOL_RPC) {
      const call = JSON.parse(init.body);
      w.rpc.push({ url, method: call.method });
      return url === SOL_RPC ? solRpc(call) : call.method.startsWith("eth_") ? evmRpc(call) : json(200, { jsonrpc: "2.0", id: call.id, error: { code: -32601, message: "method not found" } });
    }
    if (url.startsWith(API)) {
      w.api.push({ url, authorization: new Headers(init.headers).get("authorization") });
      const limited = (on) => (w.limit?.on === on ? json(w.limit.status, { error: w.limit.error, limit: 100 }) : null);
      if (url.includes("/resolve") && limited("resolve")) return limited("resolve");
      if (url.includes("/resources/") && limited("decision")) return limited("decision");
      if (url.includes("/find?")) return json(200, { call: "plain_get", alternatives: [{ url: URL_A, host: "seller.test" }] });
      if (url.includes("/resolve")) return json(200, { resource: { resource_id: RESOURCE_ID, payee_id: `${accept.network}:${accept.payTo}`, canonical_url: URL_A } });
      if (url.includes("/resources/")) {
        if (w.decisionDown) return json(503, {});
        const now = new Date().toISOString();
        return json(200, {
          subject: { type: "resource", id: RESOURCE_ID }, role: "payer", recommendation: w.verdicts[new URL(url).searchParams.get("network") ?? ""] ?? verdict, reason_codes: ["l0_pass"],
          facts: { l0: { status: "pass" }, l1: { n_delivered: 3, n_attempts: 3, n_inconclusive: 0 }, l2: { status: "undeclared" }, payees: [accept.payTo] },
          evidence: [], degraded: false, policy: "allow_only", rules_version: "test",
          scoredAt: now, cacheExpiresAt: new Date(Date.now() + 300_000).toISOString(),
          verified_terms: {
            pay_to: accept.payTo, asset: accept.asset, amount: w.amount, network: accept.network, scheme: "exact",
            decimals: 6, protocol: "x402", purchase_id: null, verified_at: now,
          },
          alternatives: [],
        });
      }
      return json(200, {});
    }
    if (url !== URL_A) throw new Error(`unexpected request ${url}`);
    if (w.sellerDown) return json(500, {});
    const paid = new Headers(init.headers).get("payment-signature");
    if (paid === null) {
      return json(402, {}, { "payment-required": b64({ x402Version: 2, resource: { url: URL_A }, accepts: [{ ...accept, amount: w.amount }] }) });
    }
    if (svm) w.sent.push(JSON.parse(atob(paid)).payload.transaction);
    if (w.seller === "lost") throw new TypeError("fetch failed");
    const transaction = svm ? "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW" : `0x${createHash("sha256").update(String(w.signs)).digest("hex")}`;
    return json(200, { answer: 42 }, { "payment-response": b64({ success: true, transaction, network: accept.network, payer: svm ? svmAccount.address : account.address }) });
  };
  return Object.assign(w, {
    fetch: fetchImpl,
    account,
    svm: { account: svmAccount, rpcUrl: SOL_RPC },
    payee: accept.payTo,
    /** The wallet input of `payOrRefuse` and `payChecked` for this rail. */
    payer: svm ? { svm: { account: svmAccount, rpcUrl: SOL_RPC } } : { account },
  });
}

/** A folder for one test, removed when the test ends. */
export function tempFolder(t, prefix = "earlier-payment-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "spend"), { mode: 0o700 });
  return { dir, spend: join(dir, "spend"), store: join(dir, "decisions.jsonl") };
}

export const ledgerRows = (spend) => JSON.parse(readFileSync(join(spend, "ledger-v1.json"), "utf8")).rows;
