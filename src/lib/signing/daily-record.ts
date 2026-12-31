// ============================================================
// 日次台帳行（ledger_anchors）の ML-DSA-65 署名（FIPS 204・2026-12-31）。
// 封印した sealed_payload と公開 root を JCS 文に載せ、追記専用の表に残す。
// ============================================================
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { buildReceiptMerkleTree, dayCarriesMerkleRoot, readMerkleLinesFromPayload } from "@/lib/receipts/inclusion-proof";
import { jcsSerialize } from "@/lib/signing/jcs";
import { parseUtcDay } from "@/lib/signing/response-signature";
import { logServerWarnSafe } from "@/lib/util/log-safe";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const ALG = "ML-DSA-65" as const;
const MESSAGE_TYPE = "vet402-daily-record.v1" as const;
const SITE = "https://vet402.com";

export type DailyRecordMessage = {
  type: typeof MESSAGE_TYPE;
  day: string;
  root_hash: string;
  prev_root: string | null;
  merkle_root: string | null;
  leaf_count: number;
  merkle_root_in_payload: boolean;
};

type Exec = Pick<NonNullable<ReturnType<typeof getDb>>, "execute">;

type LoadedDailyKey = {
  privateKey: KeyObject;
  publicKey: KeyObject;
  kid: string;
  publicKeyRaw: Buffer;
};

let cachedKey: LoadedDailyKey | null | undefined;
let warnedMissingKey = false;

export function resetDailyRecordSigningCacheForTests(): void {
  cachedKey = undefined;
  warnedMissingKey = false;
}

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}

export function mldsa65SupportedInNode(): boolean {
  try {
    generateKeyPairSync("ml-dsa-65");
    return true;
  } catch {
    return false;
  }
}

function rawMldsaPublicKey(pub: KeyObject): Buffer | null {
  try {
    const jwk = pub.export({ format: "jwk" }) as JsonWebKey & { pub?: string; alg?: string };
    if (jwk.alg !== ALG || typeof jwk.pub !== "string") return null;
    const raw = Buffer.from(jwk.pub, "base64url");
    return raw.length === 1952 ? raw : null;
  } catch {
    return null;
  }
}

export function kidFromMldsaPublicKey(pub: KeyObject): string | null {
  const raw = rawMldsaPublicKey(pub);
  if (!raw) return null;
  return createHash("sha256").update(raw).digest("hex").slice(0, 16);
}

export function loadDailyRecordSigningKey(): LoadedDailyKey | null {
  if (cachedKey !== undefined) return cachedKey;
  const b64 = process.env.VET402_DAILY_RECORD_MLDSA_KEY?.trim();
  if (!b64) {
    cachedKey = null;
    return null;
  }
  if (!mldsa65SupportedInNode()) {
    if (!warnedMissingKey) {
      logServerWarnSafe("daily_record_signing", new Error("this Node does not support ML-DSA-65"));
      warnedMissingKey = true;
    }
    cachedKey = null;
    return null;
  }
  try {
    const der = Buffer.from(b64, "base64");
    const privateKey = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
    const publicKey = createPublicKey(privateKey);
    const publicKeyRaw = rawMldsaPublicKey(publicKey);
    const kid = publicKeyRaw ? kidFromMldsaPublicKey(publicKey) : null;
    if (!publicKeyRaw || !kid) {
      if (!warnedMissingKey) {
        logServerWarnSafe("daily_record_signing", new Error("VET402_DAILY_RECORD_MLDSA_KEY is not ML-DSA-65"));
        warnedMissingKey = true;
      }
      cachedKey = null;
      return null;
    }
    cachedKey = { privateKey, publicKey, kid, publicKeyRaw };
    return cachedKey;
  } catch {
    if (!warnedMissingKey) {
      logServerWarnSafe("daily_record_signing", new Error("VET402_DAILY_RECORD_MLDSA_KEY could not be loaded"));
      warnedMissingKey = true;
    }
    cachedKey = null;
    return null;
  }
}

export type MerkleFieldsResult =
  | { ok: true; merkle_root: string | null; leaf_count: number; merkle_root_in_payload: boolean }
  | { ok: false; reason: "merkle_line_mismatch" };

