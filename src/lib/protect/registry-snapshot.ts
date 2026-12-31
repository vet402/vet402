import type { KeyObject } from "node:crypto";
import { safeFetch } from "@/lib/net/safe-fetch";
import {
  SNAPSHOT_SIG,
  signedSnapshotPayload,
  snapshotPublicKeyFromEnv,
  verifySnapshotEd25519,
} from "@/lib/protect/snapshot-signature";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const REGISTRY_SNAPSHOT_TYPE = "registry_snapshot.v1";
export const SNAPSHOT_SKEW_SECONDS = 300;
/** Protect は登録の写しをこの大きさまでにすると約束している（2026-12-31）。 */
export const SNAPSHOT_MAX_BYTES = 1024 * 1024;
const ADDR = /^0x[0-9a-fA-F]{40}$/;

export type ProtectRegistryActive = ReadonlyMap<string, string>;

export type RegistryLoadResult =
  | { ok: true; active: ProtectRegistryActive }
  | { ok: false; reason: "unconfigured" | "unavailable" };

let cached: { at: number; value: RegistryLoadResult } | null = null;
const CACHE_MS = 60_000;

export function resetProtectRegistryCacheForTests(): void {
  cached = null;
}

export { snapshotPublicKeyFromEnv };

export function verifyRegistrySnapshot(json: unknown, pub: KeyObject, nowSec: number): ProtectRegistryActive | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const o = json as Record<string, unknown>;
  if (o.type !== REGISTRY_SNAPSHOT_TYPE) return null;
  if (!Number.isInteger(o.asOf) || !Array.isArray(o.items) || typeof o.signature !== "string") return null;
  if (!SNAPSHOT_SIG.test(o.signature)) return null;
  if (!verifySnapshotEd25519(o, pub)) return null;
  if (Math.abs(nowSec - (o.asOf as number)) > SNAPSHOT_SKEW_SECONDS) return null;
  const active = new Map<string, string>();
  for (const it of o.items) {
    if (typeof it !== "object" || it === null || Array.isArray(it)) return null;
    const row = it as Record<string, unknown>;
    if (typeof row.origin !== "string" || typeof row.deliveryKey !== "string" || !ADDR.test(row.deliveryKey as string)) {
      return null;
    }
    active.set(row.origin, (row.deliveryKey as string).toLowerCase());
  }
  return active;
}

function originLookupKeys(origin: string, canonicalUrl: string | null): string[] {
  const keys = new Set<string>([origin]);
  keys.add(`https://${origin}`);
  keys.add(`http://${origin}`);
  if (canonicalUrl) {
    try {
      const u = new URL(canonicalUrl);
      keys.add(u.origin);
      keys.add(u.hostname.toLowerCase());
    } catch {
      /* ignore */
    }
  }
  return [...keys];
}

export function isOriginRegistered(
  active: ProtectRegistryActive,
  origin: string,
  payTo: string | null | undefined,
  canonicalUrl: string | null = null,
): boolean {
  if (!payTo || !ADDR.test(payTo)) return false;
  const want = payTo.toLowerCase();
  for (const key of originLookupKeys(origin, canonicalUrl)) {
    const found = active.get(key);
    if (found && found === want) return true;
  }
  const wantHost = origin.toLowerCase();
  for (const [regOrigin, deliveryKey] of active) {
    if (deliveryKey !== want) continue;
    try {
      const host = new URL(regOrigin.includes("://") ? regOrigin : `https://${regOrigin}`).hostname.toLowerCase();
      if (host === wantHost) return true;
    } catch {
      if (regOrigin.toLowerCase() === wantHost) return true;
    }
  }
  return false;
}

async function fetchSnapshotJson(url: string): Promise<unknown | null> {
  try {
    const res = await safeFetch(
      url,
      { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(2000) },
      { httpsOnly: true, maxRedirects: 2 },
    );
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > SNAPSHOT_MAX_BYTES) return null;
    return JSON.parse(buf.toString("utf8")) as unknown;
  } catch (error) {
    logServerErrorSafe("protect.registry-snapshot.fetch", error);
    return null;
  }
}

function parseInlineSnapshot(): unknown | null {
  const inline = process.env.PROTECT_REGISTRY_SNAPSHOT_JSON?.trim();
  if (!inline) return null;
  try {
    return JSON.parse(inline) as unknown;
  } catch {
    return null;
  }
}

export async function loadProtectRegistry(nowSec = Math.floor(Date.now() / 1000)): Promise<RegistryLoadResult> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;

  const pub = snapshotPublicKeyFromEnv();
  if (!pub) {
    const value: RegistryLoadResult = { ok: false, reason: "unconfigured" };
    cached = { at: Date.now(), value };
    return value;
  }

  let json: unknown | null = parseInlineSnapshot();
  if (!json) {
    const url = process.env.PROTECT_REGISTRY_SNAPSHOT_URL?.trim();
    if (!url) {
      const value: RegistryLoadResult = { ok: false, reason: "unconfigured" };
      cached = { at: Date.now(), value };
      return value;
    }
    json = await fetchSnapshotJson(url);
  }

  if (!json) {
    const value: RegistryLoadResult = { ok: false, reason: "unavailable" };
    cached = { at: Date.now(), value };
    return value;
  }

  const active = verifyRegistrySnapshot(json, pub, nowSec);
  const value: RegistryLoadResult = active ? { ok: true, active } : { ok: false, reason: "unavailable" };
  cached = { at: Date.now(), value };
  return value;
}