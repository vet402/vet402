import { publicRulesVersion } from "@/lib/decision/rules-version-public";

/** 名簿なしの golden 比較から除く欄（試験名に列挙する）。 */
export const BLOCK_LIST_GOLDEN_STRIP_TOP = [
  "as_of",
  "receipt",
  "scored_at",
  "signature_envelope",
  "Vet402-Signature",
] as const;

const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

export function stripBlockListGoldenValue(value: unknown): unknown {
  if (typeof value === "string" && ISO_TIMESTAMP_RE.test(value)) return undefined;
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value
      .map(stripBlockListGoldenValue)
      .filter((entry) => entry !== undefined);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if ((BLOCK_LIST_GOLDEN_STRIP_TOP as readonly string[]).includes(k)) continue;
    const stripped = stripBlockListGoldenValue(v);
    if (stripped !== undefined) out[k] = stripped;
  }
  return out;
}

export function stableJson(value: unknown): string {
  return JSON.stringify(stripBlockListGoldenValue(value));
}

/**
 * network_unmatched 場面の `batch` だけ block-list golden と batch-network の意図差。
 * golden.json は block-list のまま。試験名: network_unmatched_batch_network_selection.
 */
export const BLOCK_LIST_GOLDEN_NETWORK_UNMATCHED_BATCH = {
  status: 200,
  body: {
    items: [
      {
        index: 0,
        canonical_url: "https://block-list-pair.example/x",
        method: "GET",
        not_in_catalog: false,
        recommendation: null,
        reason_codes: [],
        verified_terms: null,
        verified_pay_to_by_network: [],
        pay_to_flags: [],
        evidence_age: null,
        rules_version: "2026-12-25.1",
        record_url: null,
        network_unmatched: true,
        delivered_on_network: null,
        terms_match: "evidence_unavailable",
        terms_reason_codes: ["evidence_unavailable"],
      },
    ],
    count: 1,
    rules_version: "2026-12-25.1",
    documentation: "https://vet402.com/docs/api#endpoints",
  },
} as const;

/** The rules version the golden answers were recorded under. */
const GOLDEN_RULES_VERSION = "2026-12-25.1";

/**
 * The golden answers were recorded before later rules versions took effect. The version turns over by the clock,
 * so the recorded one is read as the one in effect now. Every other byte is still compared as recorded.
 */
function atCurrentRulesVersion(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(atCurrentRulesVersion);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      k === "rules_version" && v === GOLDEN_RULES_VERSION ? publicRulesVersion() : atCurrentRulesVersion(v),
    ]),
  );
}

export function goldenMouthExpected(scene: string, goldenMouth: unknown): unknown {
  // 2026-12-28: 記録の無い URL の safe_pay_plan は、そのまま写せる支払いの行を出さない。ほかの欄は見本のまま比べる。
  if (scene === "not_in_catalog") {
    const mouth = goldenMouth as { safe_pay_plan: Record<string, unknown> };
    return atCurrentRulesVersion({ ...mouth, safe_pay_plan: { ...mouth.safe_pay_plan, sdk_call: null } });
  }
  if (scene !== "network_unmatched") return atCurrentRulesVersion(goldenMouth);
  if (typeof goldenMouth !== "object" || goldenMouth === null) return goldenMouth;
  return atCurrentRulesVersion({ ...(goldenMouth as Record<string, unknown>), batch: BLOCK_LIST_GOLDEN_NETWORK_UNMATCHED_BATCH });
}
