// Kaia のチェーン登録: KAIA_RPC_URL 未設定でも import や判定が壊れない。
import assert from "node:assert/strict";
import test from "node:test";
import type { Address } from "viem";
import { chainById, isChainEnabled, rpcUrlFor } from "@/lib/chain/chains";
import { fetchWalletMetrics, invalidateWalletMetricsCache } from "@/lib/chain/wallet-metrics";
import { guideChainBySlug } from "@/components/site/x402-guides";

const kaia = chainById(8217);

test("Kaia chain registry loads with empty defaultRpc", () => {
  assert.ok(kaia);
  assert.equal(kaia!.defaultRpc, "");
  assert.equal(kaia!.rpcEnv, "KAIA_RPC_URL");
  assert.equal(kaia!.slug, "kaia");
  assert.equal(kaia!.blockscoutApi, null);
});

test("Kaia and Polygon guides publish on 2026-12-18", () => {
  assert.equal(guideChainBySlug("kaia")?.guidePublished, "2026-12-18");
  assert.equal(guideChainBySlug("polygon")?.guidePublished, "2026-12-18");
});

test("fetchWalletMetrics on Kaia does not call external APIs", async () => {
  const wallet = "0x0000000000000000000000000000000000000001" as Address;
  invalidateWalletMetricsCache(wallet);
  const seen: string[] = [];
  const prior = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    seen.push(String(input));
    return Promise.reject(new Error("fetch_should_not_run"));
  }) as typeof fetch;
  try {
    await assert.rejects(() => fetchWalletMetrics(wallet, 8217), /wallet_metrics_unsupported_chain/);
    assert.deepEqual(seen, []);
  } finally {
    globalThis.fetch = prior;
  }
});

test("isChainEnabled is false when KAIA_RPC_URL is unset", () => {
  const saved = process.env.KAIA_RPC_URL;
  delete process.env.KAIA_RPC_URL;
  try {
    assert.equal(rpcUrlFor(kaia!), null);
    assert.equal(isChainEnabled(kaia!), false);
  } finally {
    if (saved === undefined) delete process.env.KAIA_RPC_URL;
    else process.env.KAIA_RPC_URL = saved;
  }
});

test("isChainEnabled is true when KAIA_RPC_URL is set", () => {
  const saved = process.env.KAIA_RPC_URL;
  process.env.KAIA_RPC_URL = "https://kaia.example.test";
  try {
    assert.equal(isChainEnabled(kaia!), true);
    assert.equal(rpcUrlFor(kaia!), "https://kaia.example.test");
  } finally {
    if (saved === undefined) delete process.env.KAIA_RPC_URL;
    else process.env.KAIA_RPC_URL = saved;
  }
});