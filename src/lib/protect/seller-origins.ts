import { sql } from "drizzle-orm";
import type { AppDatabase } from "@/lib/db/client";

/** Normalize protect bridge origin and listing host for comparison. */
export function normalizeProtectOrigin(origin: string): string {
  const t = origin.trim().toLowerCase();
  try {
    if (t.startsWith("https://") || t.startsWith("http://")) {
      return new URL(t).hostname.toLowerCase();
    }
  } catch {
    /* bare host */
  }
  return t.replace(/\/$/, "");
}

export function hostOfListingUrl(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Distinct seller origins that have at least one non-anvil protect outcome row. */
export async function loadProtectRegisteredHosts(db: AppDatabase): Promise<Set<string>> {
  const raw = await db.execute(
    sql`SELECT DISTINCT lower(origin) AS origin FROM protect_outcomes WHERE lane <> 'anvil'`,
  );
  const rows = (Array.isArray(raw) ? raw : ((raw as unknown as { rows?: { origin: string }[] }).rows ?? [])) as {
    origin: string;
  }[];
  const out = new Set<string>();
  for (const r of rows) out.add(normalizeProtectOrigin(r.origin));
  return out;
}

export function isProtectSupportedHost(host: string | null, registered: ReadonlySet<string>): boolean {
  if (!host) return false;
  return registered.has(host.toLowerCase());
}