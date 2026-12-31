#!/usr/bin/env -S npx tsx
// vet402 reproducibility CLI — one purchase's inclusion proof, checked without trusting vet402 (2026-12-08).
// 依存は node:crypto だけ（src/ を読まない）。
//
// vet402 の API から取る値と、その確かめ方:
//   受領証の本文        固定の鍵の署名と、日のバイト列の行・Base の刻印。--receipt-file / --receipt-sha256 の写しがあれば一致も必須
//                       （写しが無ければ「vet402 が今出している受領証」と最後の行に書く。出し直し〈supersedes〉で中身を替えられるため）
//   証明・日のバイト列   CLI が木と day root を作り直し、Base の刻印の root と照らす
//   どの tx を読むか     /anchors の anchoredTx。Base で from・to・status・calldata の day と root を確かめ、日が NONCE_CHECK_FROM_DAY 以後なら
//                       その日の刻印（既定は固定の nonce 117）から財布の今の nonce − 1 まで、刻む財布の全 tx を Base で特定し、
//                       取得した /anchors の一覧 1 つで全部が説明できるか確かめる（checkSignerHistory）。同じ日に root の違う刻印が
//                       2 本あれば、一覧がどちらを載せても mismatch（確かめる人ごとに一覧を出し分けても、どの一覧でも落ちる）。
//                       一覧の anchoredTx が null の日も同じ走査をし、Base にその日の刻印があれば ok を出さない
//                       （root が違えば mismatch、同じなら刻印から4時間は retry・その後 mismatch）。RPC が receipt を返さなければ error
//   刻印前の日の root    vet402 の /anchors とだけ照らす（最後の行に書く）。日の終わりから48時間を過ぎて刻印が無ければ失敗
//
// 信じる物（vet402 の API の外）:
//   PINNED_SIGNING_KEYS  受領証の署名の公開鍵（このファイルに固定。--trust-key-file で自分が保存した鍵の束に替えられる）
//   ANCHOR_SIGNER        日次 root を Base に刻む財布（このファイルに固定）
//   NONCE_CHECK_FROM_*   財布の全 tx を確かめ始める日と nonce（このファイルに固定。--nonce-check-from で前の日にだけ広げられ、
//                       始まりは min(117, 一覧のその日の刻印の nonce)。後ろの日を渡しても 117 のまま）。一覧は from= でこの日から頼む
//   Base の RPC          既定 https://mainnet.base.org（--rpc で自分のノードに替えられる）。chainId 8453 を確かめる
//
// 最後の行と exit:
//   ok (on-chain[, ...])                 全部通り Base の刻印とも一致（0）。写しと照らしていなければ、遅い刻印なら、そう書く
//   ok (not yet anchored on Base ...)    刻印がまだ無く、日の終わりから48時間以内（0。--require-onchain なら 2）
//   retry (...)                          財布が一覧の最後の日より後の日の刻印を送っていて、一覧にまだ載っていない
//                                        （一覧は CDN に最大3時間残る。その刻印のブロック時刻から4時間以内だけ。過ぎれば mismatch・4）
//   fail (not anchored on Base within 48h of the day's end)   刻印が無いまま48時間を過ぎた（3）
//   mismatch                             どれかが違う（1）
//   error                                取れなかった（1）
// 照合していないこと（毎回 NOTE で出す）: RPC の正直さ。NONCE_CHECK_FROM_DAY より前の日は、その日の刻印が 1 本だけか。
// Usage: npx tsx cli/verify-proof.ts <purchaseId> [--receipt-file receipt.json | --receipt-sha256 <hex>]
//          [--base https://vet402.com] [--rpc https://mainnet.base.org] [--require-onchain] [--trust-key-file keys.json]
//          [--nonce-check-from <YYYY-MM-DD>]
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";

const PREFIX = "vet402-purchase-receipt.v1.";
const RECEIPT_LINE = "purchase-receipt:v1:";
const ROOT_LINE = "merkle-root:v1:";
const HEX64 = /^[0-9a-f]{64}$/;

export type PinnedKey = { kid: string; x: string; valid_from: string | null; valid_until: string | null };

/**
 * 受領証の署名の公開鍵（Ed25519・x は base64url）。2026-12-08 に本番の /.well-known/vet402-keys.json と、
 * 本番の /data/receipts/2026-12-07.jsonl の受領証 49 件すべての signature.kid で確認した値。kid = sha256(x の 32 バイト) の先頭 16 桁。
 * 鍵を入れ替えるときは、新しい鍵をここに足し（古い鍵は valid_until を入れて残す）、その変更を git の履歴に残す。
 */
export const PINNED_SIGNING_KEYS: readonly PinnedKey[] = [
  { kid: "33029d55879f679b", x: "uwSSBs_zJtP7eVOQPiOiCuUq8DYRorsB2gbNsYNRojw", valid_from: null, valid_until: null },
];

export type DailyRecordPinnedKey = {
  alg: string;
  kid: string;
  public_key: string;
  valid_from: string | null;
  valid_until: string | null;
};

/** ML-DSA-65 daily ledger record keys pinned in source (empty until production keys are added). */
export const PINNED_DAILY_RECORD_KEYS: readonly DailyRecordPinnedKey[] = [];

const DAILY_RECORD_TYPE = "vet402-daily-record.v1";
const ML_DSA_ALG = "ML-DSA-65";

/**
 * 2026-12-29 の分まで日次の台帳 root を Base に刻んでいた財布（ANCHOR_SIGNERS の1行目。2026-12-30 からは2行目）。/anchors からは取らない。packages/rwa/addresses.ts の ANCHOR_OPERATOR（0x973c…）は RwaAnchor を刻む別の財布で、
 * 2026-11-23〜12-07 の台帳の刻印はすべてこの財布から出ている（2026-12-08 に Base で読んで確認）。
 */
export const ANCHOR_SIGNER = "0xd9dEe7E9382a73b365845CC8A989DF26b2386354";

export type AnchorSignerRow = {
  readonly address: string;
  readonly firstDay: string | null;
  readonly lastDay: string | null;
  readonly fromNonce: number;
  readonly fromBlock: number | null;
};

const ANCHOR_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function anchorDayAfter(day: string): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

