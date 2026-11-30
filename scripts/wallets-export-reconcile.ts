#!/usr/bin/env tsx
// ============================================================
// /api/v1/wallets と export.csv・delivery.csv・チェーンを突き合わせる（2026-11-30 A-W4）。読むだけ。
//
//   npx tsx scripts/wallets-export-reconcile.ts [--base https://vet402.com] [--samples 5]
//
// 確かめること（1 つでも外れたら exit 1）:
//   1. /api/v1/wallets に Vet402-Signature があり、公開鍵（/.well-known/vet402-keys.json）で検証が通る
//   2. settled_transactions_without_wallet が 0（export の settled の tx は全部、一覧のどれかの財布が払った）
//   3. network ごとに、一覧の settled_transactions の和 ＝ export.csv の settled の行の tx_hash の数（重複なし）
//   4. delivery.csv（settled の行・payer 列つき）の tx は全部、同じ network の一覧の財布が払っていて、
//      財布ごとの tx の数が一覧の settled_transactions と一致し、tx の集合が export.csv と同じ
//   5. 標本の tx をチェーンで読み、一覧の財布からの送金があること（EVM は ERC-20 Transfer ログの from。
//      EIP-3009 では tx の送り手はファシリテーターなので、tx.from ではなくログを見る）。
//      EVM 以外と RPC の無い網は「読まなかった」と数えて出す（一致にも不一致にも数えない）。
// ============================================================
import { parseVet402SignatureHeader, verifyResponseSignature, type Vet402Jwks } from "../src/lib/signing/response-signature";

type Wallet = { network: string; address: string; settled_transactions: number; first_used_at: string };
type Body = { wallets: Wallet[]; totals: { settled_transactions: number; settled_transactions_without_wallet: number } };

const UA = "vet402-wallets-reconcile/1.0";
const args = process.argv.slice(2);
const arg = (name: string, dflt: string) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const BASE = arg("--base", "https://vet402.com").replace(/\/$/, "");
const SAMPLES = Math.max(0, Number(arg("--samples", "5")) || 0);
/** 試しに回すとき: 一覧の本文をファイルから読む（署名の検査は飛ばし、飛ばしたと出す）。 */
const WALLETS_FILE = arg("--wallets-file", "");

/** 公開 RPC。先の物が答えなければ次を試す（古い tx を返さない RPC がある）。 */
const EVM_RPC: Record<string, string[]> = {
  "eip155:8453": ["https://base-rpc.publicnode.com", "https://mainnet.base.org"],
  "eip155:42161": ["https://arb1.arbitrum.io/rpc"],
  "eip155:42220": ["https://forno.celo.org", "https://rpc.ankr.com/celo"],
  "eip155:43114": ["https://api.avax.network/ext/bc/C/rpc"],
  "eip155:56": ["https://bsc-dataseed.bnbchain.org"],
  "eip155:4217": ["https://rpc.tempo.xyz"],
  "eip155:5042": ["https://rpc.mainnet.arc.io"],
  "eip155:4663": ["https://rpc.mainnet.chain.robinhood.com"],
};
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

