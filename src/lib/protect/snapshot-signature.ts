import { createPublicKey, verify as edVerify, type KeyObject } from "node:crypto";
import { jcsSerialize } from "@/lib/signing/jcs";

export const SNAPSHOT_SIG = /^0x[0-9a-fA-F]{128}$/;

const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function snapshotPublicKeyFromEnv(): KeyObject | null {
  const raw = process.env.PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY?.trim();
  if (!raw) return null;
  let keyBytes: Buffer | null = null;
  if (/^0x[0-9a-fA-F]{64}$/.test(raw)) keyBytes = Buffer.from(raw.slice(2), "hex");
  else if (/^[A-Za-z0-9+/=_-]+$/.test(raw)) {
    const b = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (b.length === 32) keyBytes = b;
    else if (b.length === 44 && b.subarray(0, 12).equals(SPKI_ED25519_PREFIX)) keyBytes = b.subarray(12);
  }
  if (!keyBytes) return null;
  try {
    return createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, keyBytes]), format: "der", type: "spki" });
  }
  catch {
    return null;
  }
}

/** JCS bytes signed by Protect registry and seller-terms snapshots (signature field omitted). */
export function signedSnapshotPayload(body: Record<string, unknown>): Buffer {
  const { signature: _s, ...rest } = body;
  return Buffer.from(jcsSerialize(rest), "utf8");
}

export function verifySnapshotEd25519(json: unknown, pub: KeyObject): boolean {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return false;
  const o = json as Record<string, unknown>;
  if (typeof o.signature !== "string" || !SNAPSHOT_SIG.test(o.signature)) return false;
  let good = false;
  try {
    good = edVerify(null, signedSnapshotPayload(o), pub, Buffer.from(o.signature.slice(2), "hex"));
  } catch {
    good = false;
  }
  return good;
}