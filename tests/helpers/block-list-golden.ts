import { NO_RECORD_STEP } from "@/lib/decision/verdict-next-step";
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

/** Sentences reworded on 2026-12-28, as recorded and as they read now. */
const REWORDED_1228: readonly (readonly [recorded: string, now: string])[] = [
  [
    "Open diagnose_url from check_x402_seller to read the live 402.",
    "diagnose_url from check_x402_seller checks the format of the live 402. A pass there is a format result, and it says nothing about what comes back after payment.",
  ],
  [
    "Having no record says nothing about the URL itself.",
    "Having no record says nothing about the URL itself. To look for a seller with a record, describe what you need: https://vet402.com/api/v1/find?q=<what you need>.",
  ],
];
/** The note on accepts[], reworded on 2026-12-28: it named a field this answer does not have, and the SDK. Nothing else in it changed. */
const TERMS_NOTE_1228: readonly (readonly [recorded: string, now: string])[] = [
  ["(verified_terms, verified_pay_to_by_network, facts.payees).", "(verified_terms, verified_pay_to_by_network), or with the listed recipients when there is no such purchase."],
  [", then uses the same function the vet402 SDK payOrRefuse runs before it signs.", "."],
  [" terms_match true on a network does not mean the SDK pays on that network.", ""],
  // 2026-12-29
  [" It does not change recommendation.", " When no accept matches, an ALLOW is given as WARN, with offer_mismatch when an accept differs from the record or offer_not_checked when vet402 could not compare any of them, and listing_recommendation keeps the verdict on the record."],
  ["An accept with no readable amount, payTo, scheme or asset is evidence_unavailable.", "An accept with no readable amount is still compared by network, payTo, scheme and asset, and is evidence_unavailable when that finds no difference. price_unverified: the payTo is one on record and the amount is not compared. evidence_unavailable: vet402 has no payTo on record for that network, or could not read the accept."],
];
const NOT_PAID_YET_1228 = "vet402 shows no paid test of this listing now. Hold the payment until a person decides, or pick a seller with a record.";
/** The next step of a WARN, reworded on 2026-12-28 to the instruction of /index.md: hold and ask. */
const GENERAL_WARN_1228 = "Treat this as uncertain. The record is old or incomplete. Hold the payment until a person decides, or pick another URL.";
const GENERAL_WARN = "Treat this as uncertain. The record is old or incomplete. Pay only under your own ceiling, or pick another URL.";

/**
 * The golden answers were recorded before 2026-12-28. Since then an answer also carries related_listings (empty in every
 * recorded scene), and the sentences above changed. next_action changes only where the recorded reason_codes say
 * l1_not_attempted. Every other byte, verdicts included, is still compared as recorded.
 */
function atWording1228(value: unknown): unknown {
  if (typeof value === "string") return REWORDED_1228.reduce((s, [from, to]) => (s.endsWith(from) ? s.slice(0, -from.length) + to : s), value);
  if (Array.isArray(value)) return value.map(atWording1228);
  if (typeof value !== "object" || value === null) return value;
  const codes = (value as { reason_codes?: unknown }).reason_codes;
  // An answer without a verdict recorded next_action null. Since 2026-12-28 it carries the one no-record sentence.
  const row = value as { recommendation?: unknown; rules_version?: unknown };
  const noVerdict = row.recommendation === null && row.rules_version !== undefined;
  const notPaid = Array.isArray(codes) && codes.includes("l1_not_attempted");
  return Object.fromEntries(
    Object.entries(value).flatMap(([k, v]): [string, unknown][] => {
      if (k === "next_action" && v === null && noVerdict) return [[k, NO_RECORD_STEP]];
      if (k === "next_action" && v === GENERAL_WARN) return [[k, notPaid ? NOT_PAID_YET_1228 : GENERAL_WARN_1228]];
      if (k === "terms_note" && typeof v === "string") return [[k, TERMS_NOTE_1228.reduce((s, [from, to]) => s.replace(from, to), v)]];
      if (k === "same_resource_listings") return [[k, atWording1228(v)], ["related_listings", []]];
      return [[k, atWording1228(v)]];
    }),
  );
}

