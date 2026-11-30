// ============================================================
// A-L9 R2: 似せ売り手候補の類似度（純関数。DB・判定なし）。
// ============================================================
import { declaredOutputOf } from "@/lib/observatory/l2-check";
import { registeredDomainOf } from "@/lib/observatory/registered-domain";
import { sellerHostOf } from "@/lib/sellers/host";

export const LOOKALIKE_CONFIG = {
  minSimilarity: 0.85,
  weights: { description: 0.4, path: 0.3, schema: 0.3 },
  maxCandidates: 5,
} as const;

export type LookalikeWeights = typeof LOOKALIKE_CONFIG.weights;
export type LookalikeConfig = {
  minSimilarity: number;
  weights: LookalikeWeights;
  maxCandidates: number;
};

export type LookalikeEndpoint = {
  resource_url: string;
  description: string | null;
  declared_schema: unknown;
  pay_to: string | null;
  first_seen_at: string;
};

export type LookalikeScoreParts = { description: number; path: number; schema: number };
export type LookalikeScore = { similarity: number; parts: LookalikeScoreParts };

const FOUR = (n: number) => Math.round(n * 10_000) / 10_000;

function parseMinSimilarityEnv(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) return null;
  return n;
}

/** 環境変数 LOOKALIKE_MIN_SIMILARITY があれば 0..1 で上書き（不正なら既定）。 */
export function effectiveLookalikeConfig(): LookalikeConfig {
  const override = parseMinSimilarityEnv(process.env.LOOKALIKE_MIN_SIMILARITY);
  return {
    ...LOOKALIKE_CONFIG,
    minSimilarity: override ?? LOOKALIKE_CONFIG.minSimilarity,
  };
}

function hostOfResourceUrl(url: string): string {
  try {
    const bare = url.split("?")[0] ?? url;
    return sellerHostOf(new URL(bare).host);
  } catch {
    return "";
  }
}

/** sellerHostOf が同じ、または登録ドメインが同じなら同一売り手。 */
export function sameSellerByHost(aUrl: string, bUrl: string): boolean {
  const ha = hostOfResourceUrl(aUrl);
  const hb = hostOfResourceUrl(bUrl);
  if (ha === "" || hb === "") return false;
  if (ha === hb) return true;
  return registeredDomainOf(ha) === registeredDomainOf(hb);
}

function payToNorm(payTo: string | null): string | null {
  if (payTo === null || payTo.trim() === "") return null;
  return /^0x/i.test(payTo) ? payTo.toLowerCase() : payTo;
}

function tokenSetDescription(text: string | null): Set<string> {
  if (text === null || text.trim() === "") return new Set();
  const words = text.toLowerCase().match(/[a-z0-9]+/g);
  return new Set(words ?? []);
}

function pathSegments(url: string): Set<string> {
  try {
    const bare = url.split("?")[0] ?? url;
    const parts = new URL(bare).pathname.split("/").filter((s) => s.length > 0);
    return new Set(parts.map((s) => s.toLowerCase()));
  } catch {
    return new Set();
  }
}

function asPlainObject(v: unknown): Record<string, unknown> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return null;
  return v as Record<string, unknown>;
}

function flattenValueKeys(obj: Record<string, unknown>, prefix: string, out: Set<string>): void {
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    out.add(path);
    const child = asPlainObject(v);
    if (child) flattenValueKeys(child, path, out);
  }
}

function schemaPropertyKeys(node: unknown, prefix: string, out: Set<string>): void {
  const o = asPlainObject(node);
  if (!o) return;
  const props = asPlainObject(o.properties);
  if (!props) return;
  for (const [k, v] of Object.entries(props)) {
    if (k === "example") {
      const ex = asPlainObject(v);
      if (ex?.properties) schemaPropertyKeys(v, prefix, out);
      else if (ex) flattenValueKeys(ex, prefix, out);
      continue;
    }
    const path = prefix ? `${prefix}.${k}` : k;
    out.add(path);
    schemaPropertyKeys(v, path, out);
  }
}

/** declared_schema の output 宣言からキー集合（入れ子は a.b）。 */
export function outputKeySet(declaredSchema: unknown): Set<string> {
  const keys = new Set<string>();
  const { requiredKeys, exampleProps } = declaredOutputOf(declaredSchema);
  for (const k of requiredKeys) keys.add(k);
  if (exampleProps) flattenValueKeys(exampleProps, "", keys);

  const root = asPlainObject(declaredSchema);
  const output = asPlainObject(asPlainObject(root?.properties)?.output);
  if (output) schemaPropertyKeys(output, "", keys);
  return keys;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function weightedSimilarity(parts: LookalikeScoreParts, weights: LookalikeWeights, schemaUsable: boolean): number {
  if (!schemaUsable) {
    const sum = weights.description + weights.path;
    return (parts.description * weights.description + parts.path * weights.path) / sum;
  }
  return parts.description * weights.description + parts.path * weights.path + parts.schema * weights.schema;
}

export function lookalikeScore(
  a: LookalikeEndpoint,
  b: LookalikeEndpoint,
  weights: LookalikeWeights = LOOKALIKE_CONFIG.weights,
): LookalikeScore {
  const desc = jaccard(tokenSetDescription(a.description), tokenSetDescription(b.description));
  const path = jaccard(pathSegments(a.resource_url), pathSegments(b.resource_url));
  const keysA = outputKeySet(a.declared_schema);
  const keysB = outputKeySet(b.declared_schema);
  const schemaUsable = keysA.size > 0 && keysB.size > 0;
  const schema = schemaUsable ? jaccard(keysA, keysB) : 0;
  const parts: LookalikeScoreParts = { description: FOUR(desc), path: FOUR(path), schema: FOUR(schema) };
  const similarity = FOUR(weightedSimilarity(parts, weights, schemaUsable));
  return { similarity, parts };
}

export function isLookalikePair(
  subject: LookalikeEndpoint,
  other: LookalikeEndpoint,
  config: Pick<LookalikeConfig, "minSimilarity" | "weights"> = LOOKALIKE_CONFIG,
): boolean {
  if (sameSellerByHost(subject.resource_url, other.resource_url)) return false;
  const subPay = payToNorm(subject.pay_to);
  const othPay = payToNorm(other.pay_to);
  if (subPay === null || othPay === null || subPay === othPay) return false;
  const subSeen = Date.parse(subject.first_seen_at);
  const othSeen = Date.parse(other.first_seen_at);
  if (!Number.isFinite(subSeen) || !Number.isFinite(othSeen) || othSeen >= subSeen) return false;
  const { similarity } = lookalikeScore(subject, other, config.weights);
  return similarity >= config.minSimilarity;
}