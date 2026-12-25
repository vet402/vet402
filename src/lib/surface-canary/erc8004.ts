// ============================================================
// ERC-8004 check canary — pure comparison (no fetch, no erc8004-check import).
//
// Compares production GET /api/v1/erc8004/check JSON with chain facts the script
// read separately. Section A: fixed registry rows. Section B: recent NewFeedback.
// ============================================================
import { gunzipSync } from "node:zlib";
import { keccak256, type Hex } from "viem";

export const FEEDBACK_URI_MAX_BYTES = 256 * 1024;
export const CHAIN_CAIP = "eip155:8453";
export const BASE_CHAIN_ID = 8453;

export type KnownVerdict =
  | "verified"
  | "verified_payment_unlinked_client"
  | "payment_recipient_unverified"
  | "mismatch"
  | "no_proof"
  | "unreadable";

export type MismatchReason = "feedback_hash" | "tx_not_found" | "tx_failed" | "recipient" | "amount" | "token";

export type SectionAExpect =
  | { kind: "verdict"; verdict: KnownVerdict }
  | { kind: "http404"; error: "feedback_not_found" };

export type SectionARow = {
  agentId: string;
  client: string;
  feedbackIndex: string;
  expect: SectionAExpect;
  label: string;
};

/** Design table A (Base, feedbackIndex 1 unless noted). */
export const SECTION_A_ROWS: readonly SectionARow[] = [
  {
    agentId: "88292",
    client: "0x7722DfAE6bbed2Fd02Dc07455c2f5BF14bE25E4a",
    feedbackIndex: "1",
    expect: { kind: "verdict", verdict: "verified" },
    label: "88292 verified",
  },
  {
    agentId: "98109",
    client: "0x7722DfAE6bbed2Fd02Dc07455c2f5BF14bE25E4a",
    feedbackIndex: "1",
    expect: { kind: "verdict", verdict: "verified" },
    label: "98109 verified",
  },
  {
    agentId: "94639",
    client: "0x9B59aBF3dc92E7f60A6eeB7c1dEDC6dEB0bB4E51",
    feedbackIndex: "1",
    expect: { kind: "verdict", verdict: "verified" },
    label: "94639 client9 verified",
  },
  {
    agentId: "94639",
    client: "0x2180A4d582B0551c596830320139adb163bd271a",
    feedbackIndex: "1",
    expect: { kind: "verdict", verdict: "verified_payment_unlinked_client" },
    label: "94639 unlinked 2180",
  },
  {
    agentId: "94639",
    client: "0x7722DfAE6bbed2Fd02Dc07455c2f5BF14bE25E4a",
    feedbackIndex: "1",
    expect: { kind: "verdict", verdict: "verified_payment_unlinked_client" },
    label: "94639 unlinked 7722",
  },
  {
    agentId: "57008",
    client: "0x7722DfAE6bbed2Fd02Dc07455c2f5BF14bE25E4a",
    feedbackIndex: "1",
    expect: { kind: "verdict", verdict: "verified_payment_unlinked_client" },
    label: "57008 unlinked",
  },
  {
    agentId: "1",
    client: "0x397558E5D63a894934362E5c3C33Ab5d0170c228",
    feedbackIndex: "1",
    expect: { kind: "verdict", verdict: "no_proof" },
    label: "agent1 no_proof",
  },
  {
    agentId: "94639",
    client: "0xabf4fabd7c416fb67202e5f9002389fc75e2a9d0",
    feedbackIndex: "1",
    expect: { kind: "http404", error: "feedback_not_found" },
    label: "94639 missing client 404",
  },
] as const;

export type ApiCheckBody = {
  verdict?: string;
  reasons?: string[];
  unreadable_reason?: string;
  no_proof_reason?: string;
  proofOfPayment?: Record<string, unknown> | null;
  feedback?: { feedbackURI?: string; feedbackHash?: string };
  error?: string;
};

export type FetchOutcome =
  | { kind: "ok"; status: number; body: ApiCheckBody }
  | { kind: "retry_exhausted"; status: number; body: ApiCheckBody | null }
  | { kind: "unreadable"; detail: string };

export type RowTone = "pass" | "warn" | "red";

export type SectionAResult = {
  section: "A";
  row: SectionARow;
  tone: RowTone;
  detail: string;
  compared: boolean;
};

