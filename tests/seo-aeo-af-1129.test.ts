// 2026-11-29 依頼 AF: refunds title, Bazaar by-resource on check-a-seller, deprecated 0-100 score copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { publicEnglishFaults } from "@/lib/diagnose/copy";
import { CHECK_SELLER_SECTIONS } from "@/lib/x402/check-a-seller-sections";
import { METHODOLOGY_IN_60 } from "@/lib/observatory/methodology-copy";
import {
  PUBLIC_SCORE_DEPRECATED_ENDPOINT_LEAD,
  PUBLIC_SCORE_DEPRECATED_NOTE,
} from "@/lib/scoring/public-score-ui-copy";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const REFUNDS_TITLE = "x402 refunds: failed payment and non-delivery";

/** Line-level allowlist: a violation is ignored only when rel matches and the line contains lineIncludes. */
export const SCORE_PROSE_LINE_ALLOWLIST: ReadonlyArray<{
  rel: string;
  lineIncludes: string;
  reason: string;
}> = [
  {
    rel: "src/lib/scoring/engine.ts",
    lineIncludes: "trustScore",
    reason: "internal score engine field names, not public copy",
  },
  {
    rel: "src/lib/scoring/payee-engine.ts",
    lineIncludes: "on the leaderboard",
    reason: "engine comment citing a historical benchmark inconsistency",
  },
  {
    rel: "src/lib/decision/decide.ts",
    lineIncludes: "include_score",
    reason: "transitional include_score response field on the decision API",
  },
  {
    rel: "src/lib/api/score-deprecation.ts",
    lineIncludes: "0-100 score is deprecated",
    reason: "machine-readable deprecation object on score API responses",
  },
  {
    rel: "src/components/docs/ApiDocsRest.tsx",
    lineIncludes: "deprecated in September 2026",
    reason: "API reference section that labels score calls as deprecated migration-only",
  },
  {
    rel: "src/components/docs/ApiDocsRest.tsx",
    lineIncludes: "These bands apply only to the deprecated",
    reason: "score bands subsection scoped to deprecated endpoints only",
  },
  {
    rel: "src/app/playground/page.tsx",
    lineIncludes: "trustScore",
    reason: "interactive demo of deprecated score JSON during migration",
  },
  {
    rel: "src/lib/blog.ts",
    lineIncludes: "Editor's note (September 2026)",
    reason: "historical blog post with a September 2026 editor's note at the top",
  },
  {
    rel: "src/lib/x402/trust-score-sections.ts",
    lineIncludes: "deprecated its 0 to 100",
    reason: "trust-score explainer page copy about deprecation",
  },
  {
    rel: "src/lib/scoring/public-score-ui-copy.ts",
    lineIncludes: "Primary integration path for x402 API middleware",
    reason: "constant quoted on the decision endpoint row only (x402 middleware calls decision, never check)",
  },
  {
    rel: "src/lib/docs/mcp-page-text.ts",
    lineIncludes: "0 to 10000",
    reason: "Wilson basis points 0 to 10000, not the trust score API",
  },
  {
    rel: "src/app/signup/page.tsx",
    lineIncludes: "score lookups",
    reason: "signup explains keyed quota for deprecated score API during migration",
  },
  {
    rel: "src/app/signup/layout.tsx",
    lineIncludes: "score lookups",
    reason: "signup metadata for keyed score lookup quota during migration",
  },
  {
    rel: "src/app/pricing/page.tsx",
    lineIncludes: "score lookups",
    reason: "pricing tiers for deprecated score API quota during migration",
  },
  {
    rel: "src/app/page.tsx",
    lineIncludes: "score lookups",
    reason: "home funnel mentions keyed score quota, not primary integration path",
  },
  {
    rel: "src/app/legal/terms/page.tsx",
    lineIncludes: "challenge a score",
    reason: "legal terms on disputing a published score",
  },
  {
    rel: "src/app/legal/terms/page.tsx",
    lineIncludes: "lookup quota on the score API",
    reason: "terms describe paid score API quota",
  },
  {
    rel: "src/app/dashboard/lookup/page.tsx",
    lineIncludes: "score lookup",
    reason: "dashboard tool for keyed deprecated score lookups",
  },
  {
    rel: "src/app/dashboard/logs/page.tsx",
    lineIncludes: "trust score lookups",
    reason: "dashboard usage log for deprecated score API",
  },
  {
    rel: "src/app/api/v1/wallets/",
    lineIncludes: "trustScore",
    reason: "score API route handler response shape",
  },
  {
    rel: "src/app/api/v1/agents/",
    lineIncludes: "trustScore",
    reason: "score API route handler response shape",
  },
  {
    rel: "src/app/api/v1/payees/",
    lineIncludes: '"score"',
    reason: "payee score API route handler response shape",
  },
  {
    rel: "public/llms.txt",
    lineIncludes: "deprecated its 0 to 100",
    reason: "llms.txt index blurb states score deprecation",
  },
  {
    rel: "public/llms-full-prose.txt",
    lineIncludes: "were deprecated in September 2026",
    reason: "llms-full opens with score API deprecation and decision migration",
  },
  {
    rel: "src/lib/docs/api-endpoints-data.tsx",
    lineIncludes: "It has no 0 to 100 rating and no user reviews.",
    reason: "denial: the paid check answer has no such rating",
  },
  {
    rel: "src/lib/paid-check/bazaar.ts",
    lineIncludes: "It has no 0 to 100 rating and no user reviews.",
    reason: "denial: the paid check answer has no such rating",
  },
  {
    rel: "src/lib/x402/seller-reputation-sections.ts",
    lineIncludes: "None of them returns a 0 to 100 score.",
    reason: "denial: the seller check answers have no score",
  },
];

