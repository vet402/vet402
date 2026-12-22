// 2026-12-22: /api/cron/index-settlements の 13:00 UTC の回で、BNB（eip155:56）は最初の区切りから RPC に
// `-32602 Archive requests require a personal token.` で断られ、checkpoint が進まなかった。route は ok:true / 200 を
// 返したので誰も気づかなかった。
//  (1) この cron の EVM 索引から BNB を外す（BNB は launchd の scripts/index-evm-chains.ts が進める）。
//  (2) どれかのチェーンの skipped が error: で始まれば ok:false / 500。正常な skipped は失敗に数えない。
import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { handleIndexSettlementsCron, type IndexSettlementsCronDeps } from "@/app/api/cron/index-settlements/route";
import { BNB_CAIP2 } from "@/lib/chain/bnb";
import {
  EVM_INDEX_CHAINS,
  EVM_INDEX_EXCLUDED_SKIP,
  evmChainsForRun,
  evmIndexFailures,
  indexEvm,
  perChainBudgetMs,
  type EvmIndexSummary,
} from "@/lib/settlements/index-evm";
import { parseChainsArg } from "../scripts/index-evm-chains";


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

/** 全チェーンを索引できる状態（RPC の env に偽の値）で fn を走らせ、終わったら env を戻す。 */
async function withAllRpcEnv<T>(fn: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const c of EVM_INDEX_CHAINS) {
    saved.set(c.rpcEnv, process.env[c.rpcEnv]);
    process.env[c.rpcEnv] = "http://127.0.0.1:9/never-called";
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// 120 秒だと 20 秒の床に当たり、外す前後で配りが同じになって確かめられない。床より十分大きい予算で見る。
const BUDGET = 1_200_000;

async function budgetsOf(options: { excludeChains?: readonly string[] }): Promise<Map<string, number>> {
  const seen = new Map<string, number>();
  await withAllRpcEnv(() =>
    indexEvm({
      budgetMs: BUDGET,
      ...options,
      indexChain: async (chain, o) => {
        seen.set(chain.caip2, o?.budgetMs ?? -1);
        return row(chain.caip2, "caught_up");
      },
    }),
  );
  return seen;
}

test("indexEvm: the budget of an excluded chain is handed to the chains that run", async () => {
  const n = EVM_INDEX_CHAINS.length;
  assert.ok(n >= 3);
  const seen = await budgetsOf({ excludeChains: [BNB_CAIP2] });
  assert.equal(seen.has(BNB_CAIP2), false);
  assert.equal(seen.size, n - 1);
  const expected = Math.floor(BUDGET / (n - 1));
  // 外す前の配り方（全チェーンで割る）より多いこと。配り直しを止めると各本が BUDGET / n になって落ちる。
  assert.ok(expected > (await withAllRpcEnv(async () => perChainBudgetMs(BUDGET, EVM_INDEX_CHAINS))));
  for (const [chain, budget] of seen) assert.equal(budget, expected, chain);
});

test("indexEvm: without excludeChains every chain runs, BNB included (the default excludes nothing)", async () => {
  const seen = await budgetsOf({});
  assert.deepEqual([...seen.keys()], EVM_INDEX_CHAINS.map((c) => c.caip2));
  assert.ok(seen.has(BNB_CAIP2));
});

/** 走らせた route の依存を記録する偽物。evm は indexEvm の偽物が返す要約。 */
function fakeDeps(evm: EvmIndexSummary[]) {
  const calls = { indexEvm: [] as Parameters<NonNullable<IndexSettlementsCronDeps["indexEvm"]>>[0][], lanes: [] as unknown[], released: 0 };
  const deps: IndexSettlementsCronDeps = {
    acquireLease: async () => ({ acquired: true, release: async () => void calls.released++ }),
    loadClassifier: (async () => ({ testWallets: new Set<string>() })) as unknown as IndexSettlementsCronDeps["loadClassifier"],
    ingestL1: (async () => ({})) as unknown as IndexSettlementsCronDeps["ingestL1"],
    ingestPayments: (async () => ({})) as unknown as IndexSettlementsCronDeps["ingestPayments"],
    indexEvm: async (o) => {
      calls.indexEvm.push(o);
      return evm;
    },
    indexSolana: (async () => ({ errors: 0 })) as unknown as IndexSettlementsCronDeps["indexSolana"],
    indexXrpl: (async () => ({ errors: 0 })) as unknown as IndexSettlementsCronDeps["indexXrpl"],
    recoverLate: (async (o: { lanes?: unknown }) => {
      calls.lanes.push(o.lanes);
      return {};
    }) as unknown as IndexSettlementsCronDeps["recoverLate"],
  };
  return { deps, calls };
}

/** route を走らせ、応答と console.error に出た行（logServerErrorSafe の出口）を返す。 */
async function runRoute(deps: IndexSettlementsCronDeps) {
  const prev = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "index-settlements-test-secret";
  const logs: string[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
  try {
    const res = await handleIndexSettlementsCron(
      new NextRequest("https://vet402.com/api/cron/index-settlements", { headers: { authorization: "Bearer index-settlements-test-secret" } }),
      deps,
    );
    return { status: res.status, body: (await res.json()) as { ok: boolean; failed: string[] }, logs };
  } finally {
    console.error = orig;
    if (prev === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prev;
  }
}

test("route: excludes BNB from indexEvm and keeps the bnb late-read lane", async () => {
  const { deps, calls } = fakeDeps([row("eip155:8453", "caught_up"), row(BNB_CAIP2, EVM_INDEX_EXCLUDED_SKIP)]);
  const { status, body, logs } = await runRoute(deps);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(body.failed, []);
  assert.equal(calls.indexEvm.length, 1);
  assert.deepEqual([...(calls.indexEvm[0]?.excludeChains ?? [])], [BNB_CAIP2]);
  assert.deepEqual(calls.lanes, [["base", "celo", "bnb", "arbitrum"]]);
  assert.deepEqual(logs, []);
  assert.equal(calls.released, 1);
});

test("route: a chain with error: makes ok:false / 500, logs one line with chain and reason, and still runs later stages", async () => {
  const reason = "error:RPC Request failed. Details: Archive requests require a personal token.";
  const { deps, calls } = fakeDeps([row("eip155:8453", "caught_up"), row("eip155:42220", reason), row("eip155:5042", "ARC_RPC_URL_unset")]);
  const { status, body, logs } = await runRoute(deps);
  assert.equal(status, 500);
  assert.equal(body.ok, false);
  assert.deepEqual(body.failed, [`eip155:42220: ${reason}`]);
  assert.equal(calls.lanes.length, 1);
  assert.deepEqual(logs, [`[vouch] cron.index-settlements.evm: 1 chain(s) failed: eip155:42220: ${reason}`]);
  assert.equal(calls.released, 1);
});

test("route: the failure line goes through logServerErrorSafe's redaction (no secret reaches the log)", async () => {
  const leaked = "https://rpc.example/v2/sk_live_ABCDEFGHIJKLMNOP?apikey=zzzSECRETzzz";
  const { deps } = fakeDeps([row(BNB_CAIP2, `error:fetch ${leaked} failed`)]);
  const { status, logs } = await runRoute(deps);
  assert.equal(status, 500);
  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /cron\.index-settlements\.evm: 1 chain\(s\) failed: eip155:56: error:fetch/);
  assert.doesNotMatch(logs[0]!, /sk_live_ABCDEFGHIJKLMNOP|zzzSECRETzzz/);
});

test("the launchd CLI still accepts eip155:56", () => {
  assert.deepEqual(parseChainsArg(BNB_CAIP2, EVM_INDEX_CHAINS).map((c) => c.caip2), [BNB_CAIP2]);
});