function isRealAnchorDay(day: string): boolean {
  const t = Date.parse(`${day}T12:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day;
}

export function validateAnchorSigners(list: readonly AnchorSignerRow[]): void {
  if (list.length === 0) throw new Error("anchor signer list is empty");
  for (let i = 0; i < list.length; i += 1) {
    const row = list[i]!;
    if (!/^0x[0-9a-fA-F]{40}$/.test(row.address)) throw new Error(`anchor signer ${i} address is invalid`);
    if (row.firstDay !== null && (!ANCHOR_DAY_RE.test(row.firstDay) || !isRealAnchorDay(row.firstDay))) {
      throw new Error(`anchor signer ${i} firstDay is invalid`);
    }
    if (row.lastDay !== null && (!ANCHOR_DAY_RE.test(row.lastDay) || !isRealAnchorDay(row.lastDay))) {
      throw new Error(`anchor signer ${i} lastDay is invalid`);
    }
    if (!Number.isInteger(row.fromNonce) || row.fromNonce < 0) throw new Error(`anchor signer ${i} fromNonce is invalid`);
    if (row.firstDay !== null && row.lastDay !== null && row.firstDay > row.lastDay) throw new Error(`anchor signer ${i} firstDay is after lastDay`);
    if (i > 0) {
      const prev = list[i - 1]!;
      if (prev.lastDay === null) throw new Error(`anchor signer ${i - 1} lastDay must be set when another signer follows`);
      if (row.firstDay === null) throw new Error(`anchor signer ${i} firstDay is required after a bounded signer`);
      if (row.firstDay !== anchorDayAfter(prev.lastDay)) throw new Error(`gap or overlap between anchor signers ${i - 1} and ${i}`);
    }
    if (i < list.length - 1 && row.lastDay === null) throw new Error(`anchor signer ${i} lastDay must be set before the last row`);
    if (i === list.length - 1 && row.lastDay !== null) throw new Error("the last anchor signer lastDay must be null");
  }
}

/** null は端が無い。 */
const ownsAnchorDay = (day: string, row: AnchorSignerRow): boolean =>
  (row.firstDay === null || day >= row.firstDay) && (row.lastDay === null || day <= row.lastDay);

export function anchorSignerFor(day: string, list: readonly AnchorSignerRow[] = ANCHOR_SIGNERS): AnchorSignerRow {
  validateAnchorSigners(list);
  const row = list.find((r) => ownsAnchorDay(day, r));
  if (list.length > 1 && !ANCHOR_DAY_RE.test(day)) throw new Error(`invalid day ${day}`);
  if (row) return row;
  throw new Error(`no anchor signer owns day ${day}`);
}

export const BASE_CHAIN_ID = "0x2105";
/**
 * 刻む財布の全 tx を確かめ始める日と、その日の刻印の nonce・ブロック（2026-12-08 に Base で読んだ 12/07 の刻印
 * 0xc3f9d36e…8183・nonce 117・block 67690658。この時点で財布の nonce は 118）。この日以後の日を確かめるとき、nonce 117 から
 * 財布の今の nonce − 1 まで全部を見る。nonce は /anchors から取らずここに固定する（一覧が始まりをずらして 2 本目を外へ出せないように）。
 * これより前は確かめない: 2026-11-24 にまとめて刻んだ回に、刻印の無い日の刻み直しなどが混ざっている（nonce 102 は 2026-08-14 の
 * 同じ root の 2 本目）。
 */
export const NONCE_CHECK_FROM_DAY = "2026-12-07";
export const NONCE_CHECK_FROM_NONCE = 117;
export const NONCE_CHECK_FROM_BLOCK = 67_690_658;

/** src/lib/commitments/anchor-signers.ts と同じ一覧（CLI は src を読まない）。 */
export const ANCHOR_SIGNERS: readonly AnchorSignerRow[] = [
  {
    address: ANCHOR_SIGNER,
    firstDay: null,
    lastDay: "2026-12-29",
    fromNonce: NONCE_CHECK_FROM_NONCE,
    fromBlock: NONCE_CHECK_FROM_BLOCK,
  },
  {
    address: "0xDCa32C99BD3706eDf7952a1A47385d9C008CDce9",
    firstDay: "2026-12-30",
    lastDay: null,
    fromNonce: 0,
    fromBlock: 77_595_926,
  },
];

/** 日の終わりからこれだけ経っても刻印が無ければ、ok を出さずに失敗にする（刻印は普段、封印の約 45 分後）。 */
export const MAX_UNANCHORED_HOURS = 48;
/**
 * 証明（日の payload の merkle root 行）が出る最初の日。正直な vet402 はこれより前の日に not_covered を返すので、
 * これより前の日の証明は偽物だけ（確認役 5 回目 N2: 12/07 より前の日を nonce 117 の後に別 root で刻み直すと ok になった）。
 */
export const PROOF_FROM_DAY = "2026-12-10";
/**
 * 試験だけが使う（今日の日付で受領証を出す DB 試験が、証明の出る日を前へ動かす）。利用者が自分の手元で設定する値で、
 * vet402 の出す材料からは変えられない。
 */
export function proofFromDay(): string {
  const v = process.env.VET402_VERIFY_PROOF_FROM_DAY_FOR_TESTS;
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : PROOF_FROM_DAY;
}
/** 日 D は D+1 の 10:30 UTC に封印する。封印直後は /anchors の一覧が CDN に最大 3 時間古く残る（確認役 5 回目 N1a）。 */
export const SEAL_UTC_MINUTES = 10 * 60 + 30;
export const STALE_LIST_AFTER_SEAL_HOURS = 4;
export const DEFAULT_BASE_RPC = "https://mainnet.base.org";
/** これより遅い刻印は ok の行に遅れを書く（刻印は封印の約 45 分後。遅い刻印は、刻む前に作り直す時間があったことを意味する）。 */
export const LATE_ANCHOR_HOURS = 48;
const ANCHOR_MESSAGE_RE = /^vet402-anchor:v1:(\d{4}-\d{2}-\d{2}):([0-9a-f]{64})(?::commitments:([0-9a-f]{64}))?$/i;

type Jwk = { kid: string; kty?: string; crv?: string; x?: string };
export type ProofBundle = {
  purchase_id: string;
  day: string;
  receipt: { receipt: Record<string, unknown>; receipt_sha256: string; signature: { alg: string; kid: string; value: string } };
  proof: string[];
  merkle_root: string;
  leaf_count?: number;
  merkle_root_in_payload?: boolean;
  daily_signature_url?: string | null;
};
export type DailySignatureDoc = {
  message: string;
  alg: string;
  kid: string;
  signature: string;
  signed_at?: string;
};
export type DayHead = { day: string; rootHash: string; prevRoot: string | null; anchoredTx?: string | null };
export type Check = { name: string; pass: boolean; detail: string };
/** 手元に保存した受領証の写し。body は受領証の本文（receipt）、receiptSha256 はその sha256。 */
export type HeldReceipt = { body: Record<string, unknown> | null; receiptSha256: string | null };

// RFC 8785 JCS（src/lib/signing/jcs.ts・scripts/verify-receipt.ts と同じ規則）。
function jcs(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite number");
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((v) => (v === undefined ? "null" : jcs(v))).join(",") + "]";
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined);
    keys.sort((a, b) => {
      const n = Math.min(a.length, b.length);
      for (let i = 0; i < n; i += 1) {
        const d = a.charCodeAt(i) - b.charCodeAt(i);
        if (d !== 0) return d;
      }
      return a.length - b.length;
    });
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + jcs(obj[k])).join(",") + "}";
  }
  throw new Error("unsupported value");
}

const sha = (...parts: Buffer[]) => createHash("sha256").update(Buffer.concat(parts)).digest();
const shaHex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** 証明を葉から畳む。形が悪ければ null。 */
export function foldProof(receiptSha256: string, proof: readonly string[]): string | null {
  if (!HEX64.test(receiptSha256) || !Array.isArray(proof) || !proof.every((p) => typeof p === "string" && HEX64.test(p))) return null;
  let node = sha(Buffer.from([0]), Buffer.from(receiptSha256, "hex"));
  for (const hex of proof) {
    const s = Buffer.from(hex, "hex");
    const [a, b] = Buffer.compare(node, s) <= 0 ? [node, s] : [s, node];
    node = sha(Buffer.from([1]), a, b);
  }
  return node.toString("hex");
}

/** 日のバイト列の受領証の行全部から木の root を作り直す（src/lib/receipts/inclusion-proof.ts と同じ規則）。空なら null。 */
export function merkleRootOf(receiptSha256s: readonly string[]): string | null {
  if (receiptSha256s.length === 0) return null;
  let level: Buffer[] = [...receiptSha256s].sort().map((d) => sha(Buffer.from([0]), Buffer.from(d, "hex")));
  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 === level.length) {
        next.push(level[i]);
        continue;
      }
      const [a, b] = Buffer.compare(level[i], level[i + 1]) <= 0 ? [level[i], level[i + 1]] : [level[i + 1], level[i]];
      next.push(sha(Buffer.from([1]), a, b));
    }
    level = next;
  }
  return level[0].toString("hex");
}

export function dayRootOf(prevRoot: string | null, dayPayload: string): string {
  return createHash("sha256").update(prevRoot ?? "genesis").update("\n").update(dayPayload, "utf8").digest("hex");
}

/** 固定の鍵の形を確かめる（kid = sha256(x の 32 バイト) の先頭 16 桁）。 */
export function pinnedKeyIsWellFormed(k: PinnedKey): boolean {
  const raw = Buffer.from(k.x, "base64url");
  return raw.length === 32 && createHash("sha256").update(raw).digest("hex").slice(0, 16) === k.kid;
}

export function nodeSupportsMldsa65(): boolean {
  const parts = process.versions.node.split(".").map((x) => Number(x));
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  return major > 24 || (major === 24 && minor >= 7);
}

export function dailyRecordPinnedKeyWellFormed(k: DailyRecordPinnedKey): boolean {
  if (k.alg !== ML_DSA_ALG) return false;
  try {
    const raw = Buffer.from(k.public_key, "base64url");
    return raw.length === 1952 && createHash("sha256").update(raw).digest("hex").slice(0, 16) === k.kid;
  } catch {
    return false;
  }
}

export function buildDailyRecordMessageCli(fields: {
  day: string;
  root_hash: string;
  prev_root: string | null;
  merkle_root: string | null;
  leaf_count: number;
  merkle_root_in_payload: boolean;
}): string {
  return jcs({
    type: DAILY_RECORD_TYPE,
    day: fields.day,
    root_hash: fields.root_hash,
    prev_root: fields.prev_root,
    merkle_root: fields.merkle_root,
    leaf_count: fields.leaf_count,
    merkle_root_in_payload: fields.merkle_root_in_payload,
  });
}

/** 自分で保存した ML-DSA 公開鍵の束を読む。 */
export function loadDailyRecordKeyFile(path: string): DailyRecordPinnedKey[] {
  const jwks = JSON.parse(readFileSync(path, "utf8")) as { keys?: DailyRecordPinnedKey[] };
  return (jwks.keys ?? []).filter(
    (k) => typeof k.kid === "string" && typeof k.public_key === "string" && typeof k.alg === "string",
  );
}

export function verifyDailyRecordChecks(input: {
  daily: DailySignatureDoc | null;
  dailyKeys: readonly DailyRecordPinnedKey[];
  head: DayHead | null;
  bundle: ProofBundle;
  receiptLineCount: number;
  /** 封印したバイト列にある merkle-root の行の数（vet402 の答えの merkle_root_in_payload を信じない） */
  rootLineCount: number;
  rebuiltMerkle: string | null;
  /** 封印したバイト列。一覧にこの日の行がまだ無い時（head が null）、日の root をここから作り直す。 */
  dayPayload?: string;
}): Check[] {
  const checks: Check[] = [];
  const add = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });
  if (input.dailyKeys.length === 0) return checks;
  if (!input.daily) {
    add("daily_record_signature", false, "no daily signature response to check");
    return checks;
  }
  const key = input.dailyKeys.find((k) => k.kid === input.daily!.kid) ?? null;
  const fromDay = key?.valid_from ? key.valid_from.slice(0, 10) : null;
  const untilDay = key?.valid_until ? key.valid_until.slice(0, 10) : null;
  const inWindow =
    key !== null && (fromDay === null || input.bundle.day >= fromDay) && (untilDay === null || input.bundle.day < untilDay);
  add(
    "daily_record_key",
    key !== null && dailyRecordPinnedKeyWellFormed(key) && inWindow,
    key === null ? `kid ${input.daily.kid} is not a pinned daily record key` : `pinned kid ${key.kid}`,
  );
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(input.daily.message) as Record<string, unknown>;
  } catch {
    parsed = null;
  }
  // 封印の直後は一覧にこの日の行がまだ無い。その間は、署名された文の prev_root と封印したバイト列から root を作り直して比べる。
  // 一覧との照合は済んでいないので、verifyAll は day_root の失敗のまま retry を返す（ok にはならない）。
  const signedPrev = parsed?.prev_root;
  const head: Pick<DayHead, "day" | "rootHash" | "prevRoot"> | null =
    input.head ??
    (input.dayPayload !== undefined && (signedPrev === null || (typeof signedPrev === "string" && HEX64.test(signedPrev)))
      ? { day: input.bundle.day, rootHash: dayRootOf(signedPrev, input.dayPayload), prevRoot: signedPrev }
      : null);
  const merkleInPayload = input.rootLineCount > 0;
  const expectedMerkle = input.rebuiltMerkle;
  const expectedLeaf = input.receiptLineCount;
  const messageOk =
    parsed !== null &&
    parsed.type === DAILY_RECORD_TYPE &&
    parsed.day === input.bundle.day &&
    head !== null &&
    head.day === input.bundle.day &&
    parsed.root_hash === head.rootHash &&
    parsed.prev_root === head.prevRoot &&
    parsed.merkle_root === expectedMerkle &&
    parsed.leaf_count === expectedLeaf &&
    parsed.merkle_root_in_payload === merkleInPayload;
  add(
    "daily_record_message",
    messageOk,
    messageOk
      ? input.head
        ? "message fields match the day payload and anchor head"
        : "message fields match the day payload; the anchor list has no row for this day yet"
      : "daily record message does not match recomputed values",
  );
  const expectedMessage =
    head && messageOk
      ? buildDailyRecordMessageCli({
          day: input.bundle.day,
          root_hash: head.rootHash,
          prev_root: head.prevRoot,
          merkle_root: expectedMerkle,
          leaf_count: expectedLeaf,
          merkle_root_in_payload: merkleInPayload,
        })
      : "";
  add(
    "daily_record_message_exact",
    expectedMessage !== "" && input.daily.message === expectedMessage,
    input.daily.message === expectedMessage ? "message string matches JCS" : "message string differs from local JCS",
  );
  let sigOk = false;
  if (key && input.daily.alg === ML_DSA_ALG) {
    try {
      const pub = createPublicKey({
        key: { kty: "AKP", alg: ML_DSA_ALG, pub: key.public_key },
        format: "jwk",
      }) as KeyObject;
      sigOk = verify(null, Buffer.from(input.daily.message, "utf8"), pub, Buffer.from(input.daily.signature, "base64url"));
    } catch {
      sigOk = false;
    }
  }
  add("daily_record_signature", sigOk, sigOk ? `ML-DSA-65 verified with kid ${input.daily.kid}` : "ML-DSA-65 signature did not verify");
  return checks;
}

/** 取ってきた材料だけで確かめる（ネットワークに出ない）。 */
export function verifyProofBundle(input: {
  purchaseId: string;
  bundle: ProofBundle;
  /** vet402 が配る鍵の束。署名の確かめには使わず、固定の鍵と食い違わないかだけを見る。 */
  servedJwks: { keys: Jwk[] } | null;
  dayPayload: string;
  head: DayHead | null;
  pinnedKeys?: readonly PinnedKey[];
  /** 手元に保存した受領証の写し（本文か receipt_sha256）。あれば一致を必須にする。 */
  heldReceipt?: HeldReceipt | null;
  /** 日次の署名の公開鍵。あれば、merkle-root の行が無い日も日次の署名で確かめる。 */
  dailyKeys?: readonly DailyRecordPinnedKey[];
}): { ok: boolean; checks: Check[]; dayRoot: string; heldChecked: boolean } {
  const { bundle, dayPayload, head } = input;
  const pinned = input.pinnedKeys ?? PINNED_SIGNING_KEYS;
  const checks: Check[] = [];
  const add = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });

  const doc = bundle.receipt;
  const receipt = doc?.receipt ?? {};
  let signedText = "";
  let recomputed = "";
  try {
    signedText = PREFIX + jcs(receipt);
    recomputed = shaHex(signedText);
  } catch {
    recomputed = "";
  }
  const idMatches = String(receipt.purchase_id ?? "").toLowerCase() === input.purchaseId.toLowerCase();
  const issuedDay = String(receipt.issued_at ?? "").slice(0, 10);
  const dayMatches = issuedDay === bundle.day;
  add(
    "receipt_sha256",
    recomputed !== "" && recomputed === doc?.receipt_sha256 && idMatches && dayMatches,
    !idMatches ? "purchase_id differs" : !dayMatches ? `issued_at day ${issuedDay} is not ${bundle.day}` : recomputed,
  );

  // 手元の写しと照らす。写しの本文があれば、その sha256 もこの CLI が作り直す。
  const held = input.heldReceipt ?? null;
  let heldChecked = false;
  if (held && (held.body || held.receiptSha256)) {
    let bodySha: string | null = null;
    try {
      bodySha = held.body ? shaHex(PREFIX + jcs(held.body)) : null;
    } catch {
      bodySha = "";
    }
    const claimed = held.receiptSha256 ? held.receiptSha256.toLowerCase() : null;
    const want = bodySha ?? claimed;
    const selfConsistent = bodySha === null || claimed === null || bodySha === claimed;
    heldChecked = true;
    const supersedes = String(receipt.supersedes ?? "");
    add(
      "held_copy",
      selfConsistent && want !== null && want !== "" && recomputed === want,
      !selfConsistent
        ? "your saved copy's receipt_sha256 does not match its own body"
        : recomputed === want
          ? `matches your saved copy ${want}`
          : supersedes === want
            ? `vet402 serves a newer receipt that supersedes your copy ${want}, not the proof of your copy`
            : `vet402 serves receipt ${recomputed}, not your saved copy ${want}`,
    );
  }

  // 署名の鍵は固定の鍵から。vet402 の配る鍵は、同じ kid で別の鍵を出していないかだけ見る。
  const kid = String(doc?.signature?.kid ?? "");
  const key = pinned.find((k) => k.kid === kid) ?? null;
  const served = input.servedJwks?.keys.find((k) => k.kid === kid) ?? null;
  // valid_from / valid_until は UTC の日付で比べる（ISO の時刻で書かれた束でも、同じ日付なら同じ答え）。
  const fromDay = key?.valid_from ? key.valid_from.slice(0, 10) : null;
  const untilDay = key?.valid_until ? key.valid_until.slice(0, 10) : null;
  const inWindow = key !== null && (fromDay === null || issuedDay >= fromDay) && (untilDay === null || issuedDay < untilDay);
  const servedConflicts = served !== null && served.x !== undefined && key !== null && served.x !== key.x;
  add(
    "signing_key",
    key !== null && pinnedKeyIsWellFormed(key) && inWindow && !servedConflicts,
    key === null
      ? `kid ${kid} is not a pinned key (vet402 may have swapped the key)`
      : servedConflicts
        ? `vet402 serves a different key for kid ${kid} than the pinned one`
        : !inWindow
          ? `pinned key ${kid} does not cover ${issuedDay}`
          : `pinned kid ${kid}`,
  );
  let sigOk = false;
  if (key && doc.signature.alg === "ed25519" && signedText !== "") {
    try {
      const pub = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key.x }, format: "jwk" });
      sigOk = verify(null, Buffer.from(signedText, "utf8"), pub, Buffer.from(doc.signature.value, "base64url"));
    } catch {
      sigOk = false;
    }
  }
  const proofDay = proofFromDay();
  // 行の無い日は、日次の署名を手元の鍵で確かめられる時だけ扱う（vet402 が「署名がある」と言うだけでは足りない）。
  const dailyCovered = (input.dailyKeys?.length ?? 0) > 0 && nodeSupportsMldsa65();
  add(
    "covered_day",
    bundle.day >= proofDay || dailyCovered,
    bundle.day >= proofDay || dailyCovered
      ? dailyCovered && bundle.day < proofDay
        ? `${bundle.day} is before ${proofDay}, so the daily ML-DSA signature below has to pass`
        : `${bundle.day} is on or after ${proofDay}`
      : `${bundle.day} is before ${proofDay}: pass --daily-key-file on Node 24.7 or newer to check it by the daily signature`,
  );
  add("signature", sigOk, key ? `checked with pinned kid ${key.kid}` : "no pinned key to check with");

  // 葉は作り直した値から（証明が名指す receipt_sha256 を信じない）。
  const folded = recomputed === "" ? null : foldProof(recomputed, bundle.proof);
  add("merkle_proof", folded !== null && HEX64.test(bundle.merkle_root) && folded === bundle.merkle_root, folded ?? "bad proof");

  const lines = dayPayload.split("\n");
  const receiptLines = lines.filter((l) => l.startsWith(RECEIPT_LINE)).map((l) => l.slice(RECEIPT_LINE.length));
  const rootLines = lines.filter((l) => l.startsWith(ROOT_LINE));
  const ownLine = recomputed !== "" && receiptLines.filter((r) => r === recomputed).length === 1;
  const merkleInPayload = bundle.day >= proofDay || bundle.merkle_root_in_payload !== false;
  const rootLineOk = merkleInPayload
    ? rootLines.length === 1 && lines[lines.length - 1] === ROOT_LINE + bundle.merkle_root
    : rootLines.length === 0;
  const rebuilt = receiptLines.every((r) => HEX64.test(r)) ? merkleRootOf(receiptLines) : null;
  add(
    "day_lines",
    ownLine && rootLineOk && rebuilt !== null && rebuilt === bundle.merkle_root,
    `receipt_line=${ownLine} root_line_last_and_only=${rootLineOk} tree_from_day_lines=${rebuilt === bundle.merkle_root}`,
  );

  // 日の root はこの CLI が計算する。vet402 の出す rootHash と食い違えば、それも落とす。
  const dayRoot = dayRootOf(head?.prevRoot ?? null, dayPayload);
  add(
    "day_root",
    head !== null && head.day === bundle.day && dayRoot === head.rootHash,
    head ? `recomputed ${dayRoot}${dayRoot === head.rootHash ? "" : ` but vet402 publishes ${head.rootHash}`}` : `no head for ${bundle.day}`,
  );

  return { ok: checks.every((c) => c.pass), checks, dayRoot, heldChecked };
}

/** RPC が値を返さなかった（null）。失敗とも成功とも決めず、error（exit 1）にする。 */
export class RpcUnreadableError extends Error {}

/** JSON-RPC を 1 回叩く関数。試験では差し替える。 */
export type JsonRpc = (method: string, params: unknown[]) => Promise<unknown>;

export function fetchJsonRpc(url: string): JsonRpc {
  let id = 0;
  return async (method, params) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    });
    if (!res.ok) throw new Error(`${method} -> HTTP ${res.status}`);
    const body = (await res.json()) as { result?: unknown; error?: { message?: string } };
    if (body.error) throw new Error(`${method} -> ${body.error.message ?? "rpc error"}`);
    return body.result ?? null;
  };
}

export type BaseAnchorResult =
  | { status: "on_chain"; detail: string; commitments: string | null; anchoredAtMs: number | null; nonce?: number | null; block?: number | null }
  | { status: "not_anchored"; detail: string }
  | { status: "mismatch"; detail: string };

/** 刻印の calldata（hex）を文字列に戻し、day・root・commitments の指紋を読む。読めなければ null。 */
export function parseAnchorCalldata(input: string): { day: string; root: string; commitments: string | null } | null {
  if (typeof input !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(input)) return null;
  const m = ANCHOR_MESSAGE_RE.exec(Buffer.from(input.slice(2), "hex").toString("utf8"));
  return m ? { day: m[1], root: m[2].toLowerCase(), commitments: m[3] ? m[3].toLowerCase() : null } : null;
}

/** anchoredTx を Base で読み、日のバイト列から作り直した root（dayRoot）と照らし合わせる。tx が無ければ not_anchored。 */
export async function verifyBaseAnchor(input: {
  txHash: string | null | undefined;
  day: string;
  dayRoot: string;
  rpc: JsonRpc;
  signers?: readonly AnchorSignerRow[];
}): Promise<BaseAnchorResult> {
  const { txHash, day, dayRoot, rpc } = input;
  const signers = input.signers ?? ANCHOR_SIGNERS;
  if (!txHash) return { status: "not_anchored", detail: `no anchoredTx for ${day} yet` };
  const expectedSigner = anchorSignerFor(day, signers).address;
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) return { status: "mismatch", detail: `anchoredTx is not a tx hash: ${txHash}` };
  const chainId = String((await rpc("eth_chainId", [])) ?? "").toLowerCase();
  if (chainId !== BASE_CHAIN_ID) return { status: "mismatch", detail: `the RPC is on chain ${chainId}, not Base (${BASE_CHAIN_ID})` };
  const tx = (await rpc("eth_getTransactionByHash", [txHash])) as {
    from?: string;
    to?: string | null;
    input?: string;
    value?: string;
    blockNumber?: string | null;
    nonce?: string;
  } | null;
  if (!tx) return { status: "mismatch", detail: `tx ${txHash} not found on Base` };
  const receipt = (await rpc("eth_getTransactionReceipt", [txHash])) as { status?: string } | null;
  if (!receipt) throw new RpcUnreadableError(`the RPC returned no receipt for ${txHash}`);
  if (receipt.status !== "0x1") return { status: "mismatch", detail: `tx ${txHash} did not succeed (status ${String(receipt.status)})` };
  const from = String(tx.from ?? "").toLowerCase();
  if (from !== expectedSigner.toLowerCase()) return { status: "mismatch", detail: `from ${from} is not ${expectedSigner}` };
  if (String(tx.to ?? "").toLowerCase() !== from) return { status: "mismatch", detail: `to ${String(tx.to)} is not the sender` };
  if (tx.value !== undefined && BigInt(tx.value) !== 0n) return { status: "mismatch", detail: `value ${tx.value} is not 0` };
  const parsed = parseAnchorCalldata(String(tx.input ?? ""));
  if (!parsed) return { status: "mismatch", detail: "calldata is not vet402-anchor:v1" };
  if (parsed.day !== day) return { status: "mismatch", detail: `calldata day ${parsed.day} is not ${day}` };
  if (parsed.root !== dayRoot) return { status: "mismatch", detail: `calldata root ${parsed.root} is not the recomputed ${dayRoot}` };
  let anchoredAtMs: number | null = null;
  if (tx.blockNumber) {
    const block = (await rpc("eth_getBlockByNumber", [tx.blockNumber, false])) as { timestamp?: string } | null;
    if (block?.timestamp) anchoredAtMs = Number(BigInt(block.timestamp)) * 1000;
  }
  return {
    status: "on_chain",
    detail: `tx ${txHash} from ${expectedSigner} carries ${day}:${dayRoot}${anchoredAtMs ? ` (block time ${new Date(anchoredAtMs).toISOString()})` : ""}`,
    commitments: parsed.commitments,
    anchoredAtMs,
    nonce: typeof tx.nonce === "string" ? Number(BigInt(tx.nonce)) : null,
    block: tx.blockNumber ? Number(BigInt(tx.blockNumber)) : null,
  };
}

/** JSON-RPC をまとめて叩く関数（配列で送る）。結果は calls と同じ順。試験では差し替える。 */
export type JsonRpcBatch = (calls: readonly { method: string; params: unknown[] }[]) => Promise<unknown[]>;

/** 1 回ずつ叩く関数から、まとめ叩きの形を作る（試験用）。 */
export function batchFromRpc(rpc: JsonRpc): JsonRpcBatch {
  return (calls) => Promise.all(calls.map((c) => rpc(c.method, c.params)));
}

/** まとめ叩きから 1 回ずつ叩く関数を作る（同じ速さの制限の下で送るため）。 */
export function rpcFromBatch(batch: JsonRpcBatch): JsonRpc {
  return async (method, params) => (await batch([{ method, params }]))[0];
}

const rateLimited = (e: { code?: number; message?: string } | undefined) => e?.code === -32007 || /limit|too many/i.test(String(e?.message ?? ""));

/**
 * JSON-RPC を配列で送る。公開の Base RPC（mainnet.base.org）は要素ごとに数えて 1 秒 25 件までで、超えた要素は -32007 を返し、
 * 200 件の配列は HTTP 429 になる（2026-12-08 に確かめた）。だから直近 intervalMs に送る要素を chunk 件までに抑え、制限で落ちた要素だけ待って送り直す。
 */
export function fetchJsonRpcBatch(url: string, opts: { chunk?: number; intervalMs?: number; maxTries?: number } = {}): JsonRpcBatch {
  const chunk = opts.chunk ?? 20;
  const interval = opts.intervalMs ?? 1000;
  const maxTries = opts.maxTries ?? 8;
  let id = 0;
  const sent: { at: number; n: number }[] = []; // 直近 intervalMs に送った要素の数（要素ごとに数える制限に合わせる）
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const pace = async (n: number) => {
    for (;;) {
      const now = Date.now();
      while (sent.length > 0 && sent[0].at <= now - interval) sent.shift();
      const inWindow = sent.reduce((a, x) => a + x.n, 0);
      if (inWindow + n <= chunk || sent.length === 0) break;
      await sleep(sent[0].at + interval - now + 1);
    }
    sent.push({ at: Date.now(), n });
  };
  return async (calls) => {
    const out: unknown[] = new Array(calls.length).fill(null);
    let todo = calls.map((_, i) => i);
    for (let attempt = 0; todo.length > 0; attempt += 1) {
      if (attempt >= maxTries) throw new Error(`the RPC kept rate-limiting ${todo.length} call(s) after ${maxTries} tries (use --rpc with your own Base node)`);
      if (attempt > 0) await sleep(interval * attempt);
      const again: number[] = [];
      for (let s = 0; s < todo.length; s += chunk) {
        const part = todo.slice(s, s + chunk);
        const ids = part.map(() => ++id);
        await pace(part.length);
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(part.map((i, j) => ({ jsonrpc: "2.0", id: ids[j], method: calls[i].method, params: calls[i].params }))),
        });
        if (res.status === 429) {
          again.push(...part);
          continue;
        }
        if (!res.ok) throw new Error(`batch of ${part.length} -> HTTP ${res.status}`);
        const body = (await res.json()) as unknown;
        if (!Array.isArray(body)) {
          const err = (body as { error?: { code?: number; message?: string } } | null)?.error;
          if (rateLimited(err)) {
            again.push(...part);
            continue;
          }
          throw new Error(`the RPC does not answer JSON-RPC batches (${err?.message ?? "not an array"})`);
        }
        const byId = new Map((body as { id?: number; result?: unknown; error?: { code?: number; message?: string } }[]).map((r) => [r.id, r]));
        part.forEach((i, j) => {
          const r = byId.get(ids[j]);
          if (!r || (r.error && rateLimited(r.error))) again.push(i);
          else if (r.error) throw new Error(`${calls[i].method} -> ${r.error.message ?? "rpc error"}`);
          else out[i] = r.result ?? null;
        });
      }
      todo = again;
    }
    return out;
  };
}

type RawTx = { hash?: string; from?: string; to?: string | null; input?: string; value?: string; nonce?: string; blockNumber?: string | null };
/** 刻む財布の 1 つの取引を読んだ形。anchor は「自分宛て・value 0・vet402-anchor:v1 の calldata」のときだけ。 */
type SignerTx = { hash: string; nonce: number; block: number; succeeded: boolean; anchor: { day: string; root: string } | null };

const hexNum = (v: unknown): number => Number(BigInt(String(v)));
const hexOfNum = (n: number) => `0x${n.toString(16)}`;
const isSignerAddr = (a: unknown, signer: string) => String(a ?? "").toLowerCase() === signer.toLowerCase();

function signerTxOf(tx: RawTx, receipt: { status?: string } | null, signer: string): SignerTx | null {
  if (!tx.hash || typeof tx.nonce !== "string" || !tx.blockNumber || !isSignerAddr(tx.from, signer)) return null;
  // 受領（receipt）が null の取引を失敗として扱うと、成功した 2 本目を「隙間」に見せられる。読めなければ止める。
  if (!receipt) throw new RpcUnreadableError(`the RPC returned no receipt for ${tx.hash} (nonce ${hexNum(tx.nonce)} of ${signer})`);
  const shaped = isSignerAddr(tx.to, signer) && (tx.value === undefined || BigInt(tx.value) === 0n);
  const parsed = shaped ? parseAnchorCalldata(String(tx.input ?? "")) : null;
  return {
    hash: tx.hash.toLowerCase(),
    nonce: hexNum(tx.nonce),
    block: hexNum(tx.blockNumber),
    succeeded: receipt?.status === "0x1",
    anchor: parsed ? { day: parsed.day, root: parsed.root } : null,
  };
}

/** 照合の結果。pending は「一覧に未登録の末尾の刻印があり、その刻印から PENDING_LISTING_HOURS 以内」（retry・exit 4）。 */
export type HistoryResult = { status: "pass" | "mismatch" | "pending" | "error"; detail: string; start?: number };

/** 一覧に載っていない末尾の刻印を待つ長さ（その刻印のブロック時刻から）。一覧は CDN に最大 3 時間残る。過ぎれば失敗。 */
export const PENDING_LISTING_HOURS = 4;

/** 財布ごとの結果を 1 つにする。悪い方を取る（mismatch・error・pending・pass の順）。start は確かめている日を受け持つ財布の始まり。 */
function mergeSignerHistoryResults(results: readonly HistoryResult[], owner: number): HistoryResult {
  const pick = (status: HistoryResult["status"]) => results.find((r) => r.status === status);
  const mismatch = pick("mismatch");
  if (mismatch) return mismatch;
  const error = pick("error");
  if (error) return error;
  const pending = pick("pending");
  if (pending) return pending;
  if (results.length === 1) return results[0]!;
  const detail = results
    .map((r) => r.detail)
    .filter((d) => d.length > 0)
    .join("; ");
  return { status: "pass", detail, start: results[owner]?.start };
}

/**
 * 照合の始まる nonce（fromNonce と、一覧の fromDay の刻印の nonce の小さい方。fromNonce は固定の 117 で、後ろへはずらせない）から、
 * 刻む財布の今の nonce − 1 まで、
 * 全 nonce の取引を Base で特定し、どれも次のどれかであることを確かめる（一覧 1 つで全部が説明できるか）:
 *   a. 成功した刻印で、calldata の日と root が一覧のその日の root と一致する（一覧の載せる tx そのもの）
 *   b. 一覧の日と同じ日・同じ root の重複の刻印（何も変えないので許す。2026-08-14 の nonce 102 と同じ型）
 *   c. 刻印の calldata を持つ失敗した取引（何も刻まないので隙間として許す）
 *   d. 一覧で最後に刻印のある日より後の日の、一覧に未登録の刻印 → pending（ブロック時刻から PENDING_LISTING_HOURS を過ぎれば mismatch）
 * それ以外（root の食い違い・刻印でない取引・一覧の途中にある未登録の日の刻印・一覧が載せる tx が範囲に無い）は mismatch。
 * 同じ日に root の違う刻印が 2 本あれば、一覧がどちらを載せても、もう 1 本が a にも b にも当たらず mismatch になる
 * （確かめる人ごとに一覧を出し分けても、どの一覧でも落ちる）。
 * tx を nonce で引く RPC は無いので、一覧の tx を手がかりに置き、残りの nonce はブロックごとの nonce を並べて二分探索する（配列でまとめて叩く）。
 */
export async function checkSignerHistory(input: {
  fromDay: string;
  /** 始まりの下限（固定の 117）。省くと NONCE_CHECK_FROM_NONCE。一覧はこれより後ろへ始まりをずらせない。 */
  fromNonce?: number | null;
  /** fromNonce の刻印のあるブロック（探す幅を狭める手がかり。違っていても答えは変わらない）。 */
  fromBlockHint?: number | null;
  anchors: readonly DayHead[];
  batch: JsonRpcBatch;
  nowMs: number;
  /** 確かめている日と、日のバイト列から作り直した root。Base にその日の刻印が別の root であれば、一覧に関わらず mismatch。 */
  day?: string;
  dayRoot?: string;
  signers?: readonly AnchorSignerRow[];
}): Promise<HistoryResult> {
  try {
    const signers = input.signers ?? ANCHOR_SIGNERS;
    validateAnchorSigners(signers);
    const results: HistoryResult[] = [];
    for (let i = 0; i < signers.length; i += 1) {
      results.push(await checkSignerHistoryForWallet(input, signers[i]!, i, signers));
    }
    return mergeSignerHistoryResults(results, input.day === undefined ? 0 : signers.indexOf(anchorSignerFor(input.day, signers)));
  } catch (e) {
    if (e instanceof RpcUnreadableError) return { status: "error", detail: e.message };
    throw e;
  }
}

async function checkSignerHistoryForWallet(
  input: Parameters<typeof checkSignerHistory>[0],
  signerRow: AnchorSignerRow,
  signerIndex: number,
  signers: readonly AnchorSignerRow[],
): Promise<HistoryResult> {
  const { fromDay, batch } = input;
  const signer = signerRow.address;
  const bad = (detail: string): HistoryResult => ({ status: "mismatch", detail });
  const listed = new Map<string, { tx: string; root: string }>();
  for (const a of input.anchors) {
    if (!a.anchoredTx) continue;
    if (listed.has(a.day)) return bad(`vet402 lists two anchors for ${a.day}`);
    listed.set(a.day, { tx: String(a.anchoredTx).toLowerCase(), root: String(a.rootHash ?? "").toLowerCase() });
  }
  const lastListedDay = [...listed.keys()].sort().pop() ?? null;
  // 一覧が照合の始まる日まで届いていなければ照合できない（届かない一覧で落とすと、正直な vet402 でも全員が失敗する）。
  if (signerIndex === 0) {
    const oldestRow = input.anchors.map((a) => a.day).sort()[0] ?? null;
    const reachDay = fromDay < NONCE_CHECK_FROM_DAY ? fromDay : NONCE_CHECK_FROM_DAY;
    if (oldestRow === null || oldestRow > reachDay) {
      return { status: "error", detail: `vet402's /anchors list does not reach back to ${reachDay} (oldest row: ${oldestRow ?? "none"}); ask with from=${reachDay}` };
    }
  }

  const [latestHex] = await batch([{ method: "eth_blockNumber", params: [] }]);
  const latest = hexNum(latestHex ?? "0x0");
  const [endHex] = await batch([{ method: "eth_getTransactionCount", params: [signer, hexOfNum(latest)] }]);
  const end = hexNum(endHex ?? "0x0");

  // 後の財布は、まだ何も送っていない日がある。前の財布（始まりが過去の固定の nonce）には許さない。
  if (signerIndex > 0 && end <= signerRow.fromNonce) {
    for (const [d] of listed) {
      if (ownsAnchorDay(d, signerRow)) {
        return bad(`the anchor vet402 lists for ${d} (${listed.get(d)!.tx}) but ${signer} has sent no transactions from nonce ${signerRow.fromNonce} yet`);
      }
    }
    return { status: "pass", detail: "", start: signerRow.fromNonce };
  }

  // 一覧の tx（fromDay から後の日）を手がかりに読む。どれも範囲の中の、その日の成功した刻印でなければならない。
  const known = new Map<number, SignerTx>();
  const hinted = [...listed.entries()].filter(([d]) => d >= fromDay);
  const hintRes = await batch(hinted.flatMap(([, v]) => [
    { method: "eth_getTransactionByHash", params: [v.tx] },
    { method: "eth_getTransactionReceipt", params: [v.tx] },
  ]));
  const listedTx = new Map<string, SignerTx>();
  hinted.forEach(([d, v], i) => {
    const owner = anchorSignerFor(d, signers).address;
    const raw = hintRes[2 * i] as RawTx | null;
    const t = raw ? signerTxOf({ ...raw, hash: v.tx }, hintRes[2 * i + 1] as { status?: string } | null, owner) : null;
    if (t) listedTx.set(d, t);
  });
  for (const [d, v] of hinted) {
    if (!ownsAnchorDay(d, signerRow)) continue;
    const owner = anchorSignerFor(d, signers).address;
    const t = listedTx.get(d);
    if (!t || !t.succeeded || t.anchor?.day !== d) return bad(`the anchor vet402 lists for ${d} (${v.tx}) is not a successful anchor of ${d} from ${owner}`);
  }
  // 始まりは固定の nonce と一覧の fromDay の刻印の小さい方。一覧が始まりを後ろへずらして 2 本目を範囲の外へ出せない。
  // 一覧の fromDay の刻印で始まりを前へ広げられるのは、fromDay が NONCE_CHECK_FROM_DAY より前のときだけ。
  // 直接呼ばれても固定の nonce より後ろへはずらせない（確認役 5 回目 N3）。
  const floor =
    signerIndex === 0 ? Math.min(input.fromNonce ?? signerRow.fromNonce, NONCE_CHECK_FROM_NONCE) : signerRow.fromNonce;
  const listedStart = signerIndex === 0 && fromDay < NONCE_CHECK_FROM_DAY ? listedTx.get(fromDay)?.nonce ?? null : null;
  const start = listedStart === null ? floor : Math.min(floor, listedStart);
  if (end <= start) return bad(`the signer's nonce now is ${end}, not past the starting anchor (nonce ${start})`);
  for (const [d, t] of listedTx) {
    if (!ownsAnchorDay(d, signerRow)) continue;
    if (t.nonce < start || t.nonce >= end) return bad(`the anchor vet402 lists for ${d} has nonce ${t.nonce}, outside the checked range ${start}..${end - 1}`);
    known.set(t.nonce, t);
  }

  // 残りの nonce を二分探索で探す。count(b) = ブロック b までに財布が送った数。nonce k は count(b) > k となる最初のブロックにある。
  // 不変条件 count(lo) <= k < count(hi)。lo = -1 は「最初のブロックの前」（count 0）。
  const missing: number[] = [];
  for (let k = start; k < end; k += 1) if (!known.has(k)) missing.push(k);
  if (missing.length > 0) {
    const knownSorted = [...known.values()].sort((x, y) => x.nonce - y.nonce);
    const bounds = new Map<number, { lo: number; hi: number }>();
    const hint = signerIndex === 0 ? input.fromBlockHint ?? signerRow.fromBlock : signerRow.fromBlock;
    let hintOk = false;
    if (hint !== null && hint > 0) {
      const [c] = await batch([{ method: "eth_getTransactionCount", params: [signer, hexOfNum(hint - 1)] }]);
      hintOk = hexNum(c ?? "0x0") <= start;
    }
    for (const k of missing) {
      const below = knownSorted.filter((t) => t.nonce < k).pop();
      const above = knownSorted.find((t) => t.nonce > k);
      bounds.set(k, { lo: below ? below.block - 1 : hintOk ? hint! - 1 : -1, hi: above ? above.block : latest });
    }
    const counts = new Map<number, number>([[-1, 0]]);
    for (;;) {
      const open = [...bounds.entries()].filter(([, b]) => b.hi - b.lo > 1);
      if (open.length === 0) break;
      const mids = [...new Set(open.map(([, b]) => Math.floor((b.lo + b.hi) / 2)))].filter((m) => !counts.has(m));
      const res = await batch(mids.map((m) => ({ method: "eth_getTransactionCount", params: [signer, hexOfNum(m)] })));
      mids.forEach((m, i) => counts.set(m, hexNum(res[i] ?? "0x0")));
      for (const [k, b] of open) {
        const mid = Math.floor((b.lo + b.hi) / 2);
        if (counts.get(mid)! > k) b.hi = mid;
        else b.lo = mid;
      }
    }
    const blocks = [...new Set([...bounds.values()].map((b) => b.hi))];
    const blockRes = await batch(blocks.map((b) => ({ method: "eth_getBlockByNumber", params: [hexOfNum(b), true] })));
    const found: RawTx[] = [];
    for (const k of missing) {
      const b = bounds.get(k)!.hi;
      const txs = (blockRes[blocks.indexOf(b)] as { transactions?: unknown[] } | null)?.transactions ?? [];
      const t = txs.find(
        (x): x is RawTx =>
          typeof x === "object" &&
          x !== null &&
          isSignerAddr((x as RawTx).from, signer) &&
          typeof (x as RawTx).nonce === "string" &&
          hexNum((x as RawTx).nonce) === k,
      );
      if (!t || !t.hash) throw new Error(`nonce ${k} of ${signer} not found in block ${b}`);
      found.push({ ...t, blockNumber: t.blockNumber ?? hexOfNum(b) });
    }
    const receipts = await batch(found.map((t) => ({ method: "eth_getTransactionReceipt", params: [t.hash] })));
    found.forEach((t, i) => {
      const s = signerTxOf(t, receipts[i] as { status?: string } | null, signer);
      if (s) known.set(s.nonce, s);
    });
  }

  // 全 nonce を分ける。
  const describe = (t: SignerTx) =>
    `nonce ${t.nonce} (${t.hash}) is ${t.succeeded ? "a successful" : "a failed"} ${t.anchor ? `anchor of ${t.anchor.day}:${t.anchor.root}` : "transaction that is not an anchor"}`;
  // 始まりの nonce の取引の日（startDay）。これより前の日の刻印が始まりの後にあるとき、その日の元の刻印は照合の範囲の外にある。
  // 許すのは「一覧のその日の root と同じ root で、一覧がその日に載せる tx が範囲より前（nonce < start）にあり、Base で
  // その日・その root の成功した刻印だと確かめられた」ときだけ（2026-08-14 の nonce 102 の同じ root の重複がこの型）。
  // それ以外は範囲の外の日を刻み直したもの（確認役 5 回目 N2b）。6 回目 B1: 正直な 08-14 の重複を落としていたので直した。
  const startDayRaw = known.get(start)?.anchor?.day ?? NONCE_CHECK_FROM_DAY;
  const startDay = startDayRaw < NONCE_CHECK_FROM_DAY ? startDayRaw : NONCE_CHECK_FROM_DAY;
  const originals = new Map<string, SignerTx | null>();
  const originalOf = async (day: string, tx: string): Promise<SignerTx | null> => {
    if (originals.has(day)) return originals.get(day)!;
    const [raw, rc] = await batch([
      { method: "eth_getTransactionByHash", params: [tx] },
      { method: "eth_getTransactionReceipt", params: [tx] },
    ]);
    if (raw && rc === null) throw new RpcUnreadableError(`the RPC returned no receipt for ${tx}`);
    const o = raw ? signerTxOf({ ...(raw as RawTx), hash: tx }, rc as { status?: string } | null, signer) : null;
    originals.set(day, o);
    return o;
  };
  let listedCount = 0;
  let dupCount = 0;
  let failedCount = 0;
  const pending: SignerTx[] = [];
  for (let k = start; k < end; k += 1) {
    const t = known.get(k);
    if (!t) return bad(`nonce ${k} of ${signer} not readable on Base`);
    if (!t.anchor) return bad(`${describe(t)} (the anchor wallet sends only anchors)`);
    if (!ownsAnchorDay(t.anchor.day, signerRow)) {
      return bad(`${describe(t)}, but ${signer} does not anchor days outside its assigned range`);
    }
    if (!t.succeeded) {
      failedCount += 1;
      continue;
    }
    if (t.anchor.day < startDay) {
      const row = listed.get(t.anchor.day);
      const orig = row && row.tx !== t.hash.toLowerCase() ? await originalOf(t.anchor.day, row.tx) : null;
      const sameRootDup =
        row !== undefined && row.root === t.anchor.root && orig !== null && orig.succeeded && orig.nonce < start &&
        orig.anchor?.day === t.anchor.day && orig.anchor.root === row.root;
      if (!sameRootDup) {
        return bad(`${describe(t)}, an anchor of a day before ${startDay} sent after the starting anchor (nonce ${start}) that is not a same-root copy of that day's earlier anchor; a day outside the checked range was anchored again`);
      }
      dupCount += 1;
      continue;
    }
    if (input.day !== undefined && input.dayRoot !== undefined && t.anchor.day === input.day && t.anchor.root !== input.dayRoot.toLowerCase()) {
      return bad(`${describe(t)}: Base has an anchor of ${input.day} with another root than the day bytes you were served (${input.dayRoot})`);
    }
    const row = listed.get(t.anchor.day);
    if (row) {
      if (t.anchor.root !== row.root) return bad(`${describe(t)}, but vet402's list gives ${t.anchor.day} the root ${row.root} (a second anchor of that day with another root)`);
      if (t.hash === row.tx) listedCount += 1;
      else dupCount += 1;
      continue;
    }
    if (lastListedDay !== null && t.anchor.day <= lastListedDay) {
      return bad(`${describe(t)}, but vet402 has not registered this anchor in its list (no anchoredTx for ${t.anchor.day}, and the list has later anchored days up to ${lastListedDay})`);
    }
    pending.push(t);
  }
  const summary = `every signer transaction from nonce ${start} to ${end - 1} is explained by vet402's list: ${listedCount} listed anchor(s), ${dupCount} same-root duplicate(s), ${failedCount} failed anchor attempt(s)`;
  if (pending.length === 0) return { status: "pass", detail: summary, start };
  const blockRes = await batch(pending.map((t) => ({ method: "eth_getBlockByNumber", params: [hexOfNum(t.block), false] })));
  for (const [i, t] of pending.entries()) {
    const ts = (blockRes[i] as { timestamp?: string } | null)?.timestamp;
    const atMs = ts ? hexNum(ts) * 1000 : null;
    if (atMs === null || input.nowMs - atMs > PENDING_LISTING_HOURS * 3_600_000) {
      return bad(`${describe(t)}, but vet402 has not registered this anchor in its list ${PENDING_LISTING_HOURS}h after its block time${atMs ? ` ${new Date(atMs).toISOString()}` : " (unreadable)"}`);
    }
  }
  return {
    status: "pending",
    start,
    detail: `${summary}; ${pending.length} newer anchor(s) on Base are not in the list yet (${pending.map((t) => `nonce ${t.nonce} for ${t.anchor!.day}`).join(", ")})`,
  };
}

