#!/usr/bin/env tsx
// ============================================================
// ERC-8004 check canary — daily cross-check of GET /api/v1/erc8004/check
// against Base Reputation Registry logs and feedbackURI bytes (no erc8004-check import).
//
//   npx tsx scripts/erc8004-check-canary.ts [--out report.json]
//
// Read-only, no keys. At most one production request every 3 seconds (under 30/min).
// Green exit 0, red exit 1. Last line: ✔/✖ erc8004-check-canary: compared … warnings … reds …
// ============================================================
import { writeFileSync } from "node:fs";
import { createPublicClient, decodeEventLog, http, TransactionReceiptNotFoundError, type Hex } from "viem";
import { base } from "viem/chains";
import { ERC8004_ADDRESSES } from "../src/lib/chain/config";
import { NEW_FEEDBACK_EVENT } from "../src/lib/chain/erc8004";
import { safeFetch } from "../src/lib/net/safe-fetch";
import { isRetryableStatus } from "../src/lib/surface-canary/retry";
import {
  CHAIN_CAIP,
  FEEDBACK_URI_MAX_BYTES,
  SECTION_A_ROWS,
  buildErc8004CanaryReport,
  classifySectionB,
  evaluateSectionARow,
  evaluateSectionB404,
  formatSummaryLine,
  isBaseChainName,
  isRetryableApi,
  type ApiCheckBody,
  type FetchOutcome,
  type OnChainFeedback,
  type SectionBResult,
  type UriBytes,
  parseDataFeedbackUri,
  proofTxFromBody,
} from "../src/lib/surface-canary/erc8004";

const BASE = (process.env.VET402_BASE_URL ?? "https://vet402.com").replace(/\/$/, "");
const UA = "vet402-erc8004-check-canary";
const MIN_GAP_MS = 3_100;
const API_TIMEOUT_MS = 45_000;
const URI_TIMEOUT_MS = 10_000;
const MAX_RETRIES = 3;
const RETRY_WAIT_MS = 20_000;
const SECTION_B_MAX = 40;
/** job の時間切れ（30 分）より前に自分で止まり、答えの無かった分を「読めなかった」と書いて終わる。 */
const DEADLINE_AT = Date.now() + 20 * 60_000;
const pastDeadline = () => Date.now() >= DEADLINE_AT;
const DAY_SEC = 86_400;
/** NewFeedback を1万ブロックずつ返す、鍵の要らない公開 RPC（2026-12-25 に測った。mainnet.base.org は 429、drpc は 100 ブロックまで）。 */
const RPC_URL = process.env.ERC8004_CANARY_RPC_URL ?? "https://base-rpc.publicnode.com";
const LOG_RANGE = 10_000n;
/** Base は 2026-11-05 から 0.2 秒ごと。始まりの当て推量にだけ使い、境目は下でブロックの時刻に合わせる。 */
const FIRST_GUESS_BLOCKS_PER_DAY = 432_000n;
const rpc = createPublicClient({ chain: base, transport: http(RPC_URL, { retryCount: 1, retryDelay: 1_000, timeout: 15_000 }) });

const argOf = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const OUT = argOf("--out");