/** 封印バイト列の purchase-receipt 行から木を作り、merkle-root 行があれば一致を要求する。 */
export function merkleFieldsFromSealedPayload(sealedPayload: string, day: string): MerkleFieldsResult {
  const { receiptSha256s, merkleRoot } = readMerkleLinesFromPayload(sealedPayload);
  if (receiptSha256s.length === 0) {
    return { ok: true, merkle_root: null, leaf_count: 0, merkle_root_in_payload: false };
  }
  const tree = buildReceiptMerkleTree(receiptSha256s);
  if (merkleRoot !== null && tree.root !== merkleRoot) return { ok: false, reason: "merkle_line_mismatch" };
  if (dayCarriesMerkleRoot(day) && merkleRoot === null) return { ok: false, reason: "merkle_line_mismatch" };
  if (merkleRoot !== null) {
    return { ok: true, merkle_root: merkleRoot, leaf_count: receiptSha256s.length, merkle_root_in_payload: true };
  }
  return {
    ok: true,
    merkle_root: tree.root,
    leaf_count: receiptSha256s.length,
    merkle_root_in_payload: false,
  };
}

export function rootHashOfSealedPayload(prevRoot: string | null, sealedPayload: string): string {
  return createHash("sha256")
    .update(prevRoot ?? "genesis")
    .update("\n")
    .update(sealedPayload, "utf8")
    .digest("hex");
}

export function buildDailyRecordMessage(input: {
  day: string;
  root_hash: string;
  prev_root: string | null;
  merkle_root: string | null;
  leaf_count: number;
  merkle_root_in_payload: boolean;
}): string {
  if (!DAY_RE.test(input.day)) throw new Error("buildDailyRecordMessage: invalid day");
  if (!SHA256_HEX.test(input.root_hash)) throw new Error("buildDailyRecordMessage: invalid root_hash");
  if (input.prev_root !== null && !SHA256_HEX.test(input.prev_root)) {
    throw new Error("buildDailyRecordMessage: invalid prev_root");
  }
  if (input.merkle_root !== null && !SHA256_HEX.test(input.merkle_root)) {
    throw new Error("buildDailyRecordMessage: invalid merkle_root");
  }
  const body: DailyRecordMessage = {
    type: MESSAGE_TYPE,
    day: input.day,
    root_hash: input.root_hash,
    prev_root: input.prev_root,
    merkle_root: input.merkle_root,
    leaf_count: input.leaf_count,
    merkle_root_in_payload: input.merkle_root_in_payload,
  };
  return jcsSerialize(body);
}

export function parseDailyRecordMessage(message: string): DailyRecordMessage | null {
  try {
    const parsed = JSON.parse(message) as DailyRecordMessage;
    if (parsed?.type !== MESSAGE_TYPE) return null;
    if (!DAY_RE.test(parsed.day)) return null;
    if (!SHA256_HEX.test(parsed.root_hash)) return null;
    if (parsed.prev_root !== null && !SHA256_HEX.test(parsed.prev_root)) return null;
    if (parsed.merkle_root !== null && !SHA256_HEX.test(parsed.merkle_root)) return null;
    if (typeof parsed.leaf_count !== "number" || !Number.isInteger(parsed.leaf_count) || parsed.leaf_count < 0) return null;
    if (typeof parsed.merkle_root_in_payload !== "boolean") return null;
    return parsed;
  } catch {
    return null;
  }
}

export type PrepareDailyRecordResult =
  | { ok: true; message: string; merkle_root: string | null; leaf_count: number; merkle_root_in_payload: boolean }
  | { ok: false; reason: string };

export function prepareDailyRecordMessage(row: {
  day: string;
  root_hash: string;
  prev_root: string | null;
  sealed_payload: string | null;
}): PrepareDailyRecordResult {
  const day = String(row.day);
  if (!DAY_RE.test(day)) return { ok: false, reason: "invalid_day" };
  if (!SHA256_HEX.test(row.root_hash)) return { ok: false, reason: "invalid_root_hash" };
  // 封印したバイト列を持っていない日は、領収書が何枚あったかを言えない。0 枚と署名しない。
  if (row.sealed_payload === null) return { ok: false, reason: "no_sealed_payload" };
  const recomputed = rootHashOfSealedPayload(row.prev_root, row.sealed_payload);
  if (recomputed !== row.root_hash) return { ok: false, reason: "sealed_payload_root_mismatch" };
  const merkle = merkleFieldsFromSealedPayload(row.sealed_payload, day);
  if (!merkle.ok) return { ok: false, reason: merkle.reason };
  const message = buildDailyRecordMessage({
    day,
    root_hash: row.root_hash,
    prev_root: row.prev_root,
    merkle_root: merkle.merkle_root,
    leaf_count: merkle.leaf_count,
    merkle_root_in_payload: merkle.merkle_root_in_payload,
  });
  return {
    ok: true,
    message,
    merkle_root: merkle.merkle_root,
    leaf_count: merkle.leaf_count,
    merkle_root_in_payload: merkle.merkle_root_in_payload,
  };
}