/** calldata の commitments の指紋が、vet402 の公開する指紋の一覧にあるか。今の文書の指紋はこの CLI が sha256 を取り直す。 */
export function checkCommitments(fingerprint: string, published: { hash?: string; canonicalJson?: string; history?: { hash?: string }[] }): Check {
  const current = typeof published.canonicalJson === "string" ? shaHex(published.canonicalJson) : null;
  const currentOk = current !== null && current === published.hash;
  const listed = new Set([...(published.history ?? []).map((h) => String(h.hash ?? "").toLowerCase()), ...(currentOk && current ? [current] : [])]);
  const pass = currentOk && listed.has(fingerprint);
  return {
    name: "commitments",
    pass,
    detail: !currentOk ? "the served commitments document does not hash to its own fingerprint" : pass ? `fingerprint ${fingerprint} is published` : `fingerprint ${fingerprint} on Base is not in the published list`,
  };
}

/** 最後の行と exit コード。 */
export function finalVerdict(
  bundleOk: boolean,
  anchor: BaseAnchorResult | null,
  requireOnchain: boolean,
  opts: {
    day?: string;
    extraOk?: boolean;
    heldChecked?: boolean;
    nowMs?: number;
    listPending?: boolean;
    /** 値が読めなかった理由（RPC が null を返したなど）。あれば error（exit 1）。 */
    error?: string | null;
    /** 刻印が無い日について、刻む財布の全 tx を見て Base にもその日の刻印が無いと確かめた（照合の始まる nonce）。 */
    noAnchorSinceNonce?: number | null;
  } = {},
): { line: string; code: number } {
  if (!bundleOk || (anchor !== null && anchor.status === "mismatch") || opts.extraOk === false) return { line: "mismatch", code: 1 };
  if (opts.error) return { line: `error (${opts.error})`, code: 1 };
  if (anchor === null) return { line: "mismatch", code: 1 };
  if (opts.listPending) {
    return {
      line: `retry (vet402's anchor list is older than Base; an anchor is on Base but not listed yet. Try again in a few hours; it fails if still unlisted ${PENDING_LISTING_HOURS}h after that anchor)`,
      code: 4,
    };
  }
  const dayEnd = opts.day ? Date.parse(`${opts.day}T00:00:00Z`) + 86_400_000 : null;
  const copyNote = opts.heldChecked ? "" : ", receipt as vet402 serves it now, not compared with a copy you saved";
  if (anchor.status === "on_chain") {
    const notes: string[] = [];
    if (anchor.anchoredAtMs !== null && dayEnd !== null) {
      const hours = (anchor.anchoredAtMs - dayEnd) / 3_600_000;
      if (hours > LATE_ANCHOR_HOURS) notes.push(`, anchored ${hours.toFixed(1)}h after the day ended`);
    }
    return { line: `ok (on-chain${notes.join("")}${copyNote})`, code: 0 };
  }
  // 刻印が無い: 日の終わりから MAX_UNANCHORED_HOURS を過ぎていれば ok を出さない（刻印を出さないだけで ok を出させない）。
  const now = opts.nowMs ?? Date.now();
  if (dayEnd !== null && now - dayEnd > MAX_UNANCHORED_HOURS * 3_600_000) {
    return { line: `fail (not anchored on Base within ${MAX_UNANCHORED_HOURS}h of the day's end)`, code: 3 };
  }
  const scanned =
    typeof opts.noAnchorSinceNonce === "number"
      ? `; Base has no anchor of this day from the anchor wallet since nonce ${opts.noAnchorSinceNonce}`
      : "; Base was not searched for an anchor of this day";
  return {
    line: `ok (not yet anchored on Base${copyNote}) — the day root was checked against vet402's own /anchors only, not against Base${scanned}`,
    code: requireOnchain ? 2 : 0,
  };
}

