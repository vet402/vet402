import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import type { Vet402Jwks } from "@/lib/signing/response-signature";
import { protectAgreedTermsEnabled, protectDeclarationV2Enabled } from "@/lib/protect/config";
import { protectDeclarationsTableReady } from "@/lib/protect/declarations-store";

export type ProtectBridgeJwks = Vet402Jwks;

let cachedJwks: ProtectBridgeJwks | null | undefined;
let cachedJwksAt = 0;
const JWKS_TTL_MS = 5 * 60_000;

export function resetProtectBridgeJwksCacheForTests(): void {
  cachedJwks = undefined;
  cachedJwksAt = 0;
}

function jwksUrl(): string | null {
  const url = process.env.PROTECT_BRIDGE_JWKS_URL?.trim();
  return url || null;
}

export async function loadProtectBridgeJwks(): Promise<ProtectBridgeJwks | null> {
  const inline = process.env.PROTECT_BRIDGE_PUBLIC_JWKS?.trim();
  if (inline) {
    try {
      return JSON.parse(inline) as ProtectBridgeJwks;
    } catch {
      return null;
    }
  }
  const url = jwksUrl();
  if (!url) return null;
  if (cachedJwks !== undefined && Date.now() - cachedJwksAt < JWKS_TTL_MS) return cachedJwks;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) {
      cachedJwks = null;
      cachedJwksAt = Date.now();
      return null;
    }
    const body = (await res.json()) as ProtectBridgeJwks;
    cachedJwks = body?.keys?.length ? body : null;
    cachedJwksAt = Date.now();
    return cachedJwks;
  } catch {
    cachedJwks = null;
    cachedJwksAt = Date.now();
    return null;
  }
}

export async function protectOutcomesTableReady(): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  try {
    await db.execute(sql`SELECT 1 FROM protect_outcomes LIMIT 1`);
    return true;
  } catch (error) {
    if (isMissingSchemaError(error)) return false;
    throw error;
  }
}

export async function protectBridgeWriteReady(): Promise<boolean> {
  const jwks = await loadProtectBridgeJwks();
  if (!jwks?.keys?.length) return false;
  return protectOutcomesTableReady();
}

export async function protectDeclarationV2BridgeReady(): Promise<boolean> {
  if (!protectDeclarationV2Enabled()) return false;
  const jwks = await loadProtectBridgeJwks();
  if (!jwks?.keys?.length) return false;
  return protectDeclarationsTableReady();
}

export async function protectAgreedTermsBridgeReady(): Promise<boolean> {
  if (!protectAgreedTermsEnabled()) return false;
  const jwks = await loadProtectBridgeJwks();
  return Boolean(jwks?.keys?.length);
}