export function signDailyRecordMessage(message: string, key: LoadedDailyKey): { signature: string; signed_at: string } | null {
  const msg = Buffer.from(message, "utf8");
  let sig: Buffer;
  try {
    sig = sign(null, msg, key.privateKey);
  } catch {
    return null;
  }
  if (!verify(null, msg, key.publicKey, sig)) return null;
  return { signature: sig.toString("base64url"), signed_at: new Date().toISOString() };
}

export type SignOneDailyRecordResult =
  | { status: "signed"; day: string; kid: string }
  | { status: "skipped"; reason: string }
  | { status: "unsigned"; reason: string };

function signingKeyDayWindow(): { fromDay: string | null; untilDay: string | null } {
  return {
    fromDay: parseUtcDay(process.env.VET402_DAILY_RECORD_KEY_VALID_FROM)?.slice(0, 10) ?? null,
    untilDay: parseUtcDay(process.env.VET402_DAILY_RECORD_KEY_VALID_UNTIL)?.slice(0, 10) ?? null,
  };
}

function dayOutsideSigningKeyWindow(day: string): boolean {
  const { fromDay, untilDay } = signingKeyDayWindow();
  const d = String(day).slice(0, 10);
  return (fromDay !== null && d < fromDay) || (untilDay !== null && d >= untilDay);
}

export async function signOneDailyRecord(
  db: Exec,
  row: { day: string; root_hash: string; prev_root: string | null; sealed_payload: string | null },
  key: LoadedDailyKey,
): Promise<SignOneDailyRecordResult> {
  const day = String(row.day).slice(0, 10);
  if (dayOutsideSigningKeyWindow(day)) return { status: "skipped", reason: "outside_key_window" };
  const prepared = prepareDailyRecordMessage(row);
  if (!prepared.ok) return { status: "unsigned", reason: prepared.reason };
  const existing = rowsOf<{ message: string; kid: string }>(
    await db.execute(sql`
      SELECT message, kid FROM daily_record_signatures WHERE day = ${row.day} AND alg = ${ALG}
    `),
  );
  if (existing.length > 0) {
    if (existing[0].message === prepared.message) return { status: "skipped", reason: "already_signed" };
    logServerWarnSafe(
      "daily_record_signing",
      new Error(`daily record signature message conflict day=${day} kid=${existing[0].kid}`),
    );
    return { status: "skipped", reason: "message_conflict" };
  }
  const signed = signDailyRecordMessage(prepared.message, key);
  if (!signed) return { status: "unsigned", reason: "sign_failed" };
  try {
    await db.execute(sql`
      INSERT INTO daily_record_signatures (day, alg, kid, message, signature, signed_at)
      VALUES (${row.day}, ${ALG}, ${key.kid}, ${prepared.message}, ${signed.signature}, ${signed.signed_at})
    `);
  } catch (error) {
    if (isMissingSchemaError(error)) return { status: "skipped", reason: "missing_table" };
    throw error;
  }
  return { status: "signed", day: row.day, kid: key.kid };
}

export type SignMissingDailyRecordsResult = { signed: string[]; skipped: string[]; unsigned: { day: string; reason: string }[] };

export async function signMissingDailyRecords(db: Exec, limit = 50): Promise<SignMissingDailyRecordsResult> {
  const key = loadDailyRecordSigningKey();
  if (!key) {
    if (!process.env.VET402_DAILY_RECORD_MLDSA_KEY?.trim() && !warnedMissingKey) {
      logServerWarnSafe("daily_record_signing", new Error(`VET402_DAILY_RECORD_MLDSA_KEY is not configured (node ${process.versions.node}, ml-dsa-65 ${mldsa65SupportedInNode() ? "supported" : "not supported"})`));
      warnedMissingKey = true;
    }
    return { signed: [], skipped: [], unsigned: [] };
  }
  const signBudget = Math.max(1, Math.min(Math.trunc(limit) || 1, 500));
  const scanCap = Math.min(500, Math.max(signBudget * 20, signBudget));
  const { fromDay, untilDay } = signingKeyDayWindow();
  let rows: { day: string; root_hash: string; prev_root: string | null; sealed_payload: string | null }[];
  try {
    rows = rowsOf(
      await db.execute(sql`
        SELECT la.day, la.root_hash, la.prev_root, la.sealed_payload
        FROM ledger_anchors la
        WHERE la.sealed_payload IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM daily_record_signatures drs
            WHERE drs.day = la.day AND drs.alg = ${ALG}
          )
          AND (${fromDay}::text IS NULL OR la.day::text >= ${fromDay})
          AND (${untilDay}::text IS NULL OR la.day::text < ${untilDay})
        ORDER BY la.day DESC
        LIMIT ${scanCap}
      `),
    );
  } catch (error) {
    if (isMissingSchemaError(error)) return { signed: [], skipped: [], unsigned: [] };
    throw error;
  }
  const signed: string[] = [];
  const skipped: string[] = [];
  const unsigned: { day: string; reason: string }[] = [];
  let signedBudgetUsed = 0;
  for (const row of rows) {
    if (signedBudgetUsed >= signBudget) break;
    let r: SignOneDailyRecordResult;
    try {
      r = await signOneDailyRecord(db, row, key);
    } catch (error) {
      logServerWarnSafe("daily_record_signing", error);
      r = { status: "unsigned", reason: "write_failed" };
    }
    if (r.status === "signed") {
      signed.push(r.day);
      signedBudgetUsed += 1;
    } else if (r.status === "skipped") {
      skipped.push(`${row.day}:${r.reason}`);
      if (r.reason === "already_signed") signedBudgetUsed += 1;
    } else unsigned.push({ day: row.day, reason: r.reason });
  }
  if (unsigned.length > 0) {
    logServerWarnSafe(
      "daily_record_signing",
      new Error(`no daily signature for ${unsigned.map((u) => `${u.day} (${u.reason})`).join(", ")}`),
    );
  }
  return { signed, skipped, unsigned };
}