const PRE_FIX_MISLEADING_COPY: ReadonlyArray<{ label: string; line: string }> = [
  {
    label: "api docs wallet score note",
    line: "Score by wallet address. Primary integration path for x402 API middleware.",
  },
  {
    label: "leaderboard abstract API key pitch",
    line:
      "The latest verdict per subject, ranked by score. Every row is computed from public on-chain state. This is not the observatory and not a payee score. Run the same lookup yourself with an API key.",
  },
  {
    label: "leaderboard empty state lookup pitch",
    line: "Want to be the first real entry? Get an API key and run a lookup.",
  },
];

const SCORE_UI_PAGES = [
  "src/app/leaderboard/page.tsx",
  "src/app/agent/[agentId]/page.tsx",
  "src/app/payee/[address]/page.tsx",
] as const;

const FORBIDDEN_SCORE_PHRASES: ReadonlyArray<{ re: RegExp; label: string }> = [
  { re: /returns today/i, label: "returns today" },
  { re: /stays available to API/i, label: "stays available to API" },
  { re: /sold by lookup quota/i, label: "sold by lookup quota" },
  { re: /Scoring \(the 0/i, label: "Scoring (the 0… present tense" },
  { re: /trust score this API returns/i, label: "trust score this API returns" },
];

const SCORE_MENTION = /(?<![0-9])0\s*(?:–|-|to)\s*100\b|(?<![0-9])0–100\b|(?<![0-9])0-100\b/i;
const SCORE_OK =
  /deprecated (in September 2026|its 0|its own 0)|older (signal|API|opinion)|transitional 0|Editor's note \(September 2026\)|were the older|not L0|never an L0|never a L0|separate 0|not these L0|not 0 to 100 scores|shows no 0 to 100|Instead of 0 to 100/i;

function lineAllowReason(rel: string, line: string): string | null {
  for (const { rel: allowRel, lineIncludes, reason } of SCORE_PROSE_LINE_ALLOWLIST) {
    if (rel !== allowRel && !rel.startsWith(`${allowRel}/`)) continue;
    if (line.includes(lineIncludes)) return reason;
  }
  return null;
}

function walkPublicFiles(dir: string, base: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) {
      if (name === "node_modules" || name === ".next") continue;
      walkPublicFiles(abs, base, out);
    } else if (/\.(tsx?|md|txt)$/.test(name)) {
      out.push(relative(base, abs));
    }
  }
  return out;
}

