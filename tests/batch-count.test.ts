import { execFileSync } from "node:child_process";
// batch の判定件数（チェーン・重複・判定なし）と公開文の欄名。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  batchDecisionUsageCounts,
  type ParsedBatchItem,
} from "@/lib/api/check-batch-handler";
import { decisionUsageChainOfFresh200, publishMonthlyRelations } from "@/lib/api/decision-usage";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";

function okItem(url: string, method: string | null, index: number): ParsedBatchItem {
  const dedupeKey = `${url}\0${method ?? ""}`;
  return {
    ok: true,
    index,
    url,
    method,
    dedupeKey,
    wantsTerms: false,
    acceptRaw: null,
  };
}

function loadedAllow(network: string): {
  kind: "ok";
  fields: { recommendation: string; not_in_catalog: boolean };
  out: CheckSellerOutput;
  usageNetwork: string;
  decision: null;
} {
  return {
    kind: "ok",
    fields: { recommendation: "ALLOW", not_in_catalog: false },
    out: { recommendation: "ALLOW", not_in_catalog: false } as CheckSellerOutput,
    usageNetwork: network,
    decision: null,
  };
}

test("decisionUsageChainOfFresh200 matches keyed GET check rules", () => {
  const body = { recommendation: "ALLOW", not_in_catalog: false };
  assert.equal(decisionUsageChainOfFresh200(body, "eip155:42220"), "eip155:42220");
  assert.equal(decisionUsageChainOfFresh200(body, "eip155:42220", true), "");
  assert.equal(decisionUsageChainOfFresh200({ recommendation: null }, "eip155:42220"), "");
  assert.equal(decisionUsageChainOfFresh200(body, ""), "");
});

test("batchDecisionUsageCounts: two Celo verdicts and one invalid element", () => {
  const a = "https://api.example.org/a";
  const b = "https://api.example.org/b";
  const parsed = [okItem(a, null, 0), okItem(b, null, 1), { ok: false, index: 2, error: "invalid_url" }];
  const loaded = new Map([
    [(parsed[0] as Extract<ParsedBatchItem, { ok: true }>).dedupeKey, loadedAllow("eip155:42220")],
    [(parsed[1] as Extract<ParsedBatchItem, { ok: true }>).dedupeKey, loadedAllow("eip155:42220")],
  ]);
  assert.deepEqual(batchDecisionUsageCounts(parsed as ParsedBatchItem[], loaded as never), new Map([["eip155:42220", 2]]));
});

test("batchDecisionUsageCounts: same URL three times counts once", () => {
  const url = "https://api.example.org/a";
  const parsed = [okItem(url, null, 0), okItem(url, null, 1), okItem(url, null, 2)];
  const loaded = new Map([[ (parsed[0] as Extract<ParsedBatchItem, { ok: true }>).dedupeKey, loadedAllow("eip155:42220")]]);
  assert.deepEqual(batchDecisionUsageCounts(parsed as ParsedBatchItem[], loaded as never), new Map([["eip155:42220", 1]]));
});

test("batchDecisionUsageCounts: Celo and Base each add one", () => {
  const parsed = [okItem("https://api.example.org/celo", null, 0), okItem("https://api.example.org/base", null, 1)];
  const loaded = new Map([
    [(parsed[0] as Extract<ParsedBatchItem, { ok: true }>).dedupeKey, loadedAllow("eip155:42220")],
    [(parsed[1] as Extract<ParsedBatchItem, { ok: true }>).dedupeKey, loadedAllow("eip155:8453")],
  ]);
  assert.deepEqual(
    batchDecisionUsageCounts(parsed as ParsedBatchItem[], loaded as never),
    new Map([
      ["eip155:42220", 1],
      ["eip155:8453", 1],
    ]),
  );
});

test("batchDecisionUsageCounts: null verdict and broken load add nothing", () => {
  const parsed = [okItem("https://api.example.org/a", null, 0), okItem("https://api.example.org/b", null, 1)];
  const loaded = new Map([
    [
      (parsed[0] as Extract<ParsedBatchItem, { ok: true }>).dedupeKey,
      {
        kind: "ok" as const,
        fields: { recommendation: null, not_in_catalog: false },
        out: { recommendation: null } as CheckSellerOutput,
        usageNetwork: "eip155:42220",
        decision: null,
      },
    ],
    [(parsed[1] as Extract<ParsedBatchItem, { ok: true }>).dedupeKey, { kind: "fail" as const, error: "temporarily_unavailable" as const }],
  ]);
  assert.deepEqual(batchDecisionUsageCounts(parsed as ParsedBatchItem[], loaded as never), new Map());
});

test("publishMonthlyRelations exposes batch_calls beside decision and hook", () => {
  const rows = publishMonthlyRelations([
    { relation: "external", owners: 4, calls: 10, hook_calls: 3, batch_calls: 7 },
  ]);
  assert.deepEqual(rows[0], {
    owner_relation: "external",
    owners: 4,
    calls: 10,
    hook_calls: 3,
    batch_calls: 7,
  });
});

test("openapi and monthly page mention batch_calls and Batch check answers", () => {
  const openapi = readFileSync("docs/openapi.yaml", "utf8");
  const page = readFileSync("src/app/usage/monthly/page.tsx", "utf8");
  assert.match(openapi, /batch_calls:/);
  assert.match(page, /Batch check answers/);
  assert.match(page, /row\.batch_calls/);
});

// A key that only used the batch check has a row with count = 0. A reader that counts decision callers or their
// owners must skip it, or a group below the owner minimum could be published.
test("every other reader of decision_usage_daily leaves out rows with count = 0", () => {
  const files = execFileSync("git", ["grep", "-l", "FROM decision_usage_daily", "--", "src"], { encoding: "utf8" })
    .trim()
    .split("\n")
    .sort();
  // decision-usage.ts sums each column. dormant-key-mail.ts asks if the key was used at all, and a batch check is use.
  const byDesign = ["src/lib/api/decision-usage.ts", "src/lib/onboarding/dormant-key-mail.ts"];
  const others = files.filter((f) => !byDesign.includes(f));
  assert.deepEqual(others, [
    "src/lib/api/client-usage-public.ts",
    "src/lib/api/client-usage-weekly.ts",
    "src/lib/stats/public-stats.ts",
  ]);
  for (const f of others) {
    const parts = readFileSync(f, "utf8").split("FROM decision_usage_daily").slice(1);
    for (const part of parts) assert.match(part.slice(0, 260), /^[^`]*?\b(du\.)?count > 0/, f);
  }
});
