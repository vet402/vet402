#!/usr/bin/env node
/**
 * Etch sealed ledger day roots on Base mainnet (self-directed 0-value txs; calldata carries the root).
 * Broadcast runs off Vercel. POST /api/v1/observatory/anchors/tx registers the tx after confirmation.
 * Since 2026-12-07 the calldata also carries the /commitments fingerprint (sha256 of the canonical JSON):
 * vet402-anchor:v1:<day>:<root>:commitments:<sha256>. If that fingerprint cannot be read, the root is
 * still anchored without it and the run exits 3 so the daily wrapper raises an alert.
 * If registering the mined tx still fails after retries, it prints `unregistered <day> <tx>` and exits 4.
 * Since 2026-12-09 each run first looks on Base for anchors this wallet already sent for a sealed day that
 * /anchors still lists without anchoredTx (a run that exited 4, or stopped between sending and registering),
 * and registers them instead of sending a second anchor. That step only reads the chain; it signs nothing.
 * If such a found anchor cannot be registered, the run anchors no new day and exits 4 (planAnchorRun).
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
const ANCHOR_MESSAGE_RE = /^vet402-anchor:v1:(\d{4}-\d{2}-\d{2}):([0-9a-f]{64})(?::commitments:([0-9a-f]{64}))?$/;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
/** 日次 root を刻んでいた前の財布（登録済みの刻印がこの送り主のとき、現行の財布は nonce 0 から探す）。 */
const LEGACY_COMMITMENTS_ANCHOR_SIGNER = "0xd9dEe7E9382a73b365845CC8A989DF26b2386354";
/** How many of the wallet's newest nonces to look back at when /anchors names no anchoredTx at all. */
const RECOVER_MAX_SCAN = 16;
/**
 * 2026-12-09 (audit 2, F8): with a registered anchor to start from, every nonce after it is read, however many.
 * Above this many the scan stops with an error (no new anchor this run) instead of reading the chain for minutes.
 */
export const RECOVER_MAX_SINCE_REGISTERED = 512;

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

async function anchorRows() {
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
  return Array.isArray(body.anchors) ? body.anchors : [];
}

/** Sealed days without anchoredTx, oldest first. */
export function pendingOf(rows) {
  return rows
    .filter((r) => r && r.rootHash && r.anchoredTx == null)
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

/**
 * 2026-12-09（監査 2 回目 F8）: 登録の抜けを探し始める nonce と、二分探索の下限のブロック。
 *   起点: 一番古い未登録の封印日より前の日で、/anchors が tx を載せている最新の日の tx（この財布が送ったもの）。
 *         刻印は古い日から刻むので、未登録の日の刻印はその tx より後の nonce にある。最新の登録済みの日を起点にすると、
 *         古い日の刻印が未登録のまま新しい日が登録されたとき、その間を飛ばす。
 *   起点があれば、その nonce の次から今の nonce − 1 まで全部を辿る（間が RECOVER_MAX_SCAN 本を超えても削らない。
 *   前は「最新の maxScan 本」と比べて大きい方を取り、17 本以上空くと古い側を見落とした）。間が maxSinceRegistered を
 *   超えるときは読まずに止める（例外。呼び手は刻まずに exit 2）。
 *   起点が無ければ（登録済みの日が無い・この財布の tx でない）最新の maxScan 本。
 */
export async function recoverScanStart({
  client,
  signer,
  rows,
  nonceNow,
  maxScan = RECOVER_MAX_SCAN,
  maxSinceRegistered = RECOVER_MAX_SINCE_REGISTERED,
  walletFromNonce = 0,
  legacySigners = [LEGACY_COMMITMENTS_ANCHOR_SIGNER],
}) {
  const sig = signer.toLowerCase();
  const pendingDays = pendingOf(rows).map((r) => r.day);
  const firstPending = pendingDays[0] ?? null;
  const ref = rows
    .filter((r) => r && typeof r.anchoredTx === "string" && r.anchoredTx !== "" && (firstPending === null || r.day < firstPending))
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))[0];
  if (ref) {
    const t = await client.getTransaction({ hash: ref.anchoredTx });
    if (t && t.blockNumber != null) {
      const from = String(t.from).toLowerCase();
      if (from === sig) {
        const fromNonce = Number(t.nonce) + 1;
        if (nonceNow - fromNonce > maxSinceRegistered) {
          throw new Error(`${nonceNow - fromNonce} transactions since the last registered anchor (${ref.day}); more than ${maxSinceRegistered}, not scanning`);
        }
        return { fromNonce, lo: BigInt(t.blockNumber) };
      }
      if (legacySigners.some((a) => a.toLowerCase() === from)) {
        const fromNonce = walletFromNonce;
        if (nonceNow - fromNonce > maxSinceRegistered) {
          throw new Error(`${nonceNow - fromNonce} transactions since the last registered anchor (${ref.day}); more than ${maxSinceRegistered}, not scanning`);
        }
        return { fromNonce, lo: 0n };
      }
    }
  }
  return { fromNonce: Math.max(0, nonceNow - maxScan), lo: 0n };
}