export type OnChainFeedback = {
  agentId: string;
  client: string;
  feedbackIndex: string;
  feedbackURI: string;
  feedbackHash: string;
  blockNumber: bigint;
  logIndex: number;
};

export type UriBytes = {
  contentBytes: Uint8Array | null;
  gzipPayloadBytes: Uint8Array | null;
  json: unknown | null;
  unreadable: boolean;
};

export type TxRead = "found_success" | "found_failed" | "not_found" | "non_base" | "unreadable";

export type SectionBResult = {
  section: "B";
  key: string;
  tone: RowTone;
  detail: string;
  compared: boolean;
  apiVerdict?: string;
};

export type Erc8004CanaryReport = {
  ok: boolean;
  compared: number;
  warnings: number;
  reds: number;
  sectionA: SectionAResult[];
  sectionB: SectionBResult[];
  sectionBNote?: "no_records" | "rpc_unreadable";
  failReasons: string[];
};

const ZERO_HASH_RE = /^0x0+$/i;

export function isZeroFeedbackHash(hash: string): boolean {
  const t = hash.trim().toLowerCase();
  return t.length === 66 && ZERO_HASH_RE.test(t);
}

export function feedbackUriOnChainData(feedbackUri: string): boolean {
  return feedbackUri.trim().toLowerCase().startsWith("data:");
}

export function hashFeedbackBytes(bytes: Uint8Array): Hex {
  return keccak256(bytes);
}

export function hashMatchesFeedbackHash(
  recordedHash: string,
  contentBytes: Uint8Array,
  gzipRawBytes: Uint8Array | null,
): boolean {
  const want = recordedHash.trim().toLowerCase();
  const candidates: Uint8Array[] = [contentBytes];
  if (gzipRawBytes && gzipRawBytes.length > 0) candidates.push(gzipRawBytes);
  for (const bytes of candidates) {
    if (keccak256(bytes).toLowerCase() === want) return true;
  }
  return false;
}

export function decodeDataUri(uri: string): { bytes: Uint8Array; meta: string } {
  const comma = uri.indexOf(",");
  if (comma < 0) throw new Error("invalid_data_uri");
  const meta = uri.slice(5, comma);
  const payload = uri.slice(comma + 1);
  const maxChars = meta.includes(";base64") ? Math.ceil((FEEDBACK_URI_MAX_BYTES * 4) / 3) + 4 : FEEDBACK_URI_MAX_BYTES * 3;
  if (payload.length > maxChars) throw new Error("too_large");
  const bytes = meta.includes(";base64")
    ? new Uint8Array(Buffer.from(payload, "base64"))
    : new Uint8Array(Buffer.from(decodeURIComponent(payload), "utf8"));
  if (bytes.byteLength > FEEDBACK_URI_MAX_BYTES) throw new Error("too_large");
  return { bytes, meta };
}

export function openDataUriBytes(bytes: Uint8Array, meta: string): { bodyBytes: Uint8Array; gzipPayloadBytes: Uint8Array | null } {
  const lower = meta.toLowerCase();
  if (lower.includes(";enc=") && !lower.includes(";enc=gzip")) {
    throw new Error("unsupported_encoding");
  }
  if (lower.includes(";enc=gzip")) {
    const gunzipped = gunzipSync(bytes, { maxOutputLength: FEEDBACK_URI_MAX_BYTES });
    return { bodyBytes: new Uint8Array(gunzipped), gzipPayloadBytes: bytes };
  }
  return { bodyBytes: bytes, gzipPayloadBytes: null };
}

export function parseDataFeedbackUri(uri: string): UriBytes {
  try {
    const { bytes, meta } = decodeDataUri(uri);
    const opened = openDataUriBytes(bytes, meta);
    const text = new TextDecoder().decode(opened.bodyBytes);
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return {
      contentBytes: opened.bodyBytes,
      gzipPayloadBytes: opened.gzipPayloadBytes,
      json,
      unreadable: false,
    };
  } catch {
    return { contentBytes: null, gzipPayloadBytes: null, json: null, unreadable: true };
  }
}

export function bodyHasProof(json: unknown): boolean {
  const root = asRecord(json);
  if (!root) return false;
  const pop = root.proofOfPayment;
  if (pop && typeof pop === "object") return true;
  if (Array.isArray(root.transactions)) return true;
  return false;
}