/**
 * 2026-12-09: 証明の API が not_covered（その日の payload に merkle-root の行が無い・PROOF_FROM_DAY より前の日）と答えたときの
 * 最後の行と exit コード。error（値が読めなかった・exit 1）と区別する。この CLI では確かめられない日であって、偽物の証拠ではない。
 * 受領証の行（purchase-receipt:v1）は scripts/verify-receipt.ts で日の payload と照らせる。
 */
export const NOT_COVERED_EXIT = 5;
export function notCoveredVerdict(status: number, body: unknown): { line: string; code: number } | null {
  if (status !== 404 || typeof body !== "object" || body === null) return null;
  const b = body as { error?: unknown; day?: unknown };
  if (b.error !== "not_covered") return null;
  const day = typeof b.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.day) ? b.day : null;
  return {
    line: `not_covered (${day ? `${day} is` : "the day is"} before ${proofFromDay()}, when the day payload began to carry a merkle-root line; this CLI cannot check it. Check the purchase-receipt line in the day payload with scripts/verify-receipt.ts instead)`,
    code: NOT_COVERED_EXIT,
  };
}

/** 照合していないことの一覧（毎回出す）。 */
export function notCheckedNote(nonceChecked: boolean): string {
  const items = ["the RPC itself is trusted (use --rpc with your own Base node)"];
  if (!nonceChecked) items.unshift(`that this is the only Base anchor for the day (every transaction of the anchor wallet is checked only for days from ${NONCE_CHECK_FROM_DAY} with an anchor on Base, against the list vet402 served)`);
  return `NOTE not checked: ${items.join("; ")}`;
}

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

