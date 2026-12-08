#!/usr/bin/env node
/**
 * Etch sealed ledger day roots on Base mainnet (self-directed 0-value txs; calldata carries the root).
 * Broadcast runs off Vercel. POST /api/v1/observatory/anchors/tx registers the tx after confirmation.
 * Since 2026-12-07 the calldata also carries the /commitments fingerprint (sha256 of the canonical JSON):
 * vet402-anchor:v1:<day>:<root>:commitments:<sha256>. If that fingerprint cannot be read, the root is
 * still anchored without it and the run exits 3 so the daily wrapper raises an alert.
 * If registering the mined tx still fails after retries, it prints `unregistered <day> <tx>` and exits 4.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  hexToString,
  http,
  parseEther,
  stringToHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";

const PREFIX = "vet402-anchor:v1";
const COMMITMENTS_TAG = "commitments";
const CHAIN_ID = 8453;
const HASH_RE = /^[0-9a-f]{64}$/;

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const maxN = Number(args.find((a, i) => args[i - 1] === "--max") ?? "1");
const maxGasEth = Number(args.find((a, i) => args[i - 1] === "--max-gas-eth") ?? "0.0005");

const apiBase = (process.env.VET402_API ?? "https://vet402.com").replace(/\/$/, "");
const rpcUrl = (process.env.ANCHOR_BASE_RPC_URL ?? "https://mainnet.base.org").trim();
const keyPath = (process.env.ANCHOR_BASE_KEY_FILE ?? "").trim();
const postSecret = (process.env.ANCHOR_POST_SECRET ?? "").trim();

/**
 * @param {string} day
 * @param {string} rootHash
 * @param {string | null} [commitmentsHash]
 */
export function anchorMessage(day, rootHash, commitmentsHash = null) {
  const base = `${PREFIX}:${day}:${rootHash.toLowerCase()}`;
  if (commitmentsHash === null || commitmentsHash === undefined) return base;
  const c = String(commitmentsHash).toLowerCase();
  if (!HASH_RE.test(c)) throw new Error("invalid commitments hash");
  return `${base}:${COMMITMENTS_TAG}:${c}`;
}

/**
 * @param {string} day
 * @param {string} rootHash
 * @param {string | null} [commitmentsHash]
 */
export function anchorCalldata(day, rootHash, commitmentsHash = null) {
  return stringToHex(anchorMessage(day, rootHash, commitmentsHash));
}

/** The fingerprint the public API serves now. null when it cannot be read or is malformed. */
export async function readCommitmentsHash(base = apiBase, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`${base}/api/v1/commitments?fresh=${Date.now()}`, {
      cache: "no-store",
      headers: { "cache-control": "no-cache" },
    });
    if (!res.ok) return null;
    const body = await res.json();
    const h = typeof body?.hash === "string" ? body.hash.toLowerCase() : "";
    return HASH_RE.test(h) ? h : null;
  } catch {
    return null;
  }
}

function loadKey() {
  if (dryRun) return null;
  if (!keyPath) {
    console.error("ANCHOR_BASE_KEY_FILE is not set (use --dry-run to plan without a key)");
    process.exit(2);
  }
  const raw = readFileSync(keyPath, "utf8").trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(raw)) {
    console.error("ANCHOR_BASE_KEY_FILE must contain one line: 0x plus 64 hex digits");
    process.exit(2);
  }
  return raw;
}

async function pendingDays() {
  // The public GET is CDN-cached. A stale list re-sent an already anchored day on 2026-11-24
  // (2026-08-14, second tx 0xc01f7b90…, register 409). Read past the cache every time.
  const res = await fetch(`${apiBase}/api/v1/observatory/anchors?days=366&fresh=${Date.now()}`, {
    cache: "no-store",
    headers: { "cache-control": "no-cache" },
  });
  if (!res.ok) {
    console.error(`anchors GET failed: HTTP ${res.status}`);
    process.exit(2);
  }
  const body = await res.json();
  const anchors = Array.isArray(body.anchors) ? body.anchors : [];
  return anchors
    .filter((r) => r && r.rootHash && r.anchoredTx == null)
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
    .slice(0, Math.max(1, maxN));
}

async function estimateCost(client, from, data) {
  const gas = await client.estimateGas({ account: from, to: from, value: 0n, data });
  const fees = await client.estimateFeesPerGas();
  const price = fees.maxFeePerGas ?? (await client.getGasPrice());
  return { gas, maxWei: gas * price, price };
}

