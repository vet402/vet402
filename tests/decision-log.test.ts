import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  decisionLogKeyHash,
  decisionLogSellerUrl,
  decisionLogFromFreshCheck200,
  decisionLogFromPresign200,
  decisionLogFromResourceDecision,
  decisionLogPayTo,
} from "@/lib/api/decision-log";
import { batchDecisionLogWrites } from "@/lib/api/check-batch-handler";
import { DECISION_LOG_ENTRY_RETENTION_DAYS } from "@/lib/cron/log-retention";

test("decisionLogSellerUrl drops query, fragment and userinfo", () => {
  const raw = "https://user:pass@shop.example/path/item?api_key=secret&q=1#frag";
  assert.equal(decisionLogSellerUrl(raw), "https://shop.example/path/item");
  assert.doesNotMatch(decisionLogSellerUrl(raw)!, /secret|user:pass|#/);
});

test("decisionLogKeyHash matches spec prefix", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const expected = createHash("sha256").update(`vet402-decision-log:${id}`, "utf8").digest("hex");
  assert.equal(decisionLogKeyHash(id), expected);
});

test("decisionLogFromFreshCheck200 ignores non-Celo chains", () => {
  assert.equal(decisionLogFromFreshCheck200({ recommendation: "ALLOW" }, "eip155:8453", false), null);
});

test("decisionLogFromFreshCheck200 skips replay and null verdict", () => {
  const body = { recommendation: null, not_in_catalog: false };
  assert.equal(decisionLogFromFreshCheck200(body, "eip155:42220", true), null);
  assert.equal(decisionLogFromFreshCheck200(body, "eip155:42220", false), null);
  const fresh = decisionLogFromFreshCheck200({ recommendation: "ALLOW" }, "celo", false);
  assert.ok(fresh);
  assert.equal(fresh?.chain, "eip155:42220");
});

test("presign and resource helpers write only Celo", () => {
  assert.equal(decisionLogFromPresign200({ recommendation: "ALLOW" }, "eip155:8453"), null);
  assert.equal(decisionLogFromResourceDecision({ recommendation: "ALLOW" }, "eip155:8453"), null);
  assert.equal(decisionLogFromPresign200({ recommendation: "ALLOW" }, "eip155:42220")?.chain, "eip155:42220");
});

test("decisionLogPayTo prefers caller payee and nulls ambiguous record payees", () => {
  const body = {
    verified_terms: { pay_to: "0x" + "aa".repeat(20) },
    verified_pay_to_by_network: [
      { pay_to: "0x" + "bb".repeat(20) },
      { pay_to: "0x" + "cc".repeat(20) },
    ],
  };
  assert.equal(decisionLogPayTo(body, "0x" + "dd".repeat(20)), "0x" + "dd".repeat(20));
  assert.equal(decisionLogPayTo(body, null), "0x" + "aa".repeat(20));
  const lone = { catalog_pay_to: "0x" + "ee".repeat(20) };
  assert.equal(decisionLogPayTo(lone, null), "0x" + "ee".repeat(20));
  const two = {
    catalog_pay_to: "0x" + "aa".repeat(20),
    verified_pay_to_by_network: [{ pay_to: "0x" + "bb".repeat(20) }],
  };
  assert.equal(decisionLogPayTo(two, undefined), null);
});

test("batchDecisionLogWrites skips Base and keeps Celo ALLOW", () => {
  const key = "00000000-0000-4000-8000-000000000099";
  const parsed = [
    {
      ok: true,
      dedupeKey: "base|GET|",
      url: "https://base.example/",
      index: 0,
      wantsTerms: false,
      acceptRaw: null,
    },
    {
      ok: true,
      dedupeKey: "celo|GET|",
      url: "https://celo.example/",
      index: 1,
      wantsTerms: false,
      acceptRaw: null,
    },
  ] as never;
  const mkLoaded = (url: string, net: string, keyName: string) =>
    ({
      kind: "ok",
      fields: { recommendation: "ALLOW", not_in_catalog: false },
      out: { recommendation: "ALLOW", not_in_catalog: false, canonical_url: url },
      usageNetwork: net,
      listWallets: [],
      cacheInput: { url },
      decision: null,
      dedupeKey: keyName,
    }) as never;
  const loadedByKey = new Map([
    ["base|GET|", mkLoaded("https://base.example/", "eip155:8453", "base|GET|")],
    ["celo|GET|", mkLoaded("https://celo.example/", "eip155:42220", "celo|GET|")],
  ]);
  const rows = batchDecisionLogWrites(key, parsed, loadedByKey as never);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.chain, "eip155:42220");
  assert.equal(rows[0]?.sellerUrl, "https://celo.example/");
});

test("batchDecisionLogWrites keeps canonical_url not the submitted item url", () => {
  const key = "00000000-0000-4000-8000-000000000088";
  const canon = "https://celo-canonical.example/path";
  const alias = "https://celo-alias.example/other";
  const parsed = [
    {
      ok: true,
      dedupeKey: "celo|GET|",
      url: alias,
      index: 0,
      wantsTerms: false,
      acceptRaw: null,
    },
  ] as never;
  const loadedByKey = new Map([
    [
      "celo|GET|",
      {
        kind: "ok",
        fields: { recommendation: "ALLOW", not_in_catalog: false },
        out: { recommendation: "ALLOW", not_in_catalog: false, canonical_url: canon },
        usageNetwork: "eip155:42220",
        listWallets: [],
        cacheInput: { url: alias },
        decision: null,
        dedupeKey: "celo|GET|",
      } as never,
    ],
  ]);
  const rows = batchDecisionLogWrites(key, parsed, loadedByKey as never);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.sellerUrl, canon);
  assert.notEqual(rows[0]?.sellerUrl, alias);
});

test("privacy copy: consented entries paragraph and retention constant", () => {
  const privacy = readFileSync("src/app/legal/privacy/page.tsx", "utf8");
  assert.match(privacy, /Consented decision entries/);
  assert.match(privacy, /payee address when there is one \(the one sent with the request, or else the one in vet402/);
  assert.match(privacy, /Without that agreement no\s+entry is written/);
  assert.match(privacy, /DECISION_LOG_ENTRY_RETENTION_DAYS\.toString\(\)/);
  assert.equal(DECISION_LOG_ENTRY_RETENTION_DAYS, 180);
  const payeeLine = (privacy.match(/payee address when there is one \(the one sent with the request, or else the one in vet402[^)]*\)/)?.[0] ?? "")
    .replaceAll("&apos;", "'");
  assert.ok(payeeLine.length > 0);
  assert.doesNotMatch(payeeLine, /\b(we|our|us)\b/i);
  assert.doesNotMatch(payeeLine, /;/);
  assert.doesNotMatch(payeeLine, /—|–|--/);
  assert.doesNotMatch(payeeLine, /, not\b/);
});