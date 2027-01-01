import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { rowsOf } from "@/lib/settlements/upsert";

export type ListingL0ProtectNote = { probedAtMs: number; mark: unknown };

function withDbBudget<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("protect_terms_read_timeout")), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** Latest L0 protect marks for many catalog listings in one query (300ms budget). */
export async function readListingL0ProtectNotes(
  db: NonNullable<ReturnType<typeof getDb>>,
  listings: { url: string; method: string | null }[],
): Promise<Map<string, ListingL0ProtectNote>> {
  const keys = listings
    .map((s) => ({ url: s.url.trim(), method: (s.method ?? "GET").toUpperCase() }))
    .filter((s) => s.url.length > 0);
  if (keys.length === 0) return new Map();
  const query = db.execute(sql`
    SELECT DISTINCT ON (e.canonical_url, upper(e.method))
           e.canonical_url, upper(e.method) AS method,
           p.probed_at, p.raw_response_meta->'protect' AS protect
    FROM x402_endpoints e
    JOIN x402_l0_probes p ON p.endpoint_id = e.id
    WHERE e.status = 'active'
      AND (e.canonical_url, upper(e.method)) IN (
        ${sql.join(keys.map((k) => sql`(${k.url}, ${k.method})`), sql`, `)}
      )
    ORDER BY e.canonical_url, upper(e.method), p.probed_at DESC, p.id DESC
  `);
  const raw = await withDbBudget(Promise.resolve(query) as Promise<unknown>, 300);
  const out = new Map<string, ListingL0ProtectNote>();
  for (const row of rowsOf<{ canonical_url: string; method: string; probed_at: Date | string; protect: unknown }>(raw)) {
    const probedAtMs = new Date(row.probed_at).getTime();
    if (!Number.isFinite(probedAtMs)) continue;
    out.set(`${row.canonical_url} ${row.method}`, { probedAtMs, mark: row.protect ?? null });
  }
  return out;
}

/** Latest L0 row protect mark for one catalog listing (internal; not exposed in JSON). */
export async function readListingL0ProtectNote(
  db: NonNullable<ReturnType<typeof getDb>>,
  canonicalUrl: string,
  method: string,
): Promise<ListingL0ProtectNote | null> {
  const notes = await readListingL0ProtectNotes(db, [{ url: canonicalUrl, method }]);
  return notes.get(`${canonicalUrl.trim()} ${method.toUpperCase()}`) ?? null;
}