export function proofTxFromBody(body: ApiCheckBody): { txHash: string | null; chain: string | null } {
  const pop = body.proofOfPayment;
  if (!pop || typeof pop !== "object") return { txHash: null, chain: null };
  const txHash = pickString(pop.txHash) ?? pickString(pop.hash);
  const chain = pickString(pop.chain) ?? (pop.chainId != null ? `eip155:${pop.chainId}` : null);
  return { txHash, chain };
}

function pickString(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export function isRetryableApi(status: number, body: ApiCheckBody | null): boolean {
  if (status === 503 || status === 504) return true;
  if (status === 200 && body?.verdict === "unreadable") return true;
  if (body?.error === "chain_unreadable") return true;
  return false;
}

export function evaluateSectionARow(row: SectionARow, outcome: FetchOutcome): SectionAResult {
  if (outcome.kind === "unreadable") {
    return { section: "A", row, tone: "warn", detail: outcome.detail, compared: true };
  }
  if (outcome.kind === "retry_exhausted") {
    return {
      section: "A",
      row,
      tone: "warn",
      detail: `still ${outcome.status} after retries`,
      compared: true,
    };
  }
  const { status, body } = outcome;
  if (row.expect.kind === "http404") {
    if (status === 404 && body.error === row.expect.error) {
      return { section: "A", row, tone: "pass", detail: "404 feedback_not_found", compared: true };
    }
    return {
      section: "A",
      row,
      tone: "red",
      detail: `expected 404 ${row.expect.error}, got ${status} ${body.error ?? body.verdict ?? "?"}`,
      compared: true,
    };
  }
  if (status !== 200) {
    if (isRetryableApi(status, body)) {
      return { section: "A", row, tone: "warn", detail: `HTTP ${status} retryable`, compared: true };
    }
    return { section: "A", row, tone: "red", detail: `HTTP ${status}`, compared: true };
  }
  const verdict = body.verdict ?? "";
  if (verdict === row.expect.verdict) {
    return { section: "A", row, tone: "pass", detail: verdict, compared: true };
  }
  if (isRetryableApi(status, body)) {
    return { section: "A", row, tone: "warn", detail: `verdict ${verdict}`, compared: true };
  }
  return {
    section: "A",
    row,
    tone: "red",
    detail: `expected ${row.expect.verdict}, got ${verdict}`,
    compared: true,
  };
}

/** API said mismatch/feedback_hash but chain+URI show the hash side is not a real disagreement. */
export function falseAlarmFeedbackHashMismatch(args: {
  recordedHash: string;
  feedbackUri: string;
  uri: UriBytes;
}): boolean {
  const { recordedHash, feedbackUri, uri } = args;
  if (isZeroFeedbackHash(recordedHash)) return true;
  if (uri.unreadable || !uri.contentBytes) return false;
  return hashMatchesFeedbackHash(recordedHash, uri.contentBytes, uri.gzipPayloadBytes);
}

export function falseAlarmTxNotFound(txRead: TxRead): boolean {
  return txRead === "found_success" || txRead === "found_failed";
}

export function falseAlarmTxFailed(txRead: TxRead): boolean {
  return txRead === "found_success";
}

export function falseAlarmNoProofMissingUri(onChainUri: string): boolean {
  return onChainUri.trim().length > 0;
}

export function classifySectionBMismatch(args: {
  body: ApiCheckBody;
  onChain: OnChainFeedback;
  uri: UriBytes;
  txRead: TxRead;
  amountTokenTally: { amount: number; token: number };
}): { tone: RowTone; detail: string; compared: boolean; bumpAmountToken?: boolean } {
  const { body, onChain, uri, txRead } = args;
  const verdict = body.verdict ?? "";
  const reasons = body.reasons ?? [];

  if (verdict === "mismatch" && reasons.includes("feedback_hash")) {
    if (falseAlarmFeedbackHashMismatch({ recordedHash: onChain.feedbackHash, feedbackUri: onChain.feedbackURI, uri })) {
      return { tone: "red", detail: "false mismatch feedback_hash", compared: true };
    }
    return { tone: "pass", detail: "mismatch feedback_hash looks consistent", compared: true };
  }
  if (verdict === "mismatch" && reasons.includes("tx_not_found")) {
    if (txRead === "non_base") return { tone: "warn", detail: "tx_not_found on non-Base chain", compared: true };
    if (falseAlarmTxNotFound(txRead)) return { tone: "red", detail: "false mismatch tx_not_found", compared: true };
    return { tone: "pass", detail: "tx_not_found consistent", compared: true };
  }
  if (verdict === "mismatch" && reasons.includes("tx_failed")) {
    if (txRead === "non_base") return { tone: "warn", detail: "tx_failed on non-Base chain", compared: true };
    if (falseAlarmTxFailed(txRead)) return { tone: "red", detail: "false mismatch tx_failed", compared: true };
    return { tone: "pass", detail: "tx_failed consistent", compared: true };
  }
  if (verdict === "mismatch" && (reasons.includes("amount") || reasons.includes("token"))) {
    return {
      tone: "warn",
      detail: `mismatch ${reasons.filter((r) => r === "amount" || r === "token").join(",")}`,
      compared: true,
      bumpAmountToken: true,
    };
  }
  if (verdict === "mismatch") {
    return { tone: "pass", detail: `mismatch ${reasons.join(",")}`, compared: true };
  }
  if (verdict === "no_proof" && body.no_proof_reason === "no_feedback_uri") {
    if (falseAlarmNoProofMissingUri(onChain.feedbackURI)) {
      return { tone: "red", detail: "false no_proof no_feedback_uri", compared: true };
    }
    return { tone: "pass", detail: "no_feedback_uri consistent", compared: true };
  }
  if (verdict === "unreadable") {
    if (uri.unreadable && !feedbackUriOnChainData(onChain.feedbackURI)) {
      return { tone: "warn", detail: "unreadable (https fetch failed)", compared: true };
    }
    return { tone: "warn", detail: "unreadable", compared: true };
  }
  if (verdict === "verified" || verdict === "verified_payment_unlinked_client" || verdict === "payment_recipient_unverified" || verdict === "no_proof") {
    return { tone: "pass", detail: verdict, compared: true };
  }
  return { tone: "red", detail: `unexpected verdict ${verdict}`, compared: true };
}

export function evaluateSectionB404(onChainPresent: boolean): SectionBResult {
  if (onChainPresent) {
    return {
      section: "B",
      key: "404",
      tone: "red",
      detail: "HTTP 404 but feedback on chain",
      compared: true,
    };
  }
  return { section: "B", key: "404", tone: "pass", detail: "404 without on-chain row", compared: true };
}

export function buildErc8004CanaryReport(input: {
  sectionA: SectionAResult[];
  sectionB: SectionBResult[];
  sectionBNote?: "no_records" | "rpc_unreadable";
  amountTokenMismatchCount: number;
}): Erc8004CanaryReport {
  const rows = [...input.sectionA, ...input.sectionB];
  const compared = rows.filter((r) => r.compared).length;
  const warnings = rows.filter((r) => r.tone === "warn").length;
  const reds = rows.filter((r) => r.tone === "red").length;
  const failReasons: string[] = [];

  if (input.sectionBNote === "rpc_unreadable") failReasons.push("could not read NewFeedback logs");
  if (compared === 0) failReasons.push("compared zero rows");
  if (reds > 0) failReasons.push(`${reds} red row(s)`);
  if (input.amountTokenMismatchCount > 3) {
    failReasons.push(`amount/token mismatches ${input.amountTokenMismatchCount} (>3)`);
  }
  const softLimit = compared > 0 ? compared / 2 : 0;
  if (warnings > softLimit && compared > 0) {
    failReasons.push(`warnings ${warnings} > half of compared ${compared}`);
  }

  const ok =
    compared > 0 &&
    reds === 0 &&
    input.sectionBNote !== "rpc_unreadable" &&
    input.amountTokenMismatchCount <= 3 &&
    warnings <= softLimit;

  return {
    ok,
    compared,
    warnings,
    reds,
    sectionA: input.sectionA,
    sectionB: input.sectionB,
    sectionBNote: input.sectionBNote,
    failReasons,
  };
}

export function formatSummaryLine(report: Erc8004CanaryReport): string {
  const mark = report.ok ? "✔" : "✖";
  const note = report.sectionBNote ? `, B=${report.sectionBNote}` : "";
  return `${mark} erc8004-check-canary: compared ${report.compared}, warnings ${report.warnings}, reds ${report.reds}${note}`;
}

/** Strip control characters and @ for GitHub issue bodies (no accidental mentions). */
export function sanitizeIssueText(raw: string, maxLen = 400): string {
  const flat = raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").replace(/@/g, "(at)");
  return flat.length > maxLen ? `${flat.slice(0, maxLen)}…` : flat;
}