/**
 * 2026-12-09: 刻んだのに登録されていない日を Base から探す（読むだけ・署名しない）。
 * /anchors で anchoredTx が空の封印日について、刻む財布が送った tx を nonce で辿り、その日・その root の成功した刻印
 * （自分宛て・value 0・calldata が vet402-anchor:v1:<day>:<root>・receipt が success）を返す。nonce の tx は、財布の nonce が
 * k を超える最初のブロックを二分探索して見つける（cli/verify-proof.ts と同じ読み方）。同じ日の刻印が 2 本あれば先の 1 本。
 * 辿る範囲は recoverScanStart が決める。
 * client: viem の public client と同じ形（getTransactionCount・getBlockNumber・getBlock・getTransaction・getTransactionReceipt）。
 */
export async function findUnregisteredAnchors({ client, signer, rows, maxScan = RECOVER_MAX_SCAN, maxSinceRegistered = RECOVER_MAX_SINCE_REGISTERED }) {
  const pending = new Map(pendingOf(rows).map((r) => [r.day, String(r.rootHash).toLowerCase()]));
  if (pending.size === 0) return [];
  const sig = signer.toLowerCase();
  const nonceNow = Number(await client.getTransactionCount({ address: signer, blockTag: "latest" }));
  const { fromNonce, lo } = await recoverScanStart({ client, signer, rows, nonceNow, maxScan, maxSinceRegistered });
  if (fromNonce >= nonceNow) return [];
  const head = BigInt(await client.getBlockNumber());
  const found = [];
  let floor = lo;
  for (let k = fromNonce; k < nonceNow && pending.size > 0; k += 1) {
    let a = floor;
    let b = head;
    while (a < b) {
      const mid = (a + b) / 2n;
      const c = Number(await client.getTransactionCount({ address: signer, blockNumber: mid }));
      if (c > k) b = mid;
      else a = mid + 1n;
    }
    const block = await client.getBlock({ blockNumber: a, includeTransactions: true });
    const tx = (block?.transactions ?? []).find(
      (t) => typeof t === "object" && t !== null && String(t.from).toLowerCase() === sig && Number(t.nonce) === k,
    );
    if (!tx) continue;
    floor = a;
    if (String(tx.to ?? "").toLowerCase() !== sig || BigInt(tx.value ?? 0n) !== 0n) continue;
    let message = "";
    try {
      message = hexToString(tx.input);
    } catch {
      continue;
    }
    const m = ANCHOR_MESSAGE_RE.exec(message);
    if (!m || pending.get(m[1]) !== m[2]) continue;
    const rc = await client.getTransactionReceipt({ hash: tx.hash });
    if (!rc || rc.status !== "success") continue;
    found.push({ day: m[1], txHash: tx.hash, nonce: k });
    pending.delete(m[1]);
  }
  return found;
}

