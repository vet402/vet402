// ============================================================
// 2026-12-08 監査 F 可用性（−3「RPC 停止時の劣化試験」）。
//
// 既存の試験が押さえているのは、エンジン単体の fail-closed（payee-fail-closed /
// verdict-consistency：上流の一部が落ちると BLOCK）と、DB 不通の入口
// （db-outage-fail-closed：503＋Retry-After）と、health の probe の写像
// （health-liveness-status）。
//
// 無かった経路: **チェーンの読み取りが全部落ちた**とき（RPC が接続を拒否し、
// Blockscout も Alchemy も答えない）、**判定の API の入口**が何を返すか。
// エンジンが投げれば route の catch が 503 scoring_unavailable を返す——それは
// 「判定できない」ではなく「サービスが落ちた」に見え、呼び手の SDK は再試行の嵐に入る。
// ここでは入口から叩いて、次を固定する:
//   - HTTP は 5xx ではない（200）
//   - 本文が degraded: true を名乗り、読めなかった入力を flags で名指しする
//   - 推奨は BLOCK（読めなかった物を「問題なし」にしない）
//   - 同じ劣化した判定をキャッシュして、RPC が戻った後も出し続けない
// 旧スコア（wallets/{address}/score）は束縛の解決で投げて 503 になる。文書化された契約なので
// 変えずに、500 で落ちないことだけを固定する（下の試験の注を参照）。
// ============================================================
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { Address } from "viem";
import { __setDbForTests } from "@/lib/db/client";
import { resetBlockscoutRateGate } from "@/lib/chain/blockscout";
import { invalidateWalletMetricsCache } from "@/lib/chain/wallet-metrics";
import { invalidatePayeeScoreCache } from "@/lib/scoring/payee-engine";
import { GET as payeeScore } from "@/app/api/v1/payees/[address]/score/route";
import { GET as walletScore } from "@/app/api/v1/wallets/[address]/score/route";

const WALLET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045" as Address;
const DEV_KEY = "dev_local_rpc_outage_key";
const realFetch = globalThis.fetch;
let upstreamCalls = 0;

/** RPC・Blockscout・Alchemy の全部が接続を拒否する。viem の http transport も fetch を通る。 */
function chainDown(): void {
  globalThis.fetch = (async () => {
    upstreamCalls += 1;
    throw Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    });
  }) as typeof fetch;
}

function req(path: string): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    headers: { authorization: `Bearer ${DEV_KEY}` },
  });
}

function freshCaches(): void {
  invalidatePayeeScoreCache(WALLET);
  invalidateWalletMetricsCache(WALLET);
  resetBlockscoutRateGate();
}

beforeEach(() => {
  process.env.DEV_API_KEY = DEV_KEY;
  process.env.BLOCKSCOUT_MIN_INTERVAL_MS = "0";
  process.env.BLOCKSCOUT_COOLDOWN_MS = "0";
  process.env.BLOCKSCOUT_API_URL = "https://base.blockscout.test.invalid/api";
  process.env.BASE_RPC_URL = "https://rpc.test.invalid";
  delete process.env.SKIP_CHAIN_READS;
  delete process.env.DATABASE_URL;
  __setDbForTests(null);
  upstreamCalls = 0;
  freshCaches();
  chainDown();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  freshCaches();
  delete process.env.DEV_API_KEY;
  delete process.env.BLOCKSCOUT_MIN_INTERVAL_MS;
  delete process.env.BLOCKSCOUT_COOLDOWN_MS;
});

test("payees/{address}/score: チェーン全断でも 5xx にせず、degraded の BLOCK を返す", async () => {
  const res = await payeeScore(req(`/api/v1/payees/${WALLET}/score`), {
    params: Promise.resolve({ address: WALLET }),
  });
  const body = await res.json();
  assert.ok(res.status < 500, `HTTP ${res.status} ${JSON.stringify(body).slice(0, 200)}`);
  assert.equal(res.status, 200);
  assert.ok(upstreamCalls > 0, "上流を実際に叩いた（キャッシュや SKIP で素通りしていない）");
  assert.equal(body.degraded, true, "劣化を名乗る");
  assert.equal(body.recommendation, "BLOCK", "読めなかった物を通さない");
  const flags: string[] = body.signals?.flags ?? [];
  assert.ok(
    flags.some((f) => f.endsWith("_unavailable")),
    `読めなかった入力を名指しする: ${JSON.stringify(flags)}`,
  );
});

test("wallets/{address}/score（非推奨）: チェーン全断は文書どおりの 503 scoring_unavailable で、500 の落ち方をしない", async () => {
  // 2026-12-08 実測: 素のウォレットの採点は最初に ERC-8004 の束縛を引く（resolveAgentIdByWallet）。
  // RPC が死ぬと checkpoint→tip の計画が立たず agent_resolve_unavailable で投げ、route の catch が
  // 503 を返す。payee の経路（上の試験）と契約が違う。旧スコアは「値を変えない」移行期間の面で、
  // 503 scoring_unavailable は docs/openapi.yaml に載った契約なので、ここでは変えずに固定する。
  // 変えるなら openapi と MCP の tool-errors と一緒に変え、この試験を書き換える。
  const res = await walletScore(req(`/api/v1/wallets/${WALLET}/score`), {
    params: Promise.resolve({ address: WALLET }),
  });
  assert.ok(upstreamCalls > 0);
  assert.equal(res.status, 503);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  assert.deepEqual(await res.json(), {
    error: "scoring_unavailable",
    message: "vet402 could not read the chain data for this score. No unit was charged. Send the same request again in 30 seconds.",
    documentation: "https://vet402.com/docs/api",
  });
});

test("劣化した判定はキャッシュされない: RPC が戻った次の呼び出しで上流を読み直す", async () => {
  await payeeScore(req(`/api/v1/payees/${WALLET}/score`), {
    params: Promise.resolve({ address: WALLET }),
  });
  const callsDuringOutage = upstreamCalls;
  assert.ok(callsDuringOutage > 0);
  // まだ全断のまま 2 回目。キャッシュされていれば上流は叩かれない。
  await payeeScore(req(`/api/v1/payees/${WALLET}/score`), {
    params: Promise.resolve({ address: WALLET }),
  });
  assert.ok(
    upstreamCalls > callsDuringOutage,
    "劣化した判定を覚えて返すと、RPC が戻っても BLOCK を出し続ける",
  );
});
