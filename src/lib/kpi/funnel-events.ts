import { createHmac, createHash, hkdfSync } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { runAfterResponse } from "@/lib/util/after-response";
import { logAndSwallowSafe } from "@/lib/util/log-safe";
import { resolveValidApiKeyId } from "@/lib/keyless-daily/gate";

const FUNNEL_HKDF_INFO = "vet402/funnel-events/v1";

function funnelHmacKey(): Buffer | null {
  const secret = process.env.VET402_FUNNEL_HMAC_SECRET?.trim() || process.env.API_KEY_PEPPER?.trim();
  if (!secret) return null;
  return Buffer.from(hkdfSync("sha256", secret, "", FUNNEL_HKDF_INFO, 32));
}

export function utcDay(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

export async function funnelCallerMaterial(request: Request): Promise<string | null> {
  const keyId = await resolveValidApiKeyId(request);
  if (keyId) return `key:${keyId}`;
  const session = request.headers.get("mcp-session-id")?.trim();
  if (session) return `mcp:${session.slice(0, 128)}`;
  return null;
}

export function funnelCallerHash(material: string, day: string): string {
  const key = funnelHmacKey();
  const text = `${day}|${material}`;
  if (!key) return createHash("sha256").update(`dev|${text}`).digest("hex");
  return createHmac("sha256", key).update(text).digest("hex");
}

export async function recordFunnelEvent(request: Request, toolName: string): Promise<void> {
  const material = await funnelCallerMaterial(request);
  if (!material) return;
  const db = getDb();
  if (!db) return;
  const day = utcDay();
  const caller_hash = funnelCallerHash(material, day);
  await db.execute(sql`
    INSERT INTO funnel_events (day, caller_hash, tool_name, occurred_at)
    VALUES (${day}::date, ${caller_hash}, ${toolName}, now())
  `);
}

export function scheduleFunnelEvent(request: Request, toolName: string): void {
  runAfterResponse(() => recordFunnelEvent(request, toolName).catch(logAndSwallowSafe("funnel.event")));
}