async function get(url: string): Promise<Response> {
  const res = await fetch(url, { headers: { "user-agent": UA }, redirect: "follow", signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res;
}

function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split("\n").filter((l) => l !== "");
  const head = splitCsvLine(lines[0]);
  return lines.slice(1).map((l) => {
    const cells = splitCsvLine(l);
    return Object.fromEntries(head.map((h, i) => [h, cells[i] ?? ""]));
  });
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

const norm = (network: string, v: string) => (network.startsWith("eip155:") || /^0x/i.test(v) ? v.toLowerCase() : v);
const unquote = (v: string) => v.replace(/^'/, "");

async function rpc(url: string, method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": UA },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(20_000),
  });
  const j = (await res.json()) as { result?: unknown; error?: unknown };
  if (j.error) throw new Error(JSON.stringify(j.error));
  return j.result;
}

async function main() {
  const failures: string[] = [];
  let text: string;
  let sigHeader: string | null = null;
  if (WALLETS_FILE) {
    const { readFileSync } = await import("node:fs");
    text = readFileSync(WALLETS_FILE, "utf8");
    failures.push("1. signature not checked (--wallets-file)");
  } else {
    const res = await get(`${BASE}/api/v1/wallets`);
    text = await res.text();
    sigHeader = res.headers.get("vet402-signature");
  }
  const body = JSON.parse(text) as Body;
  const parsed = parseVet402SignatureHeader(sigHeader);
  if (!parsed) { if (!WALLETS_FILE) failures.push("1. no Vet402-Signature header"); }
  else {
    const jwks = (await (await get(`${BASE}/.well-known/vet402-keys.json`)).json()) as Vet402Jwks;
    const ok = verifyResponseSignature(sigHeader, "/api/v1/wallets", JSON.parse(text), jwks);
    if (!ok) failures.push("1. signature does not verify");
  }
  console.log(`1. signature: ${parsed ? "present" : "missing"} keyid=${parsed?.keyid ?? "-"}`);

  if (body.totals.settled_transactions_without_wallet !== 0) failures.push(`2. settled_transactions_without_wallet=${body.totals.settled_transactions_without_wallet}`);
  console.log(`2. settled_transactions_without_wallet=${body.totals.settled_transactions_without_wallet}`);

  const oldest = body.wallets.map((w) => w.first_used_at).sort()[0];
  const windowStart = new Date(Date.now() - 366 * 86_400_000).toISOString();
  if (oldest && oldest < windowStart) console.log(`note: the oldest wallet row (${oldest}) is outside export.csv's 366 days; steps 3 and 4 compare only what export returns`);

  const exportRows = parseCsv(await (await get(`${BASE}/api/v1/observatory/export.csv?days=366`)).text());
  const exportTx = new Map<string, Set<string>>();
  for (const r of exportRows) {
    if (r.status !== "settled" || !r.tx_hash) continue;
    const tx = unquote(r.tx_hash);
    const set = exportTx.get(r.network) ?? new Set<string>();
    set.add(tx.toLowerCase());
    exportTx.set(r.network, set);
  }
  const walletTxByNetwork = new Map<string, number>();
  for (const w of body.wallets) walletTxByNetwork.set(w.network, (walletTxByNetwork.get(w.network) ?? 0) + w.settled_transactions);
  const networks = new Set([...exportTx.keys(), ...walletTxByNetwork.keys()]);
  let mismatch3 = 0;
  for (const n of [...networks].sort()) {
    const a = walletTxByNetwork.get(n) ?? 0;
    const b = exportTx.get(n)?.size ?? 0;
    if (a !== b) { mismatch3++; failures.push(`3. ${n}: wallets ${a} vs export ${b}`); }
  }
  const exportTotal = [...exportTx.values()].reduce((s, v) => s + v.size, 0);
  console.log(`3. networks=${networks.size} wallets_settled_tx=${body.totals.settled_transactions} export_settled_tx=${exportTotal} mismatched_networks=${mismatch3}`);

  const deliveryRows = parseCsv(await (await get(`${BASE}/api/v1/observatory/delivery.csv?days=366`)).text());
  const listed = new Map(body.wallets.map((w) => [`${w.network}|${norm(w.network, w.address)}`, w]));
  const perWallet = new Map<string, Set<string>>();
  const deliveryTx = new Map<string, Set<string>>();
  let unlisted = 0;
  const samplesByWallet = new Map<string, string[]>();
  for (const r of deliveryRows) {
    if (!r.tx_hash) continue;
    const tx = unquote(r.tx_hash).toLowerCase();
    const key = `${r.network}|${norm(r.network, unquote(r.payer))}`;
    if (!listed.has(key)) { unlisted++; continue; }
    const s = perWallet.get(key) ?? new Set<string>();
    s.add(tx);
    perWallet.set(key, s);
    const d = deliveryTx.get(r.network) ?? new Set<string>();
    d.add(tx);
    deliveryTx.set(r.network, d);
    const list = samplesByWallet.get(key) ?? [];
    list.push(unquote(r.tx_hash));
    samplesByWallet.set(key, list);
  }
  if (unlisted) failures.push(`4. ${unlisted} delivery.csv tx rows paid by a wallet not in the list`);
  let walletCountMismatch = 0;
  for (const [key, w] of listed) {
    const got = perWallet.get(key)?.size ?? 0;
    if (got !== w.settled_transactions) { walletCountMismatch++; failures.push(`4. ${key}: delivery ${got} vs list ${w.settled_transactions}`); }
  }
  let setMismatch = 0;
  for (const n of networks) {
    const e = exportTx.get(n) ?? new Set<string>();
    const d = deliveryTx.get(n) ?? new Set<string>();
    for (const t of e) if (!d.has(t)) setMismatch++;
    for (const t of d) if (!e.has(t)) setMismatch++;
  }
  if (setMismatch) failures.push(`4. ${setMismatch} tx differ between export.csv and delivery.csv`);
  console.log(`4. delivery_tx_rows_unlisted=${unlisted} wallet_count_mismatches=${walletCountMismatch} tx_set_differences=${setMismatch}`);

  let checked = 0;
  let matched = 0;
  let notRead = 0;
  const notReadBy = new Map<string, number>();
  const skip = (network: string, n: number) => { notRead += n; notReadBy.set(network, (notReadBy.get(network) ?? 0) + n); };
  const misses: string[] = [];
  for (const [key, txs] of samplesByWallet) {
    const [network, address] = key.split("|");
    const url = EVM_RPC[network];
    const picks = pickSpread(txs, SAMPLES);
    if (!url || !network.startsWith("eip155:")) { skip(network, picks.length); continue; }
    for (const tx of picks) {
      try {
        let receipt = null as { logs?: { topics: string[] }[] } | null;
        for (const u of url) {
          try {
            receipt = (await rpc(u, "eth_getTransactionReceipt", [tx])) as typeof receipt;
          } catch {
            receipt = null;
          }
          if (receipt) break;
        }
        if (!receipt) { skip(network, 1); continue; }
        checked++;
        const from = `0x${address.slice(2).padStart(64, "0")}`.toLowerCase();
        const hit = (receipt.logs ?? []).some((l) => l.topics?.[0]?.toLowerCase() === TRANSFER_TOPIC && l.topics?.[1]?.toLowerCase() === from);
        if (hit) matched++;
        else misses.push(`${network} ${tx}`);
      } catch {
        skip(network, 1);
      }
    }
  }
  if (misses.length) failures.push(`5. ${misses.length} sampled tx without a transfer from the listed wallet: ${misses.slice(0, 5).join(", ")}`);
  console.log(`5. chain_samples_checked=${checked} matched=${matched} not_read=${notRead}${notReadBy.size ? ` (${[...notReadBy].map(([n, c]) => `${n}:${c}`).join(" ")})` : ""}`);

  if (failures.length) {
    console.log(`FAIL ${failures.length}`);
    for (const f of failures) console.log(`  ${f}`);
    process.exit(1);
  }
  console.log(`OK wallets=${body.wallets.length} mismatches=0`);
}

/** 先頭・末尾・間から均等に取る（古い財布の最初の tx と最新の tx の両方を見る）。 */
function pickSpread<T>(xs: readonly T[], n: number): T[] {
  if (xs.length <= n) return [...xs];
  if (n <= 1) return n === 1 ? [xs[xs.length - 1]] : [];
  return Array.from({ length: n }, (_, i) => xs[Math.round((i * (xs.length - 1)) / (n - 1))]);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
