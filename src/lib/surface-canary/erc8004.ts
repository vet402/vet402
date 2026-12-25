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

/** 1回の問い合わせの結果。status null は、つながらなかった・時間切れ・聞いていない。body null は JSON でない本文。 */
export type FetchOutcome = { status: number | null; body: ApiCheckBody | null; detail?: string };

/** 応答の種類。何を期待していたかに関係なく、ここだけで決める。 */
export function answerKind(o: FetchOutcome): "no_answer" | "not_json" | "answer" {
  if (o.status === null || o.status >= 500 || o.status === 429) return "no_answer";
  return o.body === null ? "not_json" : "answer";
}

/** skip: 相手の中身を canary も読めないので、API の「読めない」が正しいかを決められない（比べた件数に入れない）。 */
export type RowTone = "pass" | "warn" | "red" | "skip";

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
  /** 本番が読めなかった・答えなかった、または canary が確かめられなかった（半分を超えたら赤）。 */
  unread: boolean;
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

/** percent をバイト列へ戻す（gzip のような UTF-8 でない中身も壊さない）。 */
function percentBytes(payload: string): Uint8Array {
  if (/%(?![0-9a-f]{2})/i.test(payload)) throw new Error("invalid_data_uri");
  const parts = payload.split(/((?:%[0-9a-f]{2})+)/i);
  return new Uint8Array(Buffer.concat(parts.map((x) => (x.startsWith("%") ? Buffer.from(x.replaceAll("%", ""), "hex") : Buffer.from(x, "utf8")))));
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
    : percentBytes(payload);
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

export function proofTxFromBody(body: ApiCheckBody): { txHash: string | null; chain: string | null } {
  const pop = body.proofOfPayment; // API が答えに載せた、照合に使った取引
  if (!pop || typeof pop !== "object") return { txHash: null, chain: null };
  const txHash = pickString(pop.txHash) ?? pickString(pop.hash);
  const chain = pickString(pop.chain) ?? (pop.chainId != null ? `eip155:${pop.chainId}` : null);
  return { txHash, chain };
}

function pickString(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** 見張りが取引を読める鎖か（Base だけ）。書き方の違いは同じ鎖として読む。 */
export function isBaseChainName(chain: string | null): boolean {
  return chain === null || /^(eip155:8453|8453|base|base-mainnet)$/i.test(chain.trim());
}

/**
 * 決まった記録（A）の判定。
 *   答えが無い（no_answer）                 → warn（どの行でも）
 *   404 を期待する行                        → 404 + feedback_not_found だけ pass、ほかは red
 *     （200 は中身に関係なく red。在ってはいけない記録で、鎖を読めない時の本番の答えは 503）
 *   verdict を期待する行: 200 で JSON でない → warn、200 で unreadable → warn、200 で期待の verdict → pass、ほかは red
 */
export function evaluateSectionARow(row: SectionARow, o: FetchOutcome): SectionAResult {
  const of = (tone: RowTone, detail: string): SectionAResult => ({ section: "A", row, tone, detail, compared: true });
  const kind = answerKind(o);
  const got = `HTTP ${o.status} ${o.body?.verdict ?? o.body?.error ?? "(no JSON)"}`;
  if (kind === "no_answer") return of("warn", o.detail ?? `HTTP ${o.status}`);
  if (row.expect.kind === "http404") {
    return o.status === 404 && o.body?.error === row.expect.error ? of("pass", got) : of("red", `expected 404 ${row.expect.error}, got ${got}`);
  }
  if (o.status !== 200) return of("red", `expected ${row.expect.verdict}, got ${got}`);
  if (kind === "not_json") return of("warn", got);
  if (o.body?.verdict === row.expect.verdict) return of("pass", got);
  if (o.body?.verdict === "unreadable") return of("warn", `unreadable ${o.body.unreadable_reason ?? ""}`.trim());
  return of("red", `expected ${row.expect.verdict}, got ${got}`);
}

/** 直近の記録（B）で、verdict を見る前に決まる分。null なら verdict を照らす。 */
export function evaluateSectionBStatus(o: FetchOutcome): { tone: RowTone; detail: string; unread: boolean } | null {
  const kind = answerKind(o);
  if (kind === "no_answer") return { tone: "warn", detail: o.detail ?? `HTTP ${o.status}`, unread: true };
  if (o.status === 404) return { tone: "red", detail: "HTTP 404 but feedback on chain", unread: false };
  if (o.status !== 200) return { tone: "red", detail: `HTTP ${o.status}`, unread: false };
  if (kind === "not_json") return { tone: "warn", detail: "HTTP 200 without JSON", unread: true };
  return null;
}

/** API said mismatch/feedback_hash but chain+URI show the hash side is not a real disagreement. */
export function falseAlarmFeedbackHashMismatch(args: {
  recordedHash: string;
  uri: UriBytes;
}): boolean {
  const { recordedHash, uri } = args;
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

type Finding = { tone: RowTone; detail: string; unread?: boolean };

/** mismatch の理由1つを、自分で読んだ事実と照らす。確かめられなかった時は warn（合格に数えない）。 */
function checkMismatchReason(reason: string, onChain: OnChainFeedback, uri: UriBytes, txRead: TxRead): Finding {
  if (reason === "feedback_hash") {
    if (falseAlarmFeedbackHashMismatch({ recordedHash: onChain.feedbackHash, uri })) {
      return { tone: "red", detail: "false mismatch feedback_hash" };
    }
    // https の先がエラー頁や空の本文を返していることがある。JSON でない中身では「違う」を確かめたことにしない。
    if (uri.unreadable || !uri.contentBytes || uri.json === null) {
      return { tone: "warn", detail: "mismatch feedback_hash not confirmed: no JSON content here", unread: true };
    }
    return { tone: "pass", detail: "mismatch feedback_hash confirmed" };
  }
  if (reason === "tx_not_found" || reason === "tx_failed") {
    if (txRead === "non_base") return { tone: "warn", detail: `${reason} on a chain this canary does not read` };
    if (txRead === "unreadable") return { tone: "warn", detail: `${reason} not confirmed: transaction unreadable here`, unread: true };
    if (reason === "tx_not_found" ? falseAlarmTxNotFound(txRead) : falseAlarmTxFailed(txRead)) {
      return { tone: "red", detail: `false mismatch ${reason}` };
    }
    if (reason === "tx_failed" && txRead === "not_found") return { tone: "warn", detail: "tx_failed not confirmed: no receipt here", unread: true };
    return { tone: "pass", detail: `${reason} confirmed` };
  }
  // amount・token・recipient は自動では決めない。数えて、多い日だけ赤にする。
  if (reason === "amount" || reason === "token" || reason === "recipient") return { tone: "warn", detail: `mismatch ${reason} (counted)` };
  // 新しい理由が足された時。誤りとは言えないので、確かめられなかった物に数える。
  return { tone: "warn", detail: `mismatch ${reason} not confirmed: this canary does not know the reason`, unread: true };
}

export function classifySectionB(args: {
  body: ApiCheckBody;
  onChain: OnChainFeedback;
  uri: UriBytes;
  txRead: TxRead;
}): { tone: RowTone; detail: string; compared: boolean; unread: boolean; valueMismatch: boolean } {
  const { body, onChain, uri, txRead } = args;
  const verdict = body.verdict ?? "";
  const reasons = body.reasons ?? [];
  const of = (tone: RowTone, detail: string, more: { unread?: boolean; valueMismatch?: boolean } = {}) => ({
    tone,
    detail,
    compared: tone !== "skip",
    unread: more.unread ?? false,
    valueMismatch: more.valueMismatch ?? false,
  });

  if (verdict === "mismatch") {
    if (reasons.length === 0) return of("red", "mismatch without a reason");
    const found = reasons.map((reason) => checkMismatchReason(reason, onChain, uri, txRead));
    const worst = found.find((f) => f.tone === "red") ?? found.find((f) => f.tone === "warn") ?? found[0]!;
    return of(worst.tone, found.map((f) => f.detail).join("; "), {
      unread: found.some((f) => f.unread),
      valueMismatch: reasons.some((x) => x === "amount" || x === "token" || x === "recipient"),
    });
  }
  if (verdict === "no_proof") {
    if (body.no_proof_reason === "no_feedback_uri" && onChain.feedbackURI.trim().length > 0) return of("red", "false no_proof no_feedback_uri");
    if (body.no_proof_reason !== "no_feedback_uri" && body.no_proof_reason !== "no_proof_in_feedback") {
      return of("warn", `no_proof with reason ${body.no_proof_reason ?? "(none)"}`, { unread: true });
    }
    return of("pass", `no_proof ${body.no_proof_reason}`);
  }
  if (verdict === "unreadable") {
    if (body.unreadable_reason !== "feedback_uri_unreadable") return of("warn", `unreadable ${body.unreadable_reason ?? ""}`.trim(), { unread: true });
    // 自分でも取れない・JSON でない中身は、API の「読めない」と食い違わない。
    if (uri.unreadable || uri.json === null) return of("skip", "content unreadable or not JSON here too");
    return of("warn", "API could not read content that is readable here", { unread: true });
  }
  if (verdict === "verified" || verdict === "verified_payment_unlinked_client" || verdict === "payment_recipient_unverified") {
    return of("pass", verdict);
  }
  return of("red", `unexpected verdict ${verdict || "(none)"}`);
}

export function buildErc8004CanaryReport(input: {
  sectionA: SectionAResult[];
  sectionB: SectionBResult[];
  sectionBNote?: "no_records" | "rpc_unreadable";
  valueMismatchCount: number;
}): Erc8004CanaryReport {
  const rows = [...input.sectionA, ...input.sectionB];
  const compared = rows.filter((r) => r.compared).length;
  const warnings = rows.filter((r) => r.tone === "warn").length;
  const reds = rows.filter((r) => r.tone === "red").length;
  const failReasons: string[] = [];

  if (input.sectionBNote === "rpc_unreadable") failReasons.push("could not read NewFeedback logs");
  if (compared === 0) failReasons.push("compared zero rows");
  if (reds > 0) failReasons.push(`${reds} red row(s)`);
  if (input.valueMismatchCount > 3) {
    failReasons.push(`amount, token or recipient mismatches ${input.valueMismatchCount} (>3)`);
  }
  // 半分の判定は「読めなかった・確かめられなかった」だけ。ほかの鎖の物や、金額の不一致（別に数える）は入れない。
  const unreadA = input.sectionA.filter((r) => r.tone === "warn").length;
  // 決まった8件が答えられない日を、B の合格で薄めない。
  const fixedRowsUnread = unreadA > input.sectionA.length / 2;
  const unread = unreadA + input.sectionB.filter((r) => r.unread).length;
  const softLimit = compared / 2;
  if (fixedRowsUnread) failReasons.push(`fixed rows not answered ${unreadA} of ${input.sectionA.length}`);
  if (compared > 0 && unread > softLimit) {
    failReasons.push(`not read or not confirmed ${unread} > half of compared ${compared}`);
  }

  const ok =
    compared > 0 &&
    reds === 0 &&
    input.sectionBNote !== "rpc_unreadable" &&
    input.valueMismatchCount <= 3 &&
    !fixedRowsUnread &&
    unread <= softLimit;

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
