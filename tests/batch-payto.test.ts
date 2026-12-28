// batch: 要素の支払い先を名簿に当てる（単体・DB なし）。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  batchDecisionUsageCounts,
  payToFromBatchAcceptRaw,
  type BatchItemManualListOverride,
  type ParsedBatchItem,
} from "@/lib/api/check-batch-handler";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";

test("payToFromBatchAcceptRaw reads payTo and pay_to", () => {
  assert.equal(payToFromBatchAcceptRaw({ payTo: "0xAb" }), "0xAb");
  assert.equal(payToFromBatchAcceptRaw({ pay_to: "0xCd" }), "0xCd");
  assert.equal(payToFromBatchAcceptRaw({ pay_to: "0xCd", payTo: "0xEf" }), "0xEf");
  assert.equal(payToFromBatchAcceptRaw(null), null);
  assert.equal(payToFromBatchAcceptRaw({ amount: "1" }), null);
});

test("batchDecisionUsageCounts: not_in_catalog BLOCK via item payTo counts once", () => {
  const url = "https://x.example/";
  const dedupe = `${url}\0`;
  const parsed: ParsedBatchItem[] = [
    {
      ok: true,
      index: 0,
      url,
      method: null,
      dedupeKey: dedupe,
      wantsTerms: true,
      acceptRaw: { pay_to: "0x0000000000000000000000000000000000000abc" },
    },
  ];
  const loaded = new Map([
    [
      dedupe,
      {
        kind: "ok" as const,
        fields: { recommendation: null, not_in_catalog: true },
        out: { recommendation: null, not_in_catalog: true } as CheckSellerOutput,
        usageNetwork: "eip155:8453",
        listWallets: [],
        cacheInput: { url, method: undefined },
        decision: null,
      },
    ],
  ]);
  assert.deepEqual(batchDecisionUsageCounts(parsed, loaded as never), new Map());
  const overrides = new Map<number, BatchItemManualListOverride>([
    [
      0,
      {
        fields: { recommendation: "BLOCK", not_in_catalog: true } as never,
        out: { recommendation: "BLOCK", not_in_catalog: true, reason_codes: ["operator_blacklist"] } as CheckSellerOutput,
      },
    ],
  ]);
  assert.deepEqual(batchDecisionUsageCounts(parsed, loaded as never, overrides), new Map([["eip155:8453", 1]]));
});

test("batchDecisionUsageCounts: same URL twice counts once when payTo override applies to one index", () => {
  const url = "https://dup.example/";
  const dedupe = `${url}\0`;
  const baseLoaded = {
    kind: "ok" as const,
    fields: { recommendation: "ALLOW", not_in_catalog: false },
    out: { recommendation: "ALLOW", not_in_catalog: false } as CheckSellerOutput,
    usageNetwork: "eip155:8453",
    listWallets: ["0x1111111111111111111111111111111111111111"],
    cacheInput: { url, method: undefined },
    decision: null,
  };
  const parsed: ParsedBatchItem[] = [
    {
      ok: true,
      index: 0,
      url,
      method: null,
      dedupeKey: dedupe,
      wantsTerms: true,
      acceptRaw: { pay_to: "0x0000000000000000000000000000000000000abc" },
    },
    {
      ok: true,
      index: 1,
      url,
      method: null,
      dedupeKey: dedupe,
      wantsTerms: true,
      acceptRaw: { pay_to: "0x2222222222222222222222222222222222222222" },
    },
  ];
  const loaded = new Map([[dedupe, baseLoaded]]);
  const overrides = new Map<number, BatchItemManualListOverride>([
    [
      0,
      {
        fields: { recommendation: "BLOCK", not_in_catalog: false } as never,
        out: { recommendation: "BLOCK", not_in_catalog: false, reason_codes: ["operator_blacklist"] } as unknown as CheckSellerOutput,
      },
    ],
  ]);
  assert.deepEqual(batchDecisionUsageCounts(parsed, loaded as never, overrides), new Map([["eip155:8453", 1]]));
});