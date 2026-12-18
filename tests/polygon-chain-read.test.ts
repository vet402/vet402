// Polygon のチェーン登録と EVM 索引: POLYGON_RPC_URL 未設定でも import や判定が壊れない。
import assert from "node:assert/strict";
import test from "node:test";
import { chainById, isChainEnabled, rpcUrlFor } from "@/lib/chain/chains";
import { EVM_INDEX_CHAINS, isEvmChainIndexable } from "@/lib/settlements/index-evm";

const polygon = chainById(137);
const evmPolygon = EVM_INDEX_CHAINS.find((c) => c.chainId === 137);

test("Polygon chain registry loads with empty defaultRpc", () => {
  assert.ok(polygon);
  assert.equal(polygon!.defaultRpc, "");
  assert.equal(polygon!.rpcEnv, "POLYGON_RPC_URL");
});

test("isChainEnabled and isEvmChainIndexable are false when POLYGON_RPC_URL is unset", () => {
  const saved = process.env.POLYGON_RPC_URL;
  delete process.env.POLYGON_RPC_URL;
  try {
    assert.equal(rpcUrlFor(polygon!), null);
    assert.equal(isChainEnabled(polygon!), false);
    assert.ok(evmPolygon);
    assert.equal(isEvmChainIndexable(evmPolygon!), false);
  } finally {
    if (saved === undefined) delete process.env.POLYGON_RPC_URL;
    else process.env.POLYGON_RPC_URL = saved;
  }
});

test("isEvmChainIndexable is true when POLYGON_RPC_URL is set", () => {
  const saved = process.env.POLYGON_RPC_URL;
  process.env.POLYGON_RPC_URL = "https://polygon.example.test";
  try {
    assert.equal(isEvmChainIndexable(evmPolygon!), true);
    assert.equal(rpcUrlFor(polygon!), "https://polygon.example.test");
  } finally {
    if (saved === undefined) delete process.env.POLYGON_RPC_URL;
    else process.env.POLYGON_RPC_URL = saved;
  }
});