/** /anchors が今その日に載せている tx（読めなければ null）。409 のときに、登録済みの tx が自分の tx かを確かめる。 */
export async function readRegisteredTx(day, opts = {}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.apiBase ?? apiBase;
  try {
    const res = await fetchImpl(`${base}/api/v1/observatory/anchors?days=366&from=${day}&fresh=${Date.now()}`, {
      cache: "no-store",
      headers: { "cache-control": "no-cache" },
    });
    if (!res.ok) return null;
    const body = await res.json();
    const row = (Array.isArray(body?.anchors) ? body.anchors : []).find((r) => r && r.day === day);
    return row && typeof row.anchoredTx === "string" && row.anchoredTx !== "" ? row.anchoredTx : null;
  } catch {
    return null;
  }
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
        // 2026-12-09: 409 は「その日に tx が登録済み」。登録済みの tx が自分の tx とは限らないので読み直して出し分ける。
        const current = await readRegisteredTx(day, { fetchImpl, apiBase: base });
        if (current !== null && current.toLowerCase() === String(txHash).toLowerCase()) {
          console.log(`registered ${day} → ${txHash} (already registered: ${body.error ?? "409"})`);
        } else if (current !== null) {
          console.log(`already registered ${day} → ${current} (another tx; this tx ${txHash} is not the registered one: ${body.error ?? "409"})`);
        } else {
          console.log(`already registered ${day} → unknown tx (${body.error ?? "409"}; /anchors could not be read to compare with ${txHash})`);
        }
        return true;
      }
      error = body.error ?? res.statusText ?? "";
    } catch (e) {
      error = redactUrls(e);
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

/**
 * 2026-12-09（監査 2 回目 F3・F4）: 登録の抜けを拾った後に、この実行で刻む日を決める（純関数）。
 *   - 拾い直した日（recoveredDays）は刻む対象から外す（同じ日を 2 本刻まない）。
 *   - 拾い直した刻印の登録に失敗した（recoverFailed）ときは、新しく刻まずに exit 4（登録の抜けを先に直す。
 *     刻み続けると未登録の刻印が増え、受領証の検証 CLI が説明できない tx が増える）。
 *   - 刻む日は古い順に maxN 日まで（1 日以上）。
 * 返り値: { kind: "exit", code: 4 } | { kind: "none" } | { kind: "anchor", rows }
 */
export function planAnchorRun({ rows, recoveredDays, recoverFailed, maxN }) {
  if (recoverFailed) return { kind: "exit", code: 4 };
  const left = pendingOf(rows).filter((r) => !recoveredDays.has(r.day));
  if (left.length === 0) return { kind: "none" };
  return { kind: "anchor", rows: left.slice(0, Math.max(1, Number.isFinite(maxN) ? maxN : 1)) };
}

async function main() {
  const rows = await anchorRows();
  if (pendingOf(rows).length === 0) {
    console.log("no sealed days with empty anchoredTx");
    return;
  }
  const key = loadKey();
  const publicClient = createPublicClient({ chain: base, transport: http(rpcUrl) });
  // 2026-12-09: 刻んだのに登録されていない日を先に登録する（刻み直さない・チェーンを読むだけ）。
  const signer = key ? privateKeyToAccount(key).address : (process.env.ANCHOR_BASE_SIGNER ?? "").trim();
  const recoveredDays = new Set();
  let recoverFailed = false;
  if (ADDRESS_RE.test(signer)) {
    let found;
    try {
      found = await findUnregisteredAnchors({ client: publicClient, signer, rows });
    } catch (e) {
      // 読めないまま刻むと、同じ日を 2 本刻むことがある。刻まずに止める（次の実行で読み直す）。
      console.error(`unregistered anchor scan failed, not anchoring this run: ${redactUrls(e)}`);
      process.exit(2);
    }
    for (const f of found) {
      recoveredDays.add(f.day);
      console.log(`found unregistered anchor ${f.day} ${f.txHash} (nonce ${f.nonce})`);
      if (dryRun) {
        console.log(`would register ${f.day} → ${f.txHash}`);
        continue;
      }
      if (!postSecret || !(await registerTxWithRetry(f.day, f.txHash))) {
        console.log(`unregistered ${f.day} ${f.txHash}`);
        recoverFailed = true;
      }
    }
  } else {
    console.log("unregistered anchor scan skipped: set ANCHOR_BASE_SIGNER for a dry run");
  }
  const plan = planAnchorRun({ rows, recoveredDays, recoverFailed, maxN });
  if (plan.kind === "exit") {
    console.error("a found anchor could not be registered: not anchoring new days this run");
    process.exit(plan.code);
  }
  if (plan.kind === "none") {
    console.log("no sealed days left to anchor after registering found anchors");
    return;
  }
  const pending = plan.rows;
  const commitmentsHash = await readCommitmentsHash();
  if (commitmentsHash) console.log(`commitments ${commitmentsHash}`);
  else console.error("commitments fingerprint unavailable: anchoring the root without it");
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
          console.log(`gas_estimate skipped: ${redactUrls(e)}`);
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

/**
 * 2026-12-09 監査 4 回目: viem の誤りの本文には RPC の URL（鍵入りの RPC では鍵）が入る。出す前に URL を伏せる。
 * @param {unknown} e
 */
export function redactUrls(e) {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/\b(?:https?|wss?):\/\/[^\s"'<>)]+/gi, "<url>");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(redactUrls(e));
    process.exit(2);
  });
}