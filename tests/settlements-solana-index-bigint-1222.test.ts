// ============================================================
// 2026-12-22: Solana の決済索引が 12/19 から毎日、受取先ごとに
// `Cannot mix BigInt and other types` で落ちていた。
//
// 05cf29ba（12/19）で @solana/web3.js を v3 に上げ、v3 の Connection は slot と blockTime を
// bigint で返す。3248fdd9 は getSignaturesForAddress の slot だけ Number に直し、
// getParsedTransaction の blockTime は bigint のまま runSolanaIndex に渡していた。
// `tx.blockTime * 1000` が bigint × number で TypeError になり、履歴のある受取先は全部 errors に落ちる。
//
// 本番の配線（solanaIndexRpcFrom）を、v3 と同じ形（bigint）を返す偽の Connection で通す。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SOLANA_CHECKPOINT_SCOPE_PREFIX,
  runSolanaIndex,
  solanaIndexRpcFrom,
  type SolanaCheckpoint,
  type SolanaIndexDeps,
} from "@/lib/settlements/index-solana";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";

const PAYEE = "12Ec2cJmfR1C9uwejzxcuMhUgEC7wDrLgm1wBvvR5w9E";
const PAYER = "4a8o45skRPcyjAdyR8yES215Swvh8uTpZD6KLarhxCJ7";
const BLOCK_TIME = 1_766_318_511; // 2025-12-21T12:01:51Z 相当の秒

/** web3.js v3 の Connection と同じく slot・blockTime を bigint で返す偽物。 */
function v3LikeConnection() {
  return {
    async getSignaturesForAddress() {
      return [{ signature: "sigA", slot: 390_000_123n, err: null, blockTime: BigInt(BLOCK_TIME) }];
    },
    async getParsedTransaction() {
      return {
        slot: 390_000_123n,
        blockTime: BigInt(BLOCK_TIME),
        meta: {
          preTokenBalances: [
            { accountIndex: 1, mint: SOLANA_USDC_MINT, owner: PAYER, uiTokenAmount: { amount: "1000" } },
            { accountIndex: 2, mint: SOLANA_USDC_MINT, owner: PAYEE, uiTokenAmount: { amount: "0" } },
          ],
          postTokenBalances: [
            { accountIndex: 1, mint: SOLANA_USDC_MINT, owner: PAYER, uiTokenAmount: { amount: "990" } },
            { accountIndex: 2, mint: SOLANA_USDC_MINT, owner: PAYEE, uiTokenAmount: { amount: "10" } },
          ],
        },
      };
    },
  };
}

function memoryDeps(rpc: SolanaIndexDeps["rpc"]) {
  const checkpoints = new Map<string, SolanaCheckpoint>();
  const persisted: Parameters<SolanaIndexDeps["persist"]>[0][] = [];
  const deps: SolanaIndexDeps = {
    rpc,
    signatureAddressFor: (p) => p,
    async listPayees() {
      return [{ payTo: PAYEE, checkpointUpdatedAt: null }];
    },
    async getCheckpoint(scope) {
      return checkpoints.get(scope) ?? null;
    },
    async setCheckpoint(scope, cp) {
      checkpoints.set(scope, cp);
    },
    async persist(input) {
      persisted.push(input);
      return "inserted";
    },
  };
  return { deps, checkpoints, persisted };
}

test("web3.js v3 の bigint の blockTime でも受取を記帳し、チェックポイントを進める", async () => {
  const rpc = solanaIndexRpcFrom(v3LikeConnection() as never);
  const { deps, checkpoints, persisted } = memoryDeps(rpc);

  const s = await runSolanaIndex(deps);

  assert.equal(s.errors, 0, "Cannot mix BigInt で落ちない");
  assert.equal(s.inserted, 1);
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].amount, "10");
  assert.equal(persisted[0].payer, PAYER);
  assert.equal(typeof persisted[0].slot, "number");
  assert.equal(persisted[0].blockTime?.toISOString(), new Date(BLOCK_TIME * 1000).toISOString());
  const cp = checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}${PAYEE}`);
  assert.deepEqual(cp, { lastSlot: 390_000_123n, lastSignature: "sigA" });
});

test("配線は slot と blockTime を number に揃える（null はそのまま）", async () => {
  const rpc = solanaIndexRpcFrom(v3LikeConnection() as never);
  const [s] = await rpc.getSignaturesForAddress(PAYEE, { limit: 25 });
  assert.equal(typeof s.slot, "number");
  const tx = await rpc.getParsedTransaction("sigA");
  assert.equal(typeof tx?.blockTime, "number");

  const nullConn = { ...v3LikeConnection(), async getParsedTransaction() { return { blockTime: null, meta: null }; } };
  const tx2 = await solanaIndexRpcFrom(nullConn as never).getParsedTransaction("sigB");
  assert.equal(tx2?.blockTime, null);
});

test("偽 RPC が bigint の blockTime を直接渡しても本体が落ちない（二重の守り）", async () => {
  const conn = v3LikeConnection();
  const rpc = {
    getSignaturesForAddress: async () => [{ signature: "sigA", slot: 390_000_123, err: null }],
    getParsedTransaction: (async () => conn.getParsedTransaction()) as unknown as SolanaIndexDeps["rpc"]["getParsedTransaction"],
  };
  const { deps, persisted } = memoryDeps(rpc);
  const s = await runSolanaIndex(deps);
  assert.equal(s.errors, 0);
  assert.equal(persisted[0].blockTime?.getTime(), BLOCK_TIME * 1000);
});

// 2026-12-22 実測: 公開 RPC で先頭 40 受取先を通すと、7 受取先が
// `Transaction version (1) is not supported … "maxSupportedTransactionVersion": 1` で落ちた（SIMD-0385 の v1 取引）。
// 索引は meta のトークン残高しか読まないので、v1 まで受け取る。
test("配線は v1 取引（SIMD-0385）も受け取るよう maxSupportedTransactionVersion: 1 で読む", async () => {
  const seen: unknown[] = [];
  const conn = {
    ...v3LikeConnection(),
    async getParsedTransaction(_sig: string, opts: unknown) {
      seen.push(opts);
      return v3LikeConnection().getParsedTransaction();
    },
  };
  await solanaIndexRpcFrom(conn as never).getParsedTransaction("sigA");
  assert.deepEqual(seen, [{ maxSupportedTransactionVersion: 1, commitment: "confirmed" }]);
});
