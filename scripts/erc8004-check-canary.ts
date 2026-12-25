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
import { decodeEventLog, type Hex } from "viem";
import { getLogsChunked } from "../src/lib/chain/chunked-logs";
import { SECONDS_PER_DAY } from "../src/lib/chain/block-clock";
import { chainClock } from "../src/lib/chain/chains";
import { ERC8004_ADDRESSES } from "../src/lib/chain/config";
import { NEW_FEEDBACK_EVENT } from "../src/lib/chain/erc8004";
import { getLogScanClient, getPublicClient } from "../src/lib/chain/client";
import { safeFetch } from "../src/lib/net/safe-fetch";
import { isRetryableStatus, retryBackoffMs } from "../src/lib/surface-canary/retry";
import {
  BASE_CHAIN_ID,
  CHAIN_CAIP,
  FEEDBACK_URI_MAX_BYTES,
  SECTION_A_ROWS,
  buildErc8004CanaryReport,
  classifySectionBMismatch,
  evaluateSectionARow,
  evaluateSectionB404,
  formatSummaryLine,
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

async function fetchCheck(agentId: string, client: string, feedbackIndex: string): Promise<FetchOutcome> {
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
      body = null;
    }
    lastStatus = res.status;
    lastBody = body;
    if (isRetryableStatus(res.status) || isRetryableApi(res.status, body)) {
      if (attempt < MAX_RETRIES) {
        await sleep(Math.max(RETRY_WAIT_MS, retryBackoffMs(res.headers, Date.now(), attempt)));
        continue;
      }
      return { kind: "retry_exhausted", status: res.status, body };
    }
    if (body?.verdict === "unreadable" && attempt < MAX_RETRIES) {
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

async function readRecentFeedbackOnce(): Promise<OnChainFeedback[]> {
  const client = getLogScanClient(BASE_CHAIN_ID);
  const tip = await client.getBlockNumber();
  const windowBlocks = chainClock(BASE_CHAIN_ID).blocksIn(SECONDS_PER_DAY, tip);
  const fromBlock = tip > windowBlocks ? tip - windowBlocks : 0n;
  const logs = await getLogsChunked(client, {
    address: ERC8004_ADDRESSES.reputationRegistry,
    event: NEW_FEEDBACK_EVENT,
    fromBlock,
    toBlock: tip,
  });
  const parsed: OnChainFeedback[] = [];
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
      continue;
    }
    const row = logFromArgs(args, log.blockNumber ?? 0n, log.logIndex ?? 0);
    if (row) parsed.push(row);
  }
  parsed.sort((a, b) => {
    if (a.blockNumber !== b.blockNumber) return a.blockNumber > b.blockNumber ? -1 : 1;
    return b.logIndex - a.logIndex;
  });
  return parsed.slice(0, SECTION_B_MAX);
}

async function readRecentFeedback(): Promise<{ records: OnChainFeedback[]; unreadable: boolean }> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const records = await readRecentFeedbackOnce();
      return { records, unreadable: false };
    } catch (err) {
      if (attempt >= MAX_RETRIES) break;
      console.log(
        `  [B] log scan failed (${err instanceof Error ? err.message : "unknown"}), retry in ${RETRY_WAIT_MS / 1000}s`,
      );
      await sleep(RETRY_WAIT_MS);
    }
  }
  return { records: [], unreadable: true };
}

type TxRead = import("../src/lib/surface-canary/erc8004").TxRead;

async function readTx(txHash: string | null, chain: string | null): Promise<TxRead> {
  if (!txHash) return "unreadable";
  const net = (chain ?? CHAIN_CAIP).toLowerCase();
  if (net !== CHAIN_CAIP && net !== "eip155:8453") return "non_base";
  const rpc = getPublicClient(BASE_CHAIN_ID);
  try {
    const receipt = await rpc.getTransactionReceipt({ hash: txHash as Hex });
    return receipt.status === "success" ? "found_success" : "found_failed";
  } catch {
    return "not_found";
  }
}

async function runSectionA() {
  const results = [];
  for (const row of SECTION_A_ROWS) {
    const outcome = await fetchCheck(row.agentId, row.client, row.feedbackIndex);
    results.push(evaluateSectionARow(row, outcome));
    console.log(`  [A] ${row.label}: ${results[results.length - 1]!.tone} — ${results[results.length - 1]!.detail}`);
  }
  return results;
}

async function runSectionB(): Promise<{ rows: SectionBResult[]; note?: "no_records" | "rpc_unreadable"; amountToken: number }> {
  const { records, unreadable } = await readRecentFeedback();
  if (unreadable) {
    console.log("  [B] could not read NewFeedback logs (rpc_unreadable)");
    return { rows: [], note: "rpc_unreadable", amountToken: 0 };
  }
  if (records.length === 0) {
    console.log("  [B] no records in the last 24 hours");
    return { rows: [], note: "no_records", amountToken: 0 };
  }
  const rows: SectionBResult[] = [];
  let amountToken = 0;
  for (const onChain of records) {
    const key = `${onChain.agentId}/${onChain.client}/#${onChain.feedbackIndex}`;
    const outcome = await fetchCheck(onChain.agentId, onChain.client, onChain.feedbackIndex);
    if (outcome.kind === "unreadable") {
      rows.push({ section: "B", key, tone: "warn", detail: outcome.detail, compared: true });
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
      const tone = isRetryableApi(status, body) ? "warn" : "red";
      const row: SectionBResult = { section: "B", key, tone, detail: `HTTP ${status}`, compared: true };
      rows.push(row);
      console.log(`  [B] ${key}: ${tone} — HTTP ${status}`);
      continue;
    }
    const uri = await loadFeedbackUri(onChain.feedbackURI);
    const { txHash, chain } = proofTxFromBody(body);
    const txRead = await readTx(txHash, chain);
    const verdict = classifySectionBMismatch({
      body,
      onChain,
      uri,
      txRead,
      amountTokenTally: { amount: amountToken, token: amountToken },
    });
    if (verdict.bumpAmountToken) amountToken += 1;
    const row: SectionBResult = {
      section: "B",
      key,
      tone: verdict.tone,
      detail: verdict.detail,
      compared: verdict.compared,
      apiVerdict: body.verdict,
    };
    rows.push(row);
    console.log(`  [B] ${key}: ${row.tone} — ${row.detail}`);
  }
  return { rows, amountToken };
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
    amountTokenMismatchCount: b.amountToken,
  });
  const summary = formatSummaryLine(report);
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