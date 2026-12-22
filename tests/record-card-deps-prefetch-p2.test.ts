// ============================================================
// 2026-12-22 費用の第2段 P2 の点検の指摘への試験（DB なし）。
//
// recordCardDeps の endpointById は、本体で読んだ出品（prefetch.endpointId）と同じ id の時だけ読んだ行を返し、
// ほかの id は元の endpointById に読ませる（別の出品の判定に、この出品の行を返さない）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { recordCardDeps, type RecordPageCardPrefetch } from "@/lib/verdict/record-page-check";
import type { CheckSellerDeps } from "@/lib/mcp/tools";

const PREFETCHED_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

test("P2: recordCardDeps は prefetch と同じ id だけ読んだ行を返し、ほかの id は元の読みへ", async () => {
  const calls: string[] = [];
  const otherHit = { ref: { id: OTHER_ID }, network: "eip155:1" };
  const base = {
    endpointById: async (id: string) => {
      calls.push(id);
      return id === OTHER_ID ? otherHit : null;
    },
  } as unknown as CheckSellerDeps;
  const prefetchedHit = { ref: { id: PREFETCHED_ID }, network: "eip155:8453" };
  const prefetch = { endpointId: PREFETCHED_ID, endpointHit: prefetchedHit } as unknown as RecordPageCardPrefetch;

  const deps = recordCardDeps(base, prefetch);
  const endpointById = deps.endpointById as unknown as (id: string) => Promise<unknown>;

  assert.equal(await endpointById(PREFETCHED_ID), prefetchedHit);
  assert.deepEqual(calls, [], "prefetch と同じ id で元の読みを呼んだ");

  assert.equal(await endpointById(OTHER_ID), otherHit, "別の id に prefetch の行を返した");
  assert.equal(await endpointById("33333333-3333-4333-8333-333333333333"), null);
  assert.deepEqual(calls, [OTHER_ID, "33333333-3333-4333-8333-333333333333"]);

  // prefetch が無ければ元の読みのまま。
  assert.equal(recordCardDeps(base).endpointById, base.endpointById);
});
