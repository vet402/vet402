// 2026-12-22: /api/cron/index-settlements の 13:00 UTC の回で、BNB（eip155:56）は最初の区切りから RPC に
// `-32602 Archive requests require a personal token.` で断られ、checkpoint が進まなかった。route は ok:true / 200 を
// 返したので誰も気づかなかった。
//  (1) この cron の EVM 索引から BNB を外す（BNB は launchd の scripts/index-evm-chains.ts が進める）。
//  (2) どれかのチェーンの skipped が error: で始まれば ok:false / 500。正常な skipped は失敗に数えない。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BNB_CAIP2 } from "@/lib/chain/bnb";
import {
  EVM_INDEX_CHAINS,
  EVM_INDEX_EXCLUDED_SKIP,
  evmChainsForRun,
  evmIndexFailures,
  indexEvm,
  type EvmIndexSummary,
} from "@/lib/settlements/index-evm";
import { parseChainsArg } from "../scripts/index-evm-chains";

const ROUTE = "src/app/api/cron/index-settlements/route.ts";

function row(chain: string, skipped?: string): EvmIndexSummary {
  return { chain, ...(skipped === undefined ? {} : { skipped }), payees: 0, logs: 0, inserted: 0, updated: 0 };
}

test("evmChainsForRun: drops only the excluded CAIP-2 and keeps table order", () => {
  const all = EVM_INDEX_CHAINS.map((c) => c.caip2);
  assert.ok(all.includes(BNB_CAIP2));
  const run = evmChainsForRun([BNB_CAIP2]).map((c) => c.caip2);
  assert.deepEqual(run, all.filter((c) => c !== BNB_CAIP2));
  assert.deepEqual(evmChainsForRun().map((c) => c.caip2), all);
});

test("indexEvm: an excluded chain is never scanned and is reported as a non-error skip", async () => {
  // DATABASE_URL は無い（npm test は env -u DATABASE_URL）。走査した本は indexEvmChain が投げて error: になる。
  // BNB が error: にならず excluded_from_this_run なら、BNB は走査されていない。
  const prev = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const out = await indexEvm({ budgetMs: 1_000, excludeChains: [BNB_CAIP2] });
    assert.deepEqual(out.map((s) => s.chain), EVM_INDEX_CHAINS.map((c) => c.caip2));
    const bnb = out.find((s) => s.chain === BNB_CAIP2);
    assert.equal(bnb?.skipped, EVM_INDEX_EXCLUDED_SKIP);
    for (const s of out.filter((x) => x.chain !== BNB_CAIP2)) assert.match(s.skipped ?? "", /^error:/);
    const failed = evmIndexFailures(out);
    assert.equal(failed.length, EVM_INDEX_CHAINS.length - 1);
    assert.ok(!failed.some((f) => f.startsWith(`${BNB_CAIP2}:`)));
  } finally {
    if (prev !== undefined) process.env.DATABASE_URL = prev;
  }
});

test("evmIndexFailures: only skipped values starting with error: count as failures", () => {
  const ok = [
    row("eip155:8453"),
    row("eip155:42220", "CELO_RPC_URL_unset"),
    row("eip155:5042", "no_known_payees"),
    row("eip155:4217", "caught_up"),
    row(BNB_CAIP2, EVM_INDEX_EXCLUDED_SKIP),
  ];
  assert.deepEqual(evmIndexFailures(ok), []);
  const msg = "error:RPC Request failed. Details: Archive requests require a personal token.";
  assert.deepEqual(evmIndexFailures([...ok, row(BNB_CAIP2, msg)]), [`${BNB_CAIP2}: ${msg}`]);
});

test("route: excludes BNB from the EVM index and answers ok:false / 500 when a chain failed", () => {
  const src = readFileSync(ROUTE, "utf8");
  assert.match(src, /const CRON_EXCLUDED_EVM_CHAINS = \[BNB_CAIP2\];/);
  assert.match(src, /indexEvm\(\{[^}]*excludeChains: CRON_EXCLUDED_EVM_CHAINS[^}]*\}\)/);
  assert.match(src, /const failed = evmIndexFailures\(evm\);/);
  assert.match(src, /\{ ok: failed\.length === 0, failed,/);
  assert.match(src, /\{ status: failed\.length === 0 \? 200 : 500 \}/);
  assert.doesNotMatch(src, /NextResponse\.json\(\{ ok: true, testWallets/);
});

test("other BNB paths are unchanged: recover-late keeps the bnb lane, the launchd CLI still accepts eip155:56", () => {
  const src = readFileSync(ROUTE, "utf8");
  const lanes = src.match(/lanes: \[([^\]]*)\]/);
  assert.ok(lanes);
  assert.ok(lanes[1].includes('"bnb"'));
  assert.deepEqual(parseChainsArg(BNB_CAIP2, EVM_INDEX_CHAINS).map((c) => c.caip2), [BNB_CAIP2]);
});
