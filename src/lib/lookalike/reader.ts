// ============================================================
// A-L9 R2: 似せ売り手候補の読み取り（catalog の x402_endpoints のみ）。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { canonicalUrl } from "@/lib/ids/canonical";
import { registeredDomainOf, registeredDomainSql } from "@/lib/observatory/registered-domain";
import { resourceHitDefaultMethods } from "@/lib/resolve/lookup";
import { sellerHostOf, sellerHostSql } from "@/lib/sellers/host";
import { rowsOf } from "@/lib/settlements/upsert";
import {
  effectiveLookalikeConfig,
  isLookalikePair,
  lookalikeScore,
  type LookalikeEndpoint,
} from "@/lib/lookalike/similarity";

export type LookalikeCandidate = {
  resource_url: string;
  first_seen_at: string;
  similarity: number;
  parts: { description: number; path: number; schema: number };
  reason_code: "lookalike_candidate";
};

export type LookalikeConfigOut = { minSimilarity: number; weights: { description: number; path: number; schema: number } };

export type LookalikeReadResult = {
  url: string;
  status: "candidates" | "none" | "not_indexed";
  candidates: LookalikeCandidate[];
  config: LookalikeConfigOut;
  note: string;
  computedAt: string;
};

const NOTE =
  "Candidates for human review. Not a verdict and not a finding of fraud.";

const ISO = sql.raw(`'YYYY-MM-DD"T"HH24:MI:SS"Z"'`);

const CANDIDATE_SQL_LIMIT = 500;

type EndpointRow = {
  id: string;
  resource_url: string;
  description: string | null;
  declared_schema: unknown;
  pay_to: string | null;
  first_seen_at: string;
};