/** The evidence age of a listing without a paid test, as presign returns it since 2026-12-28. Same value as check. */
const EVIDENCE_AGE_NONE_1228 = {
  "last_delivered_at": null,
  "days_since_last_delivery": null,
  "last_paid_test_at": null,
  "tier": "none",
  "max_recommendation": "WARN",
  "waived_by_caller": false,
  "fresh_within_days": 7,
  "stale_after_days": 30,
  "awaiting_confirmation": 0,
  "awaiting_confirmation_since_last_delivery": 0,
  "newest_awaiting_confirmation_at": null,
  "text": "vet402 shows no paid test that returned content from this URL now."
};
const PRESIGN_NO_MATCH_1229 = "Do not pay this offer before your user decides. It does not match the record. accepts[].reason_codes says what differs.";
/** The recorded offer has no word for a difference: the record has no terms to compare it with. */
const PRESIGN_NOT_CHECKED_1229 = "Ask your user before you pay this offer. vet402 has not checked it: it has no terms on record to compare.";
const PRESIGN_DIFFERS_1229 = ["payee_mismatch", "price_above_declared", "chain_or_asset_mismatch"];

function presignSummary1229(body: Record<string, unknown>): string {
  const codes = (body.accepts as { reason_codes: string[] }[]).flatMap((a) => a.reason_codes);
  const differs = codes.some((c) => PRESIGN_DIFFERS_1229.includes(c));
  if (body.recommendation === "WARN") return differs ? `${PRESIGN_NO_MATCH_1229} vet402 also answers WARN for this URL.` : `${PRESIGN_NOT_CHECKED_1229} vet402 answers WARN for this URL.`;
  return differs ? PRESIGN_NO_MATCH_1229 : PRESIGN_NOT_CHECKED_1229;
}
const PRESIGN_NO_LISTING_1228 = "vet402 has no listing for this URL, so it compared nothing. Ask your user before you pay a seller without a record.";

/** The comparison reads the order of the fields too, so an added field goes to its place. */
function withAfter(row: Record<string, unknown>, after: string, added: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).flatMap(([k, v]) => (k === after ? [[k, v] as const, ...Object.entries(added)] : [[k, v] as const])));
}

/**
 * Since 2026-12-29 presign names the verdict on the record in listing_recommendation (check, batch, safe_pay_plan and
 * the read behind check_x402_seller do not take the terms of a 402 and are compared as recorded). No recorded scene has ALLOW, so recommendation and reason_codes are compared as they were recorded.
 */
function withListingVerdict1229(row: Record<string, unknown>): Record<string, unknown> {
  if (row.recommendation === "ALLOW") throw new Error("a recorded scene with ALLOW needs its own expectation");
  return withAfter(row, "recommendation", { listing_recommendation: row.recommendation });
}

type Mouth1228 = { check_x402_seller: Record<string, unknown>; presign: { body: Record<string, unknown> } };

/**
 * In this scene the listing is on Base and the offer is on Celo. Since 2026-12-29 the listed recipient is compared with
 * offers on its own network, so there is nothing to compare here. Two fields of presign change, and it throws when the
 * recorded answer is another one.
 */
function offerOnAnotherNetwork1229(m: Mouth1228): Mouth1228 {
  const { accepts } = m.presign.body as { accepts: { network: string; reason_codes: string[] }[] };
  if (accepts.length !== 1 || accepts[0]!.network !== "eip155:42220" || accepts[0]!.reason_codes.join() !== "payee_mismatch") throw new Error("the recorded offer of network_unmatched changed");
  return { ...m, presign: { ...m.presign, body: { ...m.presign.body, accepts: [{ ...accepts[0]!, reason_codes: ["evidence_unavailable"] }], next_action: NOT_PAID_YET_1228 } } };
}

/**
 * Fields added on 2026-12-28, pinned per scene: others_30d on check_x402_seller, evidence_age and summary on presign.
 * One presign sentence also gained "Tell your user." Nothing recorded is dropped.
 */
