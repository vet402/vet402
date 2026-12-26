// ブロック名簿を判定の口へ効かせる（設計 2026-12-27）。変異 3 つは本ファイル末尾のコメントを壊して確かめる。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ManualListLookupSession,
  decidePayerWithManualList,
  sellerWalletsForManualList,
} from "@/lib/decision/manual-list-enforce";
import type { DecisionResult } from "@/lib/decision/decide";
import { checkSellerCacheKeyParts } from "@/lib/api/check-seller-cache";
import { parseListCsvDetailed } from "@/lib/util/csv";

test("ManualListLookupSession: seeded policy is reused without a second lookup", async () => {
  const session = new ManualListLookupSession();
  session.seedPolicyForTest("key-a", "0x000000000000000000000000000000000001", {
    effective: "blacklist",
    visible: "blacklist",
    isGlobal: false,
  });
  assert.equal(await session.isSellerBlacklisted("key-a", ["0x000000000000000000000000000000000001"]), true);
  assert.equal(await session.policyFor("key-a", "0x000000000000000000000000000000000001").then((p) => p.effective), "blacklist");
});

test("decidePayerWithManualList: applies operatorBlacklist only after list hit", async () => {
  const session = new ManualListLookupSession();
  session.seedPolicyForTest("k1", "0x00000000000000000000000000000000000000aa", {
    effective: "blacklist",
    visible: "blacklist",
    isGlobal: false,
  });
  const calls: boolean[] = [];
  const baseDecision = {
    recommendation: "ALLOW",
    reason_codes: ["l0_pass"],
    facts: { payees: [] },
    verified_terms: { pay_to: "0x00000000000000000000000000000000000000aa" },
    verified_pay_to_by_network: [],
    catalog_pay_to: null,
  } as unknown as DecisionResult;

  const result = await decidePayerWithManualList(
    async (req) => {
      calls.push(req.operatorBlacklist);
      if (!req.operatorBlacklist) return baseDecision;
      return {
        ...baseDecision,
        recommendation: "BLOCK",
        reason_codes: ["operator_blacklist", "l0_pass"],
      } as DecisionResult;
    },
    { role: "payer", observatoryId: "obs-1", skipScore: true },
    {
      apiKeyId: "k1",
      resource: { payee_id: "eip155:8453:0x00000000000000000000000000000000000000aa" },
      session,
    },
  );

  assert.deepEqual(calls, [false, true]);
  assert.equal(result?.recommendation, "BLOCK");
});

test("sellerWalletsForManualList: collects payee_id and verified pay_to", () => {
  const wallets = sellerWalletsForManualList(
    { payee_id: "eip155:8453:0x00000000000000000000000000000000000000bb" },
    {
      catalog_pay_to: "0x00000000000000000000000000000000000000cc",
      verified_terms: { pay_to: "0x00000000000000000000000000000000000000dd" },
      verified_pay_to_by_network: [],
      facts: { payees: ["eip155:1:0x00000000000000000000000000000000000000ee"] },
    } as unknown as DecisionResult,
  );
  assert.deepEqual(new Set(wallets), new Set([
    "0x00000000000000000000000000000000000000bb",
    "0x00000000000000000000000000000000000000cc",
    "0x00000000000000000000000000000000000000dd",
    "0x00000000000000000000000000000000000000ee",
  ]));
});

test("check seller cache key: list context is not part of the shared cache key", () => {
  const a = checkSellerCacheKeyParts("https://api.example.org/x", "GET", "eip155:8453");
  const b = checkSellerCacheKeyParts("https://api.example.org/x", "GET", "eip155:8453");
  assert.deepEqual(a, b);
  assert.equal(a?.length, 3);
});

test("parseListCsvDetailed: reports skipped line numbers", () => {
  const parsed = parseListCsvDetailed("wallet,list_type\n0x1,whitelist\nbad-row\n0x2,block");
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entries[0]?.wallet, "0x1");
  assert.ok(parsed.skippedLines.includes(3));
  assert.ok(parsed.skippedLines.includes(4));
});

// 変異 1: checkSellerBundle 内で operatorBlacklist: true への通し直しを外す → decidePayerWithManualList / pg 試験が落ちる
// 変異 2: checkSellerCacheKey に apiKeyId を足す → 「cache key: list context」試験が落ちる
// 変異 3: lookupManualListPoliciesBatch の scope を鍵なしでも customer scoped にする → pg の鍵なし全体ブロック試験が落ちる