export function compareLookalikeRows(
  a: { similarity: number; first_seen_at: string; resource_url: string; id: string | number },
  b: { similarity: number; first_seen_at: string; resource_url: string; id: string | number },
): number {
  const sa = Number.isFinite(a.similarity) ? a.similarity : 0;
  const sb = Number.isFinite(b.similarity) ? b.similarity : 0;
  if (sb !== sa) return sb - sa;
  const seen = a.first_seen_at.localeCompare(b.first_seen_at);
  if (seen !== 0) return seen;
  const url = a.resource_url.localeCompare(b.resource_url);
  if (url !== 0) return url;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function toEndpoint(r: EndpointRow): LookalikeEndpoint {
  return {
    resource_url: String(r.resource_url),
    description: r.description === null || r.description === undefined ? null : String(r.description),
    pay_to: r.pay_to === null || r.pay_to === undefined ? null : String(r.pay_to),
    declared_schema: r.declared_schema ?? null,
    first_seen_at: String(r.first_seen_at),
  };
}

async function loadSubjectByObservatoryId(observatoryId: string): Promise<LookalikeEndpoint | null> {
  const db = getDb();
  if (!db) return null;
  const rows = rowsOf<EndpointRow>(
    await db.execute(sql`
      SELECT e.resource_url, e.description, e.declared_schema, e.pay_to,
             to_char(e.first_seen_at AT TIME ZONE 'utc', ${ISO}) AS first_seen_at
      FROM x402_endpoints e
      WHERE e.id = ${observatoryId}::uuid
      LIMIT 1
    `),
  );
  const row = rows[0];
  return row ? toEndpoint(row) : null;
}

/** URL で掲載を引く（check / resolve と同じ resourceHitDefaultMethods → 行読み）。 */
export async function loadLookalikeSubject(rawUrl: string): Promise<LookalikeEndpoint | null> {
  const c = canonicalUrl(rawUrl);
  if (!c) return null;
  const hit = await resourceHitDefaultMethods(c.url);
  if (!hit) return null;
  return loadSubjectByObservatoryId(hit.ref.observatory_id);
}

export function pathLastSegment(url: string): string {
  const segs = [...pathSegmentsForSql(url)];
  return segs[segs.length - 1] ?? "";
}

function pathSegmentsForSql(url: string): string[] {
  try {
    const bare = url.split("?")[0] ?? url;
    return new URL(bare).pathname.split("/").filter((s) => s.length > 0);
  } catch {
    return [];
  }
}

export async function readLookalikeCandidates(rawUrl: string): Promise<LookalikeReadResult> {
  const computedAt = new Date().toISOString();
  const config = effectiveLookalikeConfig();
  const cfgOut = { minSimilarity: config.minSimilarity, weights: { ...config.weights } };
  const c = canonicalUrl(rawUrl);
  const urlOut = c?.url ?? rawUrl.trim();

  const subject = await loadLookalikeSubject(rawUrl);
  if (!subject) {
    return { url: urlOut, status: "not_indexed", candidates: [], config: cfgOut, note: NOTE, computedAt };
  }

  const db = getDb();
  if (!db) {
    return { url: urlOut, status: "not_indexed", candidates: [], config: cfgOut, note: NOTE, computedAt };
  }

  const subjectHost = sellerHostOf(hostOfUrl(subject.resource_url));
  const subjectReg = registeredDomainOf(subjectHost);
  const lastSeg = pathLastSegment(subject.resource_url);
  const descPrefix = (subject.description ?? "").slice(0, 20);
  const subjectSeen = subject.first_seen_at;

  const HOST = sellerHostSql(sql`e.resource_key`);
  const REG = registeredDomainSql(HOST);

  const pathMatch =
    lastSeg !== ""
      ? sql`(lower(substring(regexp_replace(split_part(split_part(e.resource_url, '?', 1), '://', 2), '/$', '') from '[^/]+$')) = ${lastSeg.toLowerCase()})`
      : sql`false`;
  const descMatch =
    descPrefix !== ""
      ? sql`(left(coalesce(e.description, ''), 20) = ${descPrefix})`
      : sql`false`;

  const rows = rowsOf<EndpointRow>(
    await db.execute(sql`
      SELECT e.id::text AS id, e.resource_url, e.description, e.declared_schema, e.pay_to,
             to_char(e.first_seen_at AT TIME ZONE 'utc', ${ISO}) AS first_seen_at
      FROM x402_endpoints e
      WHERE e.status IS DISTINCT FROM 'delisted'
        AND e.resource_url IS DISTINCT FROM ${subject.resource_url}
        AND ${HOST} IS DISTINCT FROM ${subjectHost}
        AND ${REG} IS DISTINCT FROM ${subjectReg}
        AND e.first_seen_at < ${subjectSeen}::timestamptz
        AND (${pathMatch} OR ${descMatch})
      ORDER BY e.first_seen_at ASC, e.id ASC
      LIMIT ${CANDIDATE_SQL_LIMIT}
    `),
  );

  const scored: (LookalikeCandidate & { id: string })[] = [];
  for (const row of rows) {
    const other = toEndpoint(row);
    if (!isLookalikePair(subject, other, config)) continue;
    const { similarity, parts } = lookalikeScore(subject, other, config.weights);
    scored.push({
      id: String(row.id),
      resource_url: other.resource_url,
      first_seen_at: other.first_seen_at,
      similarity,
      parts,
      reason_code: "lookalike_candidate",
    });
  }

  scored.sort(compareLookalikeRows);
  // The row id only settles the order. It is not part of the answer.
  const top = scored.slice(0, config.maxCandidates).map((row): LookalikeCandidate => ({
    resource_url: row.resource_url,
    first_seen_at: row.first_seen_at,
    similarity: row.similarity,
    parts: row.parts,
    reason_code: row.reason_code,
  }));

  return {
    url: urlOut,
    status: top.length > 0 ? "candidates" : "none",
    candidates: top,
    config: cfgOut,
    note: NOTE,
    computedAt,
  };
}

function hostOfUrl(url: string): string {
  try {
    return new URL(url.split("?")[0] ?? url).host;
  } catch {
    return "";
  }
}