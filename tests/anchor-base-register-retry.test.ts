// 2026-12-09: 刻んだ tx の登録が一時的に失敗しても送り直す（敵対的確認 4周目 S7）。
import { test } from "node:test";
import assert from "node:assert/strict";

type Res = { status: number; body?: unknown } | "throw";
function fakeFetch(seq: Res[]) {
  const calls: unknown[] = [];
  const impl = async (_url: string, init: { body: string }) => {
    calls.push(JSON.parse(init.body));
    const r = seq.shift() ?? { status: 500 };
    if (r === "throw") throw new Error("ECONNRESET");
    return { ok: r.status >= 200 && r.status < 300, status: r.status, statusText: "", json: async () => r.body ?? {} };
  };
  return { impl, calls };
}
const opts = (impl: unknown) => ({ fetchImpl: impl, sleep: async () => {}, apiBase: "http://x", postSecret: "s" });
const TX = "0x" + "a".repeat(64);

test("通信の失敗・503・429 の後に 200 なら登録済み", async () => {
  const { registerTxWithRetry } = await import("../scripts/anchor-base.mjs");
  const f = fakeFetch(["throw", { status: 503 }, { status: 429 }, { status: 200 }]);
  assert.equal(await registerTxWithRetry("2026-12-10", TX, opts(f.impl)), true);
  assert.equal(f.calls.length, 4);
  assert.deepEqual(f.calls[0], { day: "2026-12-10", txHash: TX, chainId: 8453 });
});

test("409 は登録済みとして扱う（同じ tx か同じ root の別 tx）", async () => {
  const { registerTxWithRetry } = await import("../scripts/anchor-base.mjs");
  const f = fakeFetch([{ status: 503 }, { status: 409, body: { error: "anchor_tx_already_set" } }]);
  assert.equal(await registerTxWithRetry("2026-12-10", TX, opts(f.impl)), true);
  assert.equal(f.calls.length, 2);
});

test("422・403 は送り直さずに諦める", async () => {
  const { registerTxWithRetry } = await import("../scripts/anchor-base.mjs");
  for (const status of [422, 403, 400]) {
    const f = fakeFetch([{ status }, { status: 200 }]);
    assert.equal(await registerTxWithRetry("2026-12-10", TX, opts(f.impl)), false);
    assert.equal(f.calls.length, 1);
  }
});

test("一時的な失敗が続けば上限（1+6回）で諦める", async () => {
  const { registerTxWithRetry } = await import("../scripts/anchor-base.mjs");
  const f = fakeFetch(Array.from({ length: 20 }, () => ({ status: 502 })));
  assert.equal(await registerTxWithRetry("2026-12-10", TX, opts(f.impl)), false);
  assert.equal(f.calls.length, 7);
});