/** 保存した受領証の写しを読む。served の形（{ receipt, receipt_sha256, signature }）でも本文だけでもよい。 */
export function loadHeldReceiptBody(path: string): Record<string, unknown> {
  const doc = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  const body = typeof doc.receipt === "object" && doc.receipt !== null ? (doc.receipt as Record<string, unknown>) : doc;
  if (body.type !== "purchase_receipt.v1") throw new Error(`${path} is not a purchase_receipt.v1`);
  return body;
}

/** --nonce-check-from <YYYY-MM-DD>（財布の全 tx を確かめ始める日を前へ広げる。後ろへはずらせない）。 */
export function parseNonceCheckFrom(v: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error("--nonce-check-from must be YYYY-MM-DD");
  return v;
}

/** 自分で保存した鍵の束（JWKS の形）を固定の鍵として読む。 */
export function loadTrustedKeyFile(path: string): PinnedKey[] {
  const jwks = JSON.parse(readFileSync(path, "utf8")) as { keys?: Jwk[] & { valid_from?: string | null; valid_until?: string | null }[] };
  return (jwks.keys ?? [])
    .filter((k) => typeof k.kid === "string" && typeof k.x === "string")
    .map((k) => {
      const w = k as Jwk & { valid_from?: string | null; valid_until?: string | null };
      return { kid: w.kid, x: w.x as string, valid_from: w.valid_from ?? null, valid_until: w.valid_until ?? null };
    });
}