let lastFetchAt = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function pacedFetch(url: string, init?: RequestInit): Promise<Response> {
  const wait = lastFetchAt + MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastFetchAt = Date.now();
  const headers = new Headers(init?.headers);
  headers.set("user-agent", UA);
  return fetch(url, {
    ...init,
    headers,
    redirect: "follow",
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
}

async function readCappedBody(res: Response, cap: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      throw new Error("too_large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

async function fetchHttpsFeedbackUri(uri: string): Promise<UriBytes> {
  try {
    const res = await safeFetch(uri, { signal: AbortSignal.timeout(URI_TIMEOUT_MS) }, { httpsOnly: true, maxRedirects: 0 });
    if (res.status >= 300 && res.status < 400) return { contentBytes: null, gzipPayloadBytes: null, json: null, unreadable: true };
    if (!res.ok) return { contentBytes: null, gzipPayloadBytes: null, json: null, unreadable: true };
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > FEEDBACK_URI_MAX_BYTES) return { contentBytes: null, gzipPayloadBytes: null, json: null, unreadable: true };
    const raw = await readCappedBody(res, FEEDBACK_URI_MAX_BYTES);
    const text = new TextDecoder().decode(raw);
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { contentBytes: raw, gzipPayloadBytes: null, json, unreadable: false };
  } catch {
    return { contentBytes: null, gzipPayloadBytes: null, json: null, unreadable: true };
  }
}

async function loadFeedbackUri(uri: string): Promise<UriBytes> {
  const trimmed = uri.trim();
  if (!trimmed) return { contentBytes: null, gzipPayloadBytes: null, json: null, unreadable: true };
  if (trimmed.toLowerCase().startsWith("data:")) return parseDataFeedbackUri(trimmed);
  if (trimmed.toLowerCase().startsWith("ipfs://")) {
    const path = trimmed.slice("ipfs://".length).replace(/^ipfs\//, "");
    return fetchHttpsFeedbackUri(`https://cloudflare-ipfs.com/ipfs/${path}`);
  }
  if (trimmed.toLowerCase().startsWith("https:")) return fetchHttpsFeedbackUri(trimmed);
  return { contentBytes: null, gzipPayloadBytes: null, json: null, unreadable: true };
}

/** retryUnreadable: 決まった記録（A）だけ。B で読み直すと 40 件で job の時間を使い切る（読めない答えは本番側にも控えがある）。 */
async function fetchCheck(agentId: string, client: string, feedbackIndex: string, retryUnreadable: boolean): Promise<FetchOutcome> {
  const params = new URLSearchParams({
    chain: CHAIN_CAIP,
    agentId,
    client,
    feedbackIndex,
  });
  const url = `${BASE}/api/v1/erc8004/check?${params.toString()}`;
  let lastStatus = 0;
  let lastBody: ApiCheckBody | null = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (pastDeadline()) return { kind: "unreadable", detail: "not asked: past the 20-minute deadline" };
    let res: Response;
    try {
      res = await pacedFetch(url);
    } catch (e) {
      if (attempt >= MAX_RETRIES) return { kind: "unreadable", detail: e instanceof Error ? e.message : "fetch failed" };
      await sleep(RETRY_WAIT_MS);
      continue;
    }
    let body: ApiCheckBody | null = null;
    try {
      body = (await res.json()) as ApiCheckBody;
    } catch {
      // 答えの形をしていない（エラー頁など）。判定の誤りとは数えない。
      if (res.status < 400) return { kind: "unreadable", detail: `HTTP ${res.status} without JSON` };
      body = null;
    }
    lastStatus = res.status;
    lastBody = body;
    if (isRetryableStatus(res.status) || isRetryableApi(res.status)) {
      if (attempt < MAX_RETRIES) {
        await sleep(RETRY_WAIT_MS);
        continue;
      }
      return { kind: "retry_exhausted", status: res.status, body };
    }
    if (retryUnreadable && body?.verdict === "unreadable" && attempt < MAX_RETRIES) {
      await sleep(RETRY_WAIT_MS);
      continue;
    }
    return { kind: "ok", status: res.status, body: body ?? {} };
  }
  return { kind: "retry_exhausted", status: lastStatus, body: lastBody };
}

function logFromArgs(args: Record<string, unknown>, blockNumber: bigint, logIndex: number): OnChainFeedback | null {
  const agentId = args.agentId != null ? String(args.agentId) : "";
  const client = args.clientAddress != null ? String(args.clientAddress) : "";
  const feedbackIndex = args.feedbackIndex != null ? String(args.feedbackIndex) : "";
  const feedbackURI = args.feedbackURI != null ? String(args.feedbackURI) : "";
  const feedbackHash = args.feedbackHash != null ? String(args.feedbackHash) : "";
  if (!agentId || !client || !feedbackIndex) return null;
  return {
    agentId,
    client,
    feedbackIndex,
    feedbackURI,
    feedbackHash,
    blockNumber,
    logIndex,
  };
}

/** 24 時間前のブロック。数えた数でなく、ブロックの時刻で合わせる（前後 5 分）。合わなければ投げる。 */
async function blockADayAgo(): Promise<{ from: bigint; tip: bigint }> {
  const head = await rpc.getBlock();
  const target = Number(head.timestamp) - DAY_SEC;
  let back = FIRST_GUESS_BLOCKS_PER_DAY;
  for (let i = 0; i < 8; i++) {
    if (pastDeadline()) throw new Error("past the 20-minute deadline");
    const at = await rpc.getBlock({ blockNumber: head.number - back });
    const age = Number(head.timestamp) - Number(at.timestamp);
    if (Math.abs(Number(at.timestamp) - target) <= 300) return { from: head.number - back, tip: head.number };
    if (age <= 0) break;
    back = BigInt(Math.max(1, Math.round((Number(back) * DAY_SEC) / age)));
  }
  throw new Error("could not place the 24-hour boundary");
}

type RecentFeedback = { records: OnChainFeedback[]; undecoded: number };

async function readRecentFeedbackOnce(): Promise<RecentFeedback> {
  const { from, tip } = await blockADayAgo();
  const logs = [];
  for (let start = from; start <= tip; start += LOG_RANGE) {
    if (pastDeadline()) throw new Error("past the 20-minute deadline");
    const end = start + LOG_RANGE - 1n < tip ? start + LOG_RANGE - 1n : tip;
    logs.push(...(await rpc.getLogs({ address: ERC8004_ADDRESSES.reputationRegistry, event: NEW_FEEDBACK_EVENT, fromBlock: start, toBlock: end })));
  }
  console.log(`  [B] ${logs.length} NewFeedback logs in blocks ${from}-${tip}`);
  const parsed: OnChainFeedback[] = [];
  let undecoded = 0; // 形の違う1件で、残りの全部を捨てない
  for (const log of logs) {
    let args: Record<string, unknown> = {};
    try {
      const decoded = decodeEventLog({
        abi: [NEW_FEEDBACK_EVENT],
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
      });
      args = decoded.args as Record<string, unknown>;
    } catch {
      undecoded++;
      continue;
    }
    const row = logFromArgs(args, log.blockNumber ?? 0n, log.logIndex ?? 0);
    if (row) parsed.push(row);
    else undecoded++;
  }
  parsed.sort((a, b) => {
    if (a.blockNumber !== b.blockNumber) return a.blockNumber > b.blockNumber ? -1 : 1;
    return b.logIndex - a.logIndex;
  });
  return { records: parsed.slice(0, SECTION_B_MAX), undecoded };
}

async function readRecentFeedback(): Promise<RecentFeedback & { unreadable: boolean }> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return { ...(await readRecentFeedbackOnce()), unreadable: false };
    } catch (err) {
      if (attempt >= MAX_RETRIES || pastDeadline()) break;
      console.log(
        `  [B] log scan failed (${err instanceof Error ? err.message : "unknown"}), retry in ${RETRY_WAIT_MS / 1000}s`,
      );
      await sleep(RETRY_WAIT_MS);
    }
  }
  return { records: [], undecoded: 0, unreadable: true };
}

