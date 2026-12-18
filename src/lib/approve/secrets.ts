import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export function sha256SecretHex(raw: Buffer | string): string {
  const buf = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
  return createHash("sha256").update(buf).digest("hex");
}

/** 32-byte random secret for one-time MCP header retrieval. */
export function newRetrievalToken(): { token: string; sha256Hex: string } {
  const raw = randomBytes(32);
  const token = raw.toString("base64url");
  return { token, sha256Hex: sha256SecretHex(raw) };
}

/** CSRF-style token for browser sign/reject on the approve page. */
export function newActionToken(): { token: string; sha256Hex: string } {
  const raw = randomBytes(32);
  const token = raw.toString("base64url");
  return { token, sha256Hex: sha256SecretHex(raw) };
}

export function newEip3009Nonce(): `0x${string}` {
  return `0x${randomBytes(32).toString("hex")}` as `0x${string}`;
}

/** Constant-time compare of a provided secret to a stored sha256 hex digest. */
export function verifySecretSha256(provided: string, storedSha256Hex: string | null | undefined): boolean {
  if (!storedSha256Hex || !/^[0-9a-f]{64}$/i.test(storedSha256Hex)) return false;
  let raw: Buffer;
  try {
    raw = Buffer.from(provided, "base64url");
    if (raw.length !== 32) return false;
  } catch {
    return false;
  }
  const got = createHash("sha256").update(raw).digest();
  const expected = Buffer.from(storedSha256Hex, "hex");
  if (got.length !== expected.length) return false;
  return timingSafeEqual(got, expected);
}

export function verifyEip3009Nonce(provided: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const a = provided.toLowerCase();
  const b = stored.toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(a) || !/^0x[0-9a-f]{64}$/.test(b)) return false;
  return timingSafeEqual(Buffer.from(a.slice(2), "hex"), Buffer.from(b.slice(2), "hex"));
}