export type CommitmentsDoc = Parameters<typeof checkCommitments>[1];

/** 取ってきた材料と RPC で全部を確かめ、出す行と exit コードを返す（run と試験が同じ道を通る）。 */
export async function verifyAll(input: {
  purchaseId: string;
  bundle: ProofBundle;
  servedJwks: { keys: Jwk[] } | null;
  dayPayload: string;
  head: DayHead | null;
  rpc: JsonRpc;
  requireOnchain: boolean;
  pinnedKeys?: readonly PinnedKey[];
  dailyKeys?: readonly DailyRecordPinnedKey[];
  dailySignature?: DailySignatureDoc | null;
  getCommitments: () => Promise<CommitmentsDoc>;
  heldReceipt?: HeldReceipt | null;
  /** 財布の全 tx を照らす /anchors の一覧（照合の始まる日から今まで）。無ければ確かめない（NOTE に出す）。 */
  anchors?: readonly DayHead[];
  /** 配列でまとめて叩く RPC。無ければ rpc を 1 回ずつ叩く。 */
  rpcBatch?: JsonRpcBatch;
  /** 刻む財布の一覧。試験だけが渡す（既定は固定の ANCHOR_SIGNERS）。 */
  signers?: readonly AnchorSignerRow[];
  nonceCheckFromDay?: string;
  nowMs?: number;
}): Promise<{ lines: string[]; code: number; verdict: string }> {
  const lines: string[] = [];
  const r = verifyProofBundle(input);
  for (const c of r.checks) lines.push(`${c.pass ? "PASS" : "FAIL"} ${c.name} ${c.detail}`);
  let dailyFailed = false;
  let bundleOk = r.ok;
  if (input.dailyKeys && input.dailyKeys.length > 0 && !nodeSupportsMldsa65()) {
    lines.push("SKIP daily_record_signature this Node cannot check ML-DSA-65 (24.7 or newer can)");
    bundleOk = false;
    dailyFailed = true;
  } else if (input.dailyKeys && input.dailyKeys.length > 0) {
    const payloadLines = input.dayPayload.split("\n");
    const receiptLines = payloadLines
      .filter((l) => l.startsWith(RECEIPT_LINE))
      .map((l) => l.slice(RECEIPT_LINE.length));
    const rebuilt = receiptLines.every((h) => HEX64.test(h)) ? merkleRootOf(receiptLines) : null;
    const dailyChecks = verifyDailyRecordChecks({
      daily: input.dailySignature ?? null,
      dailyKeys: input.dailyKeys,
      head: input.head,
      bundle: input.bundle,
      receiptLineCount: receiptLines.length,
      rootLineCount: payloadLines.filter((l) => l.startsWith(ROOT_LINE)).length,
      rebuiltMerkle: rebuilt,
      dayPayload: input.dayPayload,
    });
    for (const c of dailyChecks) lines.push(`${c.pass ? "PASS" : "FAIL"} ${c.name} ${c.detail}`);
    dailyFailed = dailyChecks.some((c) => !c.pass);
    bundleOk = bundleOk && !dailyFailed;
  }
  let anchor: BaseAnchorResult | null = null;
  let extraOk = true;
  let nonceChecked = false;
  let listPending = false;
  let error: string | null = null;
  let noAnchorSinceNonce: number | null = null;
  if (bundleOk) {
    try {
      anchor = await verifyBaseAnchor({ txHash: input.head?.anchoredTx, day: input.bundle.day, dayRoot: r.dayRoot, rpc: input.rpc, signers: input.signers });
      const tag = anchor.status === "on_chain" ? "PASS" : anchor.status === "mismatch" ? "FAIL" : "SKIP";
      lines.push(`${tag} base_anchor ${anchor.detail}`);
      if (anchor.status === "on_chain" && anchor.commitments) {
        const c = checkCommitments(anchor.commitments, await input.getCommitments());
        lines.push(`${c.pass ? "PASS" : "FAIL"} ${c.name} ${c.detail}`);
        extraOk = extraOk && c.pass;
      }
      // 照合の始まる日は NONCE_CHECK_FROM_DAY より後へはずらせない（後ろへずらすと、その前に置いた 2 本目が範囲の外に出る）。
      const asked = input.nonceCheckFromDay ?? NONCE_CHECK_FROM_DAY;
      const from = asked < NONCE_CHECK_FROM_DAY ? asked : NONCE_CHECK_FROM_DAY;
      // 一覧が「この日は刻印なし」と言うとき（anchoredTx が null）も走らせる。刻印を一覧から隠しただけで ok を出させない。
      const scan = input.anchors && (anchor.status === "not_anchored" || (anchor.status === "on_chain" && input.bundle.day >= from));
      if (scan && input.anchors) {
        const c = await checkSignerHistory({
          fromDay: from,
          fromNonce: NONCE_CHECK_FROM_NONCE,
          fromBlockHint: NONCE_CHECK_FROM_BLOCK,
          anchors: input.anchors,
          batch: input.rpcBatch ?? batchFromRpc(input.rpc),
          nowMs: input.nowMs ?? Date.now(),
          day: input.bundle.day,
          dayRoot: r.dayRoot,
          signers: input.signers,
        });
        const tag2 = c.status === "pass" ? "PASS" : c.status === "pending" ? "WAIT" : c.status === "error" ? "ERROR" : "FAIL";
        lines.push(`${tag2} anchor_nonce ${c.detail}`);
        extraOk = extraOk && c.status !== "mismatch";
        if (c.status === "error") error = c.detail;
        nonceChecked = c.status === "pass" && anchor.status === "on_chain";
        listPending = c.status === "pending";
        if (c.status === "pass" && anchor.status === "not_anchored") {
          noAnchorSinceNonce = c.start ?? NONCE_CHECK_FROM_NONCE;
        }
      }
    } catch (e) {
      if (!(e instanceof RpcUnreadableError)) throw e;
      lines.push(`ERROR base_anchor ${e.message}`);
      error = e.message;
    }
  }
  // 封印の直後、/anchors の一覧が封印前のまま CDN に残り、その日の行が無い（head が null）。他の確かめが全部通り、
  // 一覧の最新日より後の日で、封印から STALE_LIST_AFTER_SEAL_HOURS 以内なら retry。過ぎれば従来どおり mismatch。
  if (!bundleOk && input.head === null && !dailyFailed) {
    const failed = r.checks.filter((c) => !c.pass).map((c) => c.name);
    const listMax = (input.anchors ?? []).reduce((m, a) => (a.day > m ? a.day : m), "");
    const sealMs = Date.parse(`${input.bundle.day}T00:00:00Z`) + 86_400_000 + SEAL_UTC_MINUTES * 60_000;
    const now = input.nowMs ?? Date.now();
    // まだ封印の時刻前なら、正直な vet402 は証明を出さない（未来の日の受領証で retry を続けさせない・6 回目 S6）。
    if (failed.length === 1 && failed[0] === "day_root" && input.bundle.day > listMax && now >= sealMs && now - sealMs <= STALE_LIST_AFTER_SEAL_HOURS * 3_600_000) {
      lines.push(notCheckedNote(false));
      const line = `retry (vet402's anchor list does not include ${input.bundle.day} yet; the day was sealed at 10:30 UTC and the list can be cached for up to 3h. Try again later; it fails if the day is still missing ${STALE_LIST_AFTER_SEAL_HOURS}h after the seal)`;
      lines.push(line);
      return { lines, code: 4, verdict: line };
    }
  }
  lines.push(notCheckedNote(nonceChecked));
  const v = finalVerdict(bundleOk, anchor, input.requireOnchain, {
    day: input.bundle.day,
    extraOk,
    heldChecked: r.heldChecked,
    nowMs: input.nowMs,
    listPending,
    error,
    noAnchorSinceNonce,
  });
  lines.push(v.line);
  return { lines, code: v.code, verdict: v.line };
}