function extractProse(src: string): string[] {
  const noComments = src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, " ");
  const literals = [...noComments.matchAll(/`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"/g)].map((m) =>
    m[0].slice(1, -1),
  );
  const jsx = [...noComments.matchAll(/>([^<>{}\n]+)</g)]
    .map((m) => m[1]!.trim())
    .filter((t) => t.length > 0 && !/^\{/.test(t));
  return [...literals, ...jsx];
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 8);
}

export function scoreCopyViolationLine(line: string): string | null {
  if (/Primary integration path/i.test(line)) {
    if (!/deprecated/i.test(line)) return "Primary integration path without deprecation";
  }
  const hasScoreCue =
    /\btrust score\b|\bLive (?:trust |payee )?score\b|\branked by score\b|\/score\b/i.test(line) ||
    SCORE_MENTION.test(line);
  const hasPitchCue = /\bAPI key\b|\brun a lookup\b|\bscore lookups?\b/i.test(line);
  if (hasScoreCue && hasPitchCue && !/deprecated|transitional|migration|older signal/i.test(line)) {
    return "score surface plus API key or lookup without deprecation";
  }
  if (
    /\bGet an API key\b/i.test(line) &&
    /\blookup\b/i.test(line) &&
    !/deprecated|transitional|migration|score lookup quota/i.test(line)
  ) {
    return "API key plus lookup without deprecation";
  }
  if (SCORE_MENTION.test(line) && !SCORE_OK.test(line) && !/deprecated/i.test(line)) {
    return "0–100 without deprecation context";
  }
  for (const { re, label } of FORBIDDEN_SCORE_PHRASES) {
    if (re.test(line)) return label;
  }
  return null;
}

test("refunds page title and H1 answer failed payment queries", () => {
  const src = read("src/app/x402/refunds/page.tsx");
  assert.match(src, new RegExp(REFUNDS_TITLE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(src, /getObservatoryStatsCached/);
  assert.doesNotMatch(src, /REFUNDS_SNAPSHOT/);
  assert.doesNotMatch(src, /2026-11-09.*14427/);
  const withBrand = `${REFUNDS_TITLE} | vet402`;
  assert.ok(withBrand.length <= 62, `title with brand is ${withBrand.length} chars: ${withBrand}`);
  for (const line of extractProse(src)) {
    if (line.length < 40 || /^[a-z]{2}-[A-Z]{2}$/.test(line)) continue;
    assert.deepEqual(publicEnglishFaults(line), [], `refunds prose: ${line.slice(0, 80)}`);
  }
});

test("check-a-seller names Bazaar and by-resource curl", () => {
  const page = read("src/app/x402/check-a-seller/page.tsx");
  assert.match(page, /bazaarDelivery/);
  assert.match(CHECK_SELLER_SECTIONS.bazaarDelivery.title, /Check an x402 Bazaar seller before paying/);
  assert.match(CHECK_SELLER_SECTIONS.bazaarDelivery.body, /\/api\/v1\/delivery\/by-resource/);
  assert.match(CHECK_SELLER_SECTIONS.bazaarDelivery.body, /curl -sLG/);
});

test("llms.txt lists refunds and check-a-seller with updated blurbs", () => {
  const llms = read("public/llms.txt");
  assert.ok(llms.includes("https://vet402.com/x402/refunds"));
  assert.match(llms, /failed payment and non-delivery/);
  assert.match(llms, /Bazaar delivery by resource/);
  assert.doesNotMatch(llms, /after a run — compare/);
});

test("pre-fix misleading score copy is caught by the scanner", () => {
  for (const { label, line } of PRE_FIX_MISLEADING_COPY) {
    assert.ok(scoreCopyViolationLine(line), `expected violation for ${label}`);
  }
});

test("public score UI pages import the shared deprecation note constant", () => {
  for (const rel of SCORE_UI_PAGES) {
    const src = read(rel);
    assert.match(
      src,
      /PUBLIC_SCORE_DEPRECATED_NOTE/,
      `${rel} must render PUBLIC_SCORE_DEPRECATED_NOTE beside the score`,
    );
  }
});

test("api endpoints table marks score routes deprecated and points integration at check", () => {
  const data = read("src/lib/docs/api-endpoints-data.tsx");
  assert.match(data, /deprecatedScore: true/);
  assert.match(data, /PUBLIC_SCORE_DEPRECATED_ENDPOINT_LEAD/);
  assert.match(data, /API_DOCS_PRIMARY_INTEGRATION_LEAD/);
  assert.doesNotMatch(
    data,
    /Score by wallet address\. Primary integration path/,
    "wallet score note must not pitch primary integration",
  );
  assert.doesNotMatch(
    data,
    /API_DOCS_PRIMARY_INTEGRATION_LEAD\} Key-less REST twin/,
    "the check row must not claim to be the middleware path (packages/middleware calls decision, not check)",
  );
  assert.equal((data.match(/\$\{API_DOCS_PRIMARY_INTEGRATION_LEAD\}/g) ?? []).length, 1);
  const section = read("src/components/docs/ApiEndpointsSection.tsx");
  assert.match(section, /deprecatedScore/);
});

test("methodology In 60 seconds rendered prose keeps in before section 10", () => {
  const body = METHODOLOGY_IN_60.replace(/section 10\.$/, "");
  const rendered = `${body}section 10.`;
  assert.match(
    rendered,
    /in one line each, in section 10\./,
    "rendered summary must read in one line each, in section 10.",
  );
  assert.doesNotMatch(
    read("src/app/observatory/methodology/page.tsx"),
    /replace\(\/ in section 10/,
    "do not strip the in before section 10",
  );
});

test("public surface does not pitch 0–100 as the current API", () => {
  const roots = ["src", "public", "content"].map((d) => join(ROOT, d)).filter((d) => statSync(d).isDirectory());
  const files = roots.flatMap((d) => walkPublicFiles(d, ROOT));
  const hits: Array<{ rel: string; line: string; why: string }> = [];

  for (const rel of files) {
    const src = read(rel);
    const prose = extractProse(src);
    const seen = new Set<string>();
    for (const chunk of prose) {
      for (const line of splitSentences(chunk)) {
        if (seen.has(line)) continue;
        seen.add(line);
        const why = scoreCopyViolationLine(line);
        if (!why) continue;
        if (lineAllowReason(rel, line)) continue;
        hits.push({ rel, line: line.slice(0, 140), why });
      }
    }
  }

  assert.deepEqual(
    hits,
    [],
    hits.map((h) => `${h.rel}: ${h.why} — ${h.line}`).join("\n") || "ok",
  );
});

test("blog trust-score post opens with September 2026 deprecation note", () => {
  const blog = read("src/lib/blog.ts");
  assert.match(
    blog,
    /Editor's note \(September 2026\): The 0 to 100 trust score API this post describes was deprecated/,
  );
});

test("shared deprecation note constant matches pages", () => {
  assert.match(PUBLIC_SCORE_DEPRECATED_NOTE, /deprecated in September 2026/);
  assert.match(PUBLIC_SCORE_DEPRECATED_NOTE, /check\?url=/);
  assert.match(PUBLIC_SCORE_DEPRECATED_ENDPOINT_LEAD, /Deprecated September 2026/);
});