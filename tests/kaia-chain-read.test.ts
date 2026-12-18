// Kaia のチェーン登録: KAIA_RPC_URL 未設定でも import や判定が壊れない。
import assert from "node:assert/strict";
import test from "node:test";
import { chainById, isChainEnabled, rpcUrlFor } from "@/lib/chain/chains";

const kaia = chainById(8217);

test("Kaia chain registry loads with empty defaultRpc", () => {
  assert.ok(kaia);
  assert.equal(kaia!.defaultRpc, "");
  assert.equal(kaia!.rpcEnv, "KAIA_RPC_URL");
  assert.equal(kaia!.slug, "kaia");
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