function withFields1228(scene: string, mouth: unknown): unknown {
  return withFields1229(scene, withFieldsBefore1229(scene, mouth));
}

/** The listing's own terms, on answers without a delivered purchase. no_pay_to has a listing without a recipient. */
const LISTED_TERMS_1229 = {
  "about": "The seller's listing, unconfirmed by vet402. The live 402 decides.",
  "network": "eip155:8453",
  "asset": null,
  "amount": "1000",
  "pay_to": "0x0000000000000000000000000000000000000abc"
};

/** Fields added on 2026-12-29: listed_terms, and the verdict on each alternative. The verdict of the answer and its reason codes are compared as recorded. */
function withFields1229(scene: string, mouth: unknown): unknown {
  if (typeof mouth !== "object" || mouth === null || !("presign" in mouth)) return mouth;
  const m = mouth as Mouth1228;
  if (!["base", "alternatives", "solana_sibling", "no_pay_to"].includes(scene)) return mouth;
  if (m.check_x402_seller.verified_terms !== null) throw new Error("listed_terms belongs to answers without verified_terms");
  const judged = (rows: unknown) => (rows as object[]).map((row) => ({ ...row, recommendation: "ALLOW" }));
  const body = m.presign.body;
  return {
    ...m,
    check_x402_seller: { ...withAfter(m.check_x402_seller, "verified_terms", { listed_terms: { ...LISTED_TERMS_1229, ...(scene === "no_pay_to" ? { pay_to: null } : {}), last_seen: new Date().toISOString().slice(0, 10) } }), alternatives: judged(m.check_x402_seller.alternatives) },
    presign: { ...m.presign, body: "alternatives" in body ? { ...body, alternatives: judged(body.alternatives) } : body },
  };
}

function withFieldsBefore1229(scene: string, mouth: unknown): unknown {
  if (typeof mouth !== "object" || mouth === null || !("presign" in mouth)) return mouth;
  const m = scene === "network_unmatched" ? offerOnAnotherNetwork1229(mouth as Mouth1228) : (mouth as Mouth1228);
  const listed = scene !== "not_in_catalog";
  const next = m.presign.body.next_action;
  return {
    ...m,
    check_x402_seller: listed && scene !== "network_unmatched" ? withAfter(m.check_x402_seller, "spending_halted", { others_30d: { payments: 0, wallets: 0 } }) : m.check_x402_seller,
    presign: {
      ...m.presign,
      body: {
        summary: listed ? presignSummary1229(m.presign.body) : PRESIGN_NO_LISTING_1228,
        ...withListingVerdict1229(withAfter(m.presign.body, "terms_note", { evidence_age: listed ? EVIDENCE_AGE_NONE_1228 : null })),
        next_action: typeof next === "string" ? next.replace("or a higher price. Read accepts[]", "or a higher price. Tell your user. Read accepts[]") : next,
      },
    },
  };
}

export function goldenMouthExpected(scene: string, goldenMouth: unknown): unknown {
  return withFields1228(scene, atWording1228(goldenMouthAsRecorded(scene, goldenMouth)));
}

function goldenMouthAsRecorded(scene: string, goldenMouth: unknown): unknown {
  // 2026-12-28: 記録の無い URL の safe_pay_plan は、そのまま写せる支払いの行を出さない。ほかの欄は見本のまま比べる。
  if (scene === "not_in_catalog") {
    const mouth = goldenMouth as { safe_pay_plan: Record<string, unknown> };
    return atCurrentRulesVersion({ ...mouth, safe_pay_plan: { ...mouth.safe_pay_plan, sdk_call: null } });
  }
  if (scene !== "network_unmatched") return atCurrentRulesVersion(goldenMouth);
  if (typeof goldenMouth !== "object" || goldenMouth === null) return goldenMouth;
  return atCurrentRulesVersion({ ...(goldenMouth as Record<string, unknown>), batch: BLOCK_LIST_GOLDEN_NETWORK_UNMATCHED_BATCH });
}