/**
 * 2026-12-09: 刻んだ tx の登録（POST /anchors/tx）は、一時的な失敗（通信・429・5xx）なら待って送り直す。
 * 登録が抜けると、受領証の検証 CLI は刻印財布の tx を一覧で説明できず、次の刻印まで全員 FAIL になる
 * （敵対的確認 4周目 S7）。4xx（409 を除く）は送り直しても変わらないので、すぐ諦める。409 はその日に tx が登録済み
 * （前の試行の返事だけが失われた同じ tx か、同じ root の別 tx。root はサーバが初回登録で照合済み）。検証 CLI は
 * 同じ日・同じ root の重複を許すので、登録済みとして扱う。
 * 返り値: true=登録済み、false=諦めた（呼び手が unregistered を出して exit 4）。
 */
export async function registerTxWithRetry(day, txHash, opts = {}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const delaysMs = opts.delaysMs ?? [5_000, 15_000, 30_000, 60_000, 120_000, 240_000];
  const base = opts.apiBase ?? apiBase;
  const secret = opts.postSecret ?? postSecret;
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    let error = "";
    try {
      const res = await fetchImpl(`${base}/api/v1/observatory/anchors/tx`, {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}`, "content-type": "application/json" },
        body: JSON.stringify({ day, txHash, chainId: CHAIN_ID }),
      });
      status = res.status;
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        console.log(`registered ${day} → ${txHash}`);
        return true;
      }
      if (status === 409) {
        console.log(`registered ${day} → ${txHash} (already registered: ${body.error ?? "409"})`);
        return true;
      }
      error = body.error ?? res.statusText ?? "";
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    const transient = status === 0 || status === 429 || status >= 500;
    console.error(`register attempt ${attempt + 1} failed (${status || "network"}): ${error}`);
    if (!transient || attempt >= delaysMs.length) return false;
    await sleep(delaysMs[attempt]);
  }
}

async function registerTx(day, txHash) {
  if (!postSecret) {
    console.error("ANCHOR_POST_SECRET is not set; cannot register the tx");
    console.log(`unregistered ${day} ${txHash}`);
    process.exit(4);
  }
  if (!(await registerTxWithRetry(day, txHash))) {
    // 刻印は Base に載っている。日次の包みがこの行を ALERTS に書き、手で POST するか次の実行で登録する。
    console.log(`unregistered ${day} ${txHash}`);
    process.exit(4);
  }
}

async function main() {
  const pending = await pendingDays();
  if (pending.length === 0) {
    console.log("no sealed days with empty anchoredTx");
    return;
  }
  const commitmentsHash = await readCommitmentsHash();
  if (commitmentsHash) console.log(`commitments ${commitmentsHash}`);
  else console.error("commitments fingerprint unavailable: anchoring the root without it");
  const key = loadKey();
  const publicClient = createPublicClient({ chain: base, transport: http(rpcUrl) });
  const capWei = parseEther(String(maxGasEth));
  let spentWei = 0n;

  for (const row of pending) {
    const { day, rootHash } = row;
    const data = anchorCalldata(day, rootHash, commitmentsHash);
    console.log(`day ${day}`);
    console.log(`message ${anchorMessage(day, rootHash, commitmentsHash)}`);
    console.log(`calldata ${data}`);
    if (dryRun) {
      const from = (process.env.ANCHOR_BASE_SIGNER ?? "").trim();
      if (/^0x[0-9a-fA-F]{40}$/.test(from)) {
        try {
          const est = await estimateCost(publicClient, from, data);
          console.log(`gas_estimate ${est.gas} max_cost_eth ${formatEther(est.maxWei)}`);
        } catch (e) {
          console.log(`gas_estimate skipped: ${e instanceof Error ? e.message : String(e)}`);
        }
      } else {
        console.log("gas_estimate skipped: set ANCHOR_BASE_SIGNER for an estimate");
      }
      continue;
    }
    const account = privateKeyToAccount(key);
    const wallet = createWalletClient({ account, chain: base, transport: http(rpcUrl) });
    const est = await estimateCost(publicClient, account.address, data);
    if (spentWei + est.maxWei > capWei) {
      console.error(`stopping: gas cap ${maxGasEth} ETH would be exceeded`);
      process.exit(2);
    }
    console.log(`max_cost_eth ${formatEther(est.maxWei)} (run cap remaining ${formatEther(capWei - spentWei)})`);
    const hash = await wallet.sendTransaction({
      to: account.address,
      value: 0n,
      data,
      gas: est.gas,
      maxFeePerGas: est.price,
      maxPriorityFeePerGas: est.price / 10n || 1n,
    });
    console.log(`sent ${hash}`);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      console.error(`tx ${hash} failed on-chain`);
      process.exit(2);
    }
    const tx = await publicClient.getTransaction({ hash });
    const back = hexToString(tx.input);
    if (back !== anchorMessage(day, rootHash, commitmentsHash)) {
      console.error("on-chain calldata does not match the planned message");
      process.exit(2);
    }
    spentWei += est.maxWei;
    await registerTx(day, hash);
  }
  if (!commitmentsHash) {
    console.error("commitments fingerprint was not anchored in this run");
    process.exit(3);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  });
}