export async function run(
  purchaseId: string,
  base: string,
  opts: {
    rpc?: JsonRpc;
    rpcBatch?: JsonRpcBatch;
    requireOnchain?: boolean;
    pinnedKeys?: readonly PinnedKey[];
    dailyKeys?: readonly DailyRecordPinnedKey[];
    heldReceipt?: HeldReceipt | null;
    nonceCheckFromDay?: string;
    /** 試験だけが渡す（コマンドの引数からは変えられない）。 */
    signers?: readonly AnchorSignerRow[];
  } = {},
): Promise<number> {
  // 写しがあれば、その写しの証明を頼む（出し直された後でも、写しそのものが日に入っていたかを確かめる）。
  const held = opts.heldReceipt ?? null;
  const heldSha = held?.body ? shaHex(PREFIX + jcs(held.body)) : held?.receiptSha256?.toLowerCase() ?? null;
  const q = heldSha ? `?receipt_sha256=${heldSha}` : "";
  const proofUrl = `${base}/api/v1/receipts/${encodeURIComponent(purchaseId)}/proof${q}`;
  const proofRes = await fetch(proofUrl);
  if (!proofRes.ok) {
    const text = await proofRes.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    const nc = notCoveredVerdict(proofRes.status, parsed);
    if (nc) {
      console.log(nc.line);
      return nc.code;
    }
    throw new Error(`${proofUrl} -> HTTP ${proofRes.status}: ${text.slice(0, 200)}`);
  }
  const bundle = (await proofRes.json()) as ProofBundle;
  const servedJwks = (await getJson(`${base}/.well-known/vet402-keys.json`).catch(() => null)) as { keys: Jwk[] } | null;
  const dayRes = await fetch(`${base}/api/v1/observatory/anchors/day?day=${encodeURIComponent(bundle.day)}`);
  if (!dayRes.ok) throw new Error(`anchors/day -> HTTP ${dayRes.status}`);
  const dayPayload = Buffer.from(await dayRes.arrayBuffer()).toString("utf8");
  // D と、財布の全 tx を照らし始める日の両方が入る幅を頼む。
  // /anchors は新しい日から最大 366 日分しか返さない。それより古い日は head が見つからない（最後の行は fail になる）。
  const asked = opts.nonceCheckFromDay ?? NONCE_CHECK_FROM_DAY;
  const from = asked < NONCE_CHECK_FROM_DAY ? asked : NONCE_CHECK_FROM_DAY;
  const oldest = bundle.day < from ? bundle.day : from;
  // from= で照合の始まる日から今までを頼む（days は 366 日で頭打ち。from= を知らない古いサーバのために days も送る）。
  const span = Math.min(366, Math.max(3, Math.ceil((Date.now() - Date.parse(`${oldest}T00:00:00Z`)) / 86_400_000) + 3));
  // ヘッドが遅れている間（anchors_head_stale・503）も本文は同じ形で封印済みの日を返す。この日の検算には使える。
  const anchorsRes = await fetch(`${base}/api/v1/observatory/anchors?days=${span}&from=${oldest}`);
  const anchorsBody = (await anchorsRes.json().catch(() => ({}))) as { anchors?: DayHead[]; error?: string };
  if (!Array.isArray(anchorsBody.anchors) || !(anchorsRes.ok || anchorsBody.error === "anchors_head_stale")) {
    throw new Error(`anchors -> HTTP ${anchorsRes.status} ${anchorsBody.error ?? ""}`);
  }
  if (anchorsBody.error) console.log(`INFO anchors ${anchorsBody.error} (the newest head is late; sealed days still verify)`);
  // 一覧が照合の始まる日まで届いていなければ、照合できない（届かない一覧で落とすと、正直な vet402 でも全員が失敗する）。
  const listedDays = anchorsBody.anchors.map((a) => a.day).sort();
  if (listedDays.length === 0 || listedDays[0] > from) {
    throw new Error(`vet402's /anchors did not return days back to ${from} (oldest returned: ${listedDays[0] ?? "none"}); the check of the anchor wallet cannot start`);
  }
  const head = anchorsBody.anchors.find((a) => a.day === bundle.day) ?? null;
  const dailyKeys = opts.dailyKeys ?? PINNED_DAILY_RECORD_KEYS;
  let dailySignature: DailySignatureDoc | null = null;
  if (dailyKeys.length > 0) {
    // 答えの daily_signature_url は開かない（行き先を vet402 の答えに決めさせない）。
    const sigUrl = `${base}/api/v1/observatory/anchors/signature?day=${encodeURIComponent(bundle.day)}`;
    const sigRes = await fetch(sigUrl);
    if (sigRes.ok) dailySignature = (await sigRes.json()) as DailySignatureDoc;
    else if (sigRes.status !== 404) throw new Error(`HTTP ${sigRes.status} from ${sigUrl}`);
  }
  const out = await verifyAll({
    purchaseId,
    bundle,
    servedJwks,
    dayPayload,
    head,
    rpc: opts.rpc ?? (opts.rpcBatch ? rpcFromBatch(opts.rpcBatch) : fetchJsonRpc(DEFAULT_BASE_RPC)),
    rpcBatch: opts.rpcBatch,
    requireOnchain: opts.requireOnchain === true,
    pinnedKeys: opts.pinnedKeys,
    dailyKeys,
    dailySignature,
    getCommitments: async () => (await getJson(`${base}/api/v1/commitments`)) as CommitmentsDoc,
    heldReceipt: held,
    anchors: anchorsBody.anchors,
    nonceCheckFromDay: opts.nonceCheckFromDay,
    signers: opts.signers,
  });
  for (const l of out.lines) console.log(l);
  return out.code;
}

if (process.argv[1] && /verify-proof\.ts$/.test(process.argv[1])) {
  const id = process.argv[2];
  if (!id || id.startsWith("--")) {
    console.error(
      "usage: npx tsx cli/verify-proof.ts <purchaseId> [--receipt-file receipt.json | --receipt-sha256 <hex>] [--base https://vet402.com] [--rpc https://mainnet.base.org] [--require-onchain] [--trust-key-file keys.json] [--daily-key-file daily-keys.json] [--nonce-check-from YYYY-MM-DD]",
    );
    process.exit(2);
  }
  const keyFile = arg("trust-key-file");
  const dailyKeyFile = arg("daily-key-file");
  const receiptFile = arg("receipt-file");
  const receiptSha = arg("receipt-sha256");
  const nonceFrom = arg("nonce-check-from");
  let heldReceipt: HeldReceipt | null = null;
  if (receiptFile || receiptSha) {
    if (receiptSha && !HEX64.test(receiptSha.toLowerCase())) {
      console.error("--receipt-sha256 must be 64 hex characters");
      process.exit(2);
    }
    heldReceipt = { body: receiptFile ? loadHeldReceiptBody(receiptFile) : null, receiptSha256: receiptSha ? receiptSha.toLowerCase() : null };
  }
  if (keyFile) console.log(`INFO signing keys pinned from ${keyFile} (not from vet402)`);
  const resolvedDailyKeys = dailyKeyFile ? loadDailyRecordKeyFile(dailyKeyFile) : PINNED_DAILY_RECORD_KEYS;
  if (resolvedDailyKeys.length > 0 && !nodeSupportsMldsa65()) {
    console.error("this Node cannot check ML-DSA-65 (24.7 or newer). Not a pass.");
    process.exit(1);
  }
  if (dailyKeyFile) console.log(`INFO daily record keys pinned from ${dailyKeyFile} (not from vet402)`);
  run(id, arg("base") ?? "https://vet402.com", {
    rpcBatch: fetchJsonRpcBatch(arg("rpc") ?? DEFAULT_BASE_RPC),
    requireOnchain: process.argv.includes("--require-onchain"),
    pinnedKeys: keyFile ? loadTrustedKeyFile(keyFile) : undefined,
    dailyKeys: resolvedDailyKeys,
    heldReceipt,
    nonceCheckFromDay: nonceFrom ? parseNonceCheckFrom(nonceFrom) : undefined,
  })
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(String(e));
      console.log("error");
      process.exit(1);
    });
}