type TxRead = import("../src/lib/surface-canary/erc8004").TxRead;

async function readTx(txHash: string | null, chain: string | null): Promise<TxRead> {
  if (!txHash) return "unreadable";
  if (!isBaseChainName(chain)) return "non_base";
  try {
    const receipt = await rpc.getTransactionReceipt({ hash: txHash as Hex });
    return receipt.status === "success" ? "found_success" : "found_failed";
  } catch (err) {
    // 「無い」と「読めなかった」を混ぜない。
    return err instanceof TransactionReceiptNotFoundError ? "not_found" : "unreadable";
  }
}

async function runSectionA() {
  const results = [];
  for (const row of SECTION_A_ROWS) {
    const outcome = await fetchCheck(row.agentId, row.client, row.feedbackIndex, true);
    results.push(evaluateSectionARow(row, outcome));
    console.log(`  [A] ${row.label}: ${results[results.length - 1]!.tone} — ${results[results.length - 1]!.detail}`);
  }
  return results;
}

async function runSectionB(): Promise<{ rows: SectionBResult[]; note?: "no_records" | "rpc_unreadable"; valueMismatches: number }> {
  const { records, undecoded, unreadable } = await readRecentFeedback();
  if (unreadable) {
    console.log("  [B] could not read NewFeedback logs (rpc_unreadable)");
    return { rows: [], note: "rpc_unreadable", valueMismatches: 0 };
  }
  if (records.length === 0 && undecoded === 0) {
    console.log("  [B] no records in the last 24 hours");
    return { rows: [], note: "no_records", valueMismatches: 0 };
  }
  const rows: SectionBResult[] = [];
  let valueMismatches = 0;
  for (let i = 0; i < undecoded; i++) {
    rows.push({ section: "B", key: `undecoded log ${i + 1}`, tone: "warn", detail: "a NewFeedback log could not be decoded", compared: true, unread: true });
  }
  for (const onChain of records) {
    const key = `${onChain.agentId}/${onChain.client}/#${onChain.feedbackIndex}`;
    const outcome = await fetchCheck(onChain.agentId, onChain.client, onChain.feedbackIndex, false);
    if (outcome.kind === "unreadable") {
      rows.push({ section: "B", key, tone: "warn", detail: outcome.detail, compared: true, unread: true });
      console.log(`  [B] ${key}: warn — ${outcome.detail}`);
      continue;
    }
    if (outcome.kind === "retry_exhausted") {
      rows.push({
        section: "B",
        key,
        tone: "warn",
        detail: `retry exhausted HTTP ${outcome.status}`,
        compared: true,
        unread: true,
        apiVerdict: outcome.body?.verdict,
      });
      console.log(`  [B] ${key}: warn — retry exhausted`);
      continue;
    }
    const { status, body } = outcome;
    if (status === 404) {
      const ev = evaluateSectionB404(true);
      rows.push({ ...ev, key });
      console.log(`  [B] ${key}: ${ev.tone} — ${ev.detail}`);
      continue;
    }
    if (status !== 200) {
      // 5xx は「答えられなかった」。誤った答えではないので、半分を超えた日だけ赤になる。
      const tone = status >= 500 ? "warn" : "red";
      const row: SectionBResult = { section: "B", key, tone, detail: `HTTP ${status}`, compared: true, unread: tone === "warn" };
      rows.push(row);
      console.log(`  [B] ${key}: ${tone} — HTTP ${status}`);
      continue;
    }
    const uri = await loadFeedbackUri(onChain.feedbackURI);
    const { txHash, chain } = proofTxFromBody(body);
    const txRead = await readTx(txHash, chain);
    const verdict = classifySectionB({ body, onChain, uri, txRead });
    if (verdict.valueMismatch) valueMismatches += 1;
    const row: SectionBResult = {
      section: "B",
      key,
      tone: verdict.tone,
      detail: verdict.detail,
      compared: verdict.compared,
      unread: verdict.unread,
      apiVerdict: body.verdict,
    };
    rows.push(row);
    console.log(`  [B] ${key}: ${row.tone} — ${row.detail}`);
  }
  return { rows, valueMismatches };
}

async function main(): Promise<number> {
  console.log("erc8004-check-canary: section A (fixed rows)");
  const sectionA = await runSectionA();
  console.log("erc8004-check-canary: section B (last 24h, up to 40)");
  const b = await runSectionB();
  const report = buildErc8004CanaryReport({
    sectionA,
    sectionB: b.rows,
    sectionBNote: b.note,
    valueMismatchCount: b.valueMismatches,
  });
  const summary = formatSummaryLine(report);
  for (const why of report.failReasons) console.log(`  why: ${why}`);
  console.log(summary);
  if (OUT) {
    writeFileSync(
      OUT,
      `${JSON.stringify(
        {
          ...report,
          summary,
          as_of: new Date().toISOString(),
          base: BASE,
        },
        (_k, v) => (typeof v === "bigint" ? v.toString() : v),
        2,
      )}\n`,
    );
  }
  return report.ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    console.log("✖ erc8004-check-canary: crashed before a summary");
    process.exit(1);
  },
);