export type DailyRecordPublicKey = {
  alg: typeof ALG;
  kid: string;
  public_key: string;
  valid_from: string | null;
  valid_until: string | null;
};

/** 使い終えた日次署名の公開鍵。well-known はこれを消さずに返す。今の鍵は env。 */
export const HISTORICAL_DAILY_RECORD_KEYS: readonly DailyRecordPublicKey[] = [];

export function getDailyRecordPublicKeys(): DailyRecordPublicKey[] {
  const key = loadDailyRecordSigningKey();
  const current = key
    ? [
        {
          alg: ALG,
          kid: key.kid,
          public_key: key.publicKeyRaw.toString("base64url"),
          valid_from: parseUtcDay(process.env.VET402_DAILY_RECORD_KEY_VALID_FROM),
          valid_until: parseUtcDay(process.env.VET402_DAILY_RECORD_KEY_VALID_UNTIL),
        },
      ]
    : [];
  const seen = new Set(current.map((k) => k.kid));
  return [...HISTORICAL_DAILY_RECORD_KEYS.filter((k) => !seen.has(k.kid)), ...current];
}

export function dailySignatureUrl(day: string): string {
  return `${SITE}/api/v1/observatory/anchors/signature?day=${encodeURIComponent(day)}`;
}

export type DailyRecordSignatureRow = {
  day: string;
  alg: string;
  kid: string;
  message: string;
  signature: string;
  signed_at: string;
};

export async function readDailyRecordSignature(db: Exec, day: string): Promise<DailyRecordSignatureRow | null | "missing_table"> {
  if (!DAY_RE.test(day)) return null;
  try {
    const rows = rowsOf<DailyRecordSignatureRow>(
      await db.execute(sql`
        SELECT day, alg, kid, message, signature, signed_at
        FROM daily_record_signatures
        WHERE day = ${day} AND alg = ${ALG}
        LIMIT 1
      `),
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      day: String(r.day),
      alg: String(r.alg),
      kid: String(r.kid),
      message: String(r.message),
      signature: String(r.signature),
      signed_at: new Date(r.signed_at).toISOString(),
    };
  } catch (error) {
    if (isMissingSchemaError(error)) return "missing_table";
    throw error;
  }
}

export function verifyDailyRecordSignature(
  message: string,
  signatureB64Url: string,
  publicKey: KeyObject | DailyRecordPublicKey,
): boolean {
  if (!mldsa65SupportedInNode()) return false;
  let pub: KeyObject;
  if (typeof (publicKey as KeyObject).export === "function") {
    pub = publicKey as KeyObject;
  } else {
    const k = publicKey as DailyRecordPublicKey;
    try {
      pub = createPublicKey({
        key: { kty: "AKP", alg: ALG, pub: k.public_key },
        format: "jwk",
      });
    } catch {
      return false;
    }
  }
  try {
    const sig = Buffer.from(signatureB64Url, "base64url");
    return verify(null, Buffer.from(message, "utf8"), pub, sig);
  } catch {
    return false;
  }
}

export function dailyRecordKeyCoversDay(key: DailyRecordPublicKey, day: string): boolean {
  const d = String(day).slice(0, 10);
  const fromDay = key.valid_from?.slice(0, 10) ?? null;
  const untilDay = key.valid_until?.slice(0, 10) ?? null;
  if (fromDay !== null && d < fromDay) return false;
  if (untilDay !== null && d >= untilDay) return false;
  return true;
}
