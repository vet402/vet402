// ============================================================
// L2 兄弟フォールバック（2026-12-24）。判定だけ includeSiblingPurchases のとき。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  assembleSellerFacts,
  l1NotCountedOf,
  l1TimelineOf,
  l0UnverifiedCauseOf,
  pickL2Delivery,
  type ProbeInput,
  type PurchaseInput,
  type SellerFactsInput,
} from "@/lib/decision/seller-facts";
import { decidePayer } from "@/lib/decision/rules";
import { toIsoUtc } from "@/lib/util/iso-utc";

const NOW = new Date("2027-01-02T16:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const pass = (h: number): ProbeInput => ({
  probedAt: hoursAgo(h),
  verdict: "pass",
  dialect: "v2",
  failReason: null,
  priceAmount: "declared",
  priceAsset: null,
  payTo: "declared",
});
const PROBES = [pass(1), pass(3)];
const DECL = {
  properties: {
    output: {
      properties: {
        example: { type: "object", required: ["result"], properties: { result: { type: "string" } } },
      },
    },
  },
};
const DECL_WEAK = {
  properties: {
    output: {
      properties: {
        example: { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } },
      },
    },
  },
};
const SIB = "ffffffff-ffff-4fff-bfff-ffffffffffff";
const EXAMPLE_EP = "22222222-2222-4222-8222-222222222222";
const REGULAR_EP = "aaaaaaaa-aaaa-4aaa-baaa-aaaaaaaaaaaa";
let seq = 0;
const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v), "utf8").digest("hex");

const l2Row = (
  h: number,
  l2Schema: string,
  over: Partial<PurchaseInput> & { declHash?: string | null; missing?: string[] } = {},
): PurchaseInput => {
  const declHash = over.declHash === undefined ? sha(DECL) : over.declHash;
  const missing = over.missing ?? (l2Schema === "mismatch" ? ["result"] : []);
  return {
    attemptedAt: hoursAgo(h),
    status: "settled",
    latencyMs: 100,
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    l2Schema,
    txHash: `0x${(++seq).toString(16).padStart(64, "0")}`,
    network: "eip155:8453",
    payTo: "0xabc",
    l2Detail: { missing, declarationHash: declHash, responseHash: `r${seq}`, reason: l2Schema === "mismatch" ? "missing_keys" : null },
    requestMeta: {},
    contentType: "application/json",
    ...over,
  };
};

function decideInput(purchases: PurchaseInput[], over: Partial<SellerFactsInput> = {}) {
  const sorted = [...purchases].sort((a, b) => (a.attemptedAt < b.attemptedAt ? 1 : -1));
  const input: SellerFactsInput = {
    probes: PROBES,
    purchases: sorted,
    settlements30d: { raw: 1, real: 1, test: 0, uniquePayersReal: 1 },
    payees: [],
    declaredSchema: DECL,
    method: "GET",
    declaredInput: null,
    lastAttemptAt: sorted[0]?.attemptedAt ?? null,
    lastSignedAttemptAt: sorted[0]?.attemptedAt ?? null,
    lastDeliveredAt: sorted.find((p) => p.httpStatusPaid === 200)?.attemptedAt ?? null,
    catalogSiblingShadowEnabled: true,
    listingNetwork: "eip155:8453",
    listingPayTo: "0xabc",
    ...over,
  };
  const l1Timeline = l1TimelineOf(input, NOW.getTime());
  const out: { l2SourceDelivery?: PurchaseInput | null; l2FromSibling?: boolean; l2ConformNoRequiredKeys?: boolean } = {};
  const facts = assembleSellerFacts(input, { l1Timeline, out });
  const d = decidePayer(facts, {
    l1NotCounted: l1NotCountedOf(input, NOW.getTime()),
    l0UnverifiedCause: l0UnverifiedCauseOf(input.probes),
    l1Timeline,
    now: NOW,
    ...(out.l2ConformNoRequiredKeys ? { l2ConformNoRequiredKeys: true } : {}),
  });
  return { d, facts, out, input };
}

test("(a) 主行に L2 読める配達が無く兄弟が match → ALLOW・l2_conform", () => {
  const sib = { ...l2Row(2, "match"), siblingListing: true, endpointId: SIB };
  const { d, facts, out } = decideInput([sib], {
    siblingDeclaredSchemaByEndpointId: { [SIB]: DECL },
  });
  assert.equal(facts.l2.status, "conform");
  assert.equal(d.recommendation, "ALLOW");
  assert.ok(d.reason_codes.includes("l2_conform"));
  assert.equal(out.l2FromSibling, true);
});

test("(b) 兄弟が mismatch → l2_not_checked（WARN）", () => {
  const sib = { ...l2Row(2, "mismatch"), siblingListing: true, endpointId: SIB };
  const { d, facts } = decideInput([sib], { siblingDeclaredSchemaByEndpointId: { [SIB]: DECL } });
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("l2_not_checked"));
});

test("(c) 主行 mismatch と兄弟 match → BLOCK", () => {
  const own = l2Row(3, "mismatch");
  const sib = { ...l2Row(2, "match"), siblingListing: true, endpointId: SIB };
  const { d, facts, out } = decideInput([own, sib], { siblingDeclaredSchemaByEndpointId: { [SIB]: DECL } });
  assert.equal(facts.l2.status, "mismatch");
  assert.equal(d.recommendation, "BLOCK");
  assert.notEqual(out.l2FromSibling, true);
});

test("(d) 目録の必須キーが兄弟の宣言に足りない → WARN", () => {
  const sib = { ...l2Row(2, "match", { declHash: sha(DECL_WEAK) }), siblingListing: true, endpointId: SIB };
  const { d, facts } = decideInput([sib], { siblingDeclaredSchemaByEndpointId: { [SIB]: DECL_WEAK } });
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
});

test("(f) pickL2Delivery: 兄弟 conform のとき観測時刻は兄弟の attemptedAt", () => {
  const at = hoursAgo(5);
  const sib = { ...l2Row(5, "match"), attemptedAt: at, siblingListing: true, endpointId: SIB };
  const { facts } = decideInput([sib], { siblingDeclaredSchemaByEndpointId: { [SIB]: DECL } });
  assert.equal(facts.l2.observed_at, toIsoUtc(at));
});

test("(e) exampleQuerySibling は 2027-01-02.1 より前は兄弟 L2 に使わない", () => {
  const sib = { ...l2Row(2, "match"), siblingListing: true, exampleQuerySibling: true, endpointId: SIB };
  assert.equal(
    pickL2Delivery({ purchases: [sib], declaredSchema: DECL, exampleQuerySiblingL2Enabled: false }, null),
    null,
  );
});

test("(e2) exampleQuerySibling + catalogSibling match + 版有効 → ALLOW", () => {
  const example = { result: "ok" };
  const exHash = sha(example);
  const catHash = sha(DECL);
  const sib: PurchaseInput = {
    ...l2Row(2, "match", { declHash: exHash }),
    siblingListing: true,
    exampleQuerySibling: true,
    endpointId: SIB,
    l2Detail: {
      missing: [],
      declarationHash: exHash,
      responseHash: "r-ex",
      reason: null,
      liveOutputExample: { exampleHash: exHash },
      catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
    },
  };
  const { d, facts, out } = decideInput([sib], {
    siblingDeclaredSchemaByEndpointId: { [SIB]: null },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
  });
  assert.equal(facts.l2.status, "conform");
  assert.equal(d.recommendation, "ALLOW");
  assert.equal(out.l2FromSibling, true);
});

test("(e3) exampleQuerySibling は catalogRequiredKeysCovered だけでは ALLOW にしない", () => {
  const sib = siblingExampleMatch(2, { result: "ok" });
  const withFlag = { ...sib, exampleQuerySibling: true };
  const { d } = decideInput([withFlag], {
    siblingDeclaredSchemaByEndpointId: { [SIB]: DECL },
    catalogSiblingShadowEnabled: false,
    exampleQuerySiblingL2Enabled: true,
  });
  assert.equal(d.recommendation, "WARN");
});

test("(e4) 発効前の exampleQuerySibling + shadow match でも WARN", () => {
  const example = { result: "ok" };
  const catHash = sha(DECL);
  const sib: PurchaseInput = {
    ...siblingExampleMatch(2, example),
    exampleQuerySibling: true,
    l2Detail: {
      ...siblingExampleMatch(2, example).l2Detail!,
      catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
    },
  };
  const { d } = decideInput([sib], {
    siblingDeclaredSchemaByEndpointId: { [SIB]: null },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: false,
  });
  assert.equal(d.recommendation, "WARN");
});

test("(e5b) exampleQuerySibling は影の declarationHash が今の出品と違うと WARN", () => {
  const example = { result: "ok" };
  const exHash = sha(example);
  const sib: PurchaseInput = {
    ...l2Row(2, "match", { declHash: exHash }),
    siblingListing: true,
    exampleQuerySibling: true,
    endpointId: SIB,
    l2Detail: {
      missing: [],
      declarationHash: exHash,
      responseHash: "r-ex",
      reason: null,
      liveOutputExample: { exampleHash: exHash },
      catalogSibling: { declarationHash: "0".repeat(64), status: "match", reason: null, missing: [] },
    },
  };
  const { d } = decideInput([sib], {
    siblingDeclaredSchemaByEndpointId: { [SIB]: null },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
  });
  assert.equal(d.recommendation, "WARN");
});

test("(e5) 例クエリ兄弟の最新 mismatch は古い match へ降りない", () => {
  const catHash = sha(DECL);
  const mk = (h: number, l2Schema: string, status: string): PurchaseInput => ({
    ...l2Row(h, l2Schema),
    siblingListing: true,
    exampleQuerySibling: true,
    endpointId: SIB,
    l2Detail: {
      missing: l2Schema === "mismatch" ? ["result"] : [],
      declarationHash: sha(DECL),
      responseHash: `r${h}`,
      reason: l2Schema === "mismatch" ? "missing_keys" : null,
      liveOutputExample: { exampleHash: sha({ result: "ok" }) },
      catalogSibling: { declarationHash: catHash, status, reason: status === "mismatch" ? "missing_keys" : null, missing: status === "mismatch" ? ["result"] : [] },
    },
  });
  const { d, facts } = decideInput([mk(2, "mismatch", "mismatch"), mk(30, "match", "match")], {
    siblingDeclaredSchemaByEndpointId: { [SIB]: null },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
  });
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
});

const AGENTDATA_CATALOG = {
  properties: {
    output: {
      properties: {
        example: {
          type: "object",
          properties: {
            balances: { type: "array" },
            chain: { type: "string" },
          },
        },
      },
    },
  },
};
const MACRO_CATALOG = {
  properties: {
    output: {
      properties: {
        example: {
          type: "object",
          required: ["pack", "args", "steps", "summary"],
          properties: { pack: {}, args: {}, steps: {}, summary: {} },
        },
      },
    },
  },
};

function siblingExampleMatch(h: number, example: Record<string, unknown>): PurchaseInput {
  const exHash = sha(example);
  return {
    ...l2Row(h, "match", { declHash: exHash }),
    siblingListing: true,
    endpointId: SIB,
    l2Detail: {
      missing: [],
      declarationHash: exHash,
      responseHash: `r${seq}`,
      reason: null,
      liveOutputExample: { exampleHash: exHash },
    },
  };
}

test("(g) agentdata 型: 目録必須0・兄弟は見本 match → ALLOW・l2_conform_no_required_keys", () => {
  const example = { balances: [{ asset: "USDC", amount: "1" }], chain: "base" };
  const sib = siblingExampleMatch(2, example);
  const { d, facts, out } = decideInput([sib], {
    declaredSchema: AGENTDATA_CATALOG,
    siblingDeclaredSchemaByEndpointId: { [SIB]: null },
  });
  assert.equal(facts.l2.status, "conform");
  assert.equal(d.recommendation, "ALLOW");
  assert.ok(d.reason_codes.includes("l2_conform"));
  assert.ok(d.reason_codes.includes("l2_conform_no_required_keys"));
  assert.equal(out.l2FromSibling, true);
});

test("(h) macro-snapshot 型: 目録に必須4・兄弟は outputSchema match → ALLOW・no_required_keys なし", () => {
  const liveSchema = {
    type: "object",
    required: ["pack", "args", "steps", "summary"],
    properties: { pack: {}, args: {}, steps: {}, summary: {} },
  };
  const schemaHash = sha(liveSchema);
  const otherExample = { pack: "p", args: {}, steps: [], summary: "s" };
  const otherExHash = sha(otherExample);
  const sib: PurchaseInput = {
    ...l2Row(2, "match", { declHash: schemaHash }),
    siblingListing: true,
    endpointId: SIB,
    l2Detail: {
      missing: [],
      declarationHash: schemaHash,
      responseHash: `r${seq}`,
      reason: null,
      liveOutputExample: { exampleHash: otherExHash },
    },
  };
  const { d, facts } = decideInput([sib], {
    declaredSchema: MACRO_CATALOG,
    siblingDeclaredSchemaByEndpointId: { [SIB]: null },
  });
  assert.equal(facts.l2.status, "conform");
  assert.equal(d.recommendation, "ALLOW");
  assert.ok(d.reason_codes.includes("l2_conform"));
  assert.ok(!d.reason_codes.includes("l2_conform_no_required_keys"));
});

test("(i) 見本 match・目録に必須あり・catalogSibling も match → ALLOW", () => {
  const example = { result: "ok" };
  const catHash = sha(DECL);
  const base = siblingExampleMatch(2, example);
  const sib: PurchaseInput = {
    ...base,
    l2Detail: {
      ...base.l2Detail!,
      catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
    },
  };
  const { d, facts } = decideInput([sib], { siblingDeclaredSchemaByEndpointId: { [SIB]: null } });
  assert.equal(facts.l2.status, "conform");
  assert.equal(d.recommendation, "ALLOW");
  assert.ok(d.reason_codes.includes("l2_conform"));
});

test("(i2) 見本 match・目録に必須あり・shadow 記録なし → WARN", () => {
  const example = { result: "ok" };
  const sib = siblingExampleMatch(2, example);
  const { d, facts } = decideInput([sib], {
    siblingDeclaredSchemaByEndpointId: { [SIB]: null },
    catalogSiblingShadowEnabled: false,
  });
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("l2_not_checked"));
});

test("(j) exampleHash null → WARN", () => {
  const sib: PurchaseInput = {
    ...l2Row(2, "match", { declHash: sha(DECL) }),
    siblingListing: true,
    endpointId: SIB,
    l2Detail: {
      missing: [],
      declarationHash: sha(DECL),
      responseHash: `r${seq}`,
      reason: null,
      liveOutputExample: null,
    },
  };
  const { d, facts } = decideInput([sib], {
    declaredSchema: MACRO_CATALOG,
    siblingDeclaredSchemaByEndpointId: { [SIB]: null },
  });
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
});

test("(k) 窓外の自身 mismatch のみ・兄弟 match → BLOCK", () => {
  const sib = { ...l2Row(2, "match"), siblingListing: true, endpointId: SIB };
  const ownOutside = l2Row(50, "mismatch");
  const { d, facts, out } = decideInput([], {
    lastDeliveryOutsideWindow: ownOutside,
    siblingDeclaredSchemaByEndpointId: { [SIB]: DECL },
    purchases: [sib],
  });
  assert.equal(facts.l2.status, "mismatch");
  assert.equal(d.recommendation, "BLOCK");
  assert.notEqual(out.l2FromSibling, true);
});

test("(l) 自身に届いた行があるが L2 非読取のとき兄弟に落とさない", () => {
  const sib = { ...l2Row(2, "match"), siblingListing: true, endpointId: SIB };
  const ownAsyncBadShape: PurchaseInput = {
    ...l2Row(4, "not_checked"),
    httpStatusPaid: 202,
    asyncResultDelivered: true,
    l2Detail: {
      missing: [],
      declarationHash: sha(DECL),
      responseHash: `r${seq}`,
      reason: "async_result_shape_unverified",
      liveOutputExample: null,
    },
  };
  const { facts, out } = decideInput([ownAsyncBadShape, sib], {
    siblingDeclaredSchemaByEndpointId: { [SIB]: DECL },
  });
  assert.equal(facts.l2.status, "not_checked");
  assert.notEqual(out.l2FromSibling, true);
});
test("(m) 兄弟の目録が出力を宣言していない見本 match → no_required_keys が付く・宣言していれば付かない", () => {
  const cases: [unknown, boolean][] = [
    [{ properties: { input: {} } }, true],
    [AGENTDATA_CATALOG, false],
  ];
  for (const [sibSchema, marked] of cases) {
    const sib = siblingExampleMatch(2, { balances: [], chain: "base" });
    const { d } = decideInput([sib], {
      declaredSchema: AGENTDATA_CATALOG,
      siblingDeclaredSchemaByEndpointId: { [SIB]: sibSchema },
    });
    assert.equal(d.recommendation, "ALLOW");
    assert.equal(d.reason_codes.includes("l2_conform_no_required_keys"), marked);
  }
});

test("(n) 窓外の自身の配達は、保留の形でも今までどおり読む（兄弟へ移らない）", () => {
  const sib = { ...l2Row(2, "match"), siblingListing: true, endpointId: SIB };
  const ownHeld: PurchaseInput = { ...l2Row(50, "mismatch"), httpStatusPaid: 422 };
  const { facts, out } = decideInput([], {
    lastDeliveryOutsideWindow: ownHeld,
    siblingDeclaredSchemaByEndpointId: { [SIB]: DECL },
    purchases: [sib],
  });
  assert.equal(facts.l2.status, "mismatch");
  assert.notEqual(out.l2FromSibling, true);
});

test("(o) 兄弟の最新が mismatch なら、古い match へ降りない", () => {
  const newer = { ...l2Row(2, "mismatch"), siblingListing: true, endpointId: SIB };
  const older = { ...l2Row(30, "match"), siblingListing: true, endpointId: SIB };
  const { d, facts } = decideInput([newer, older], { siblingDeclaredSchemaByEndpointId: { [SIB]: DECL } });
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
});

test("(p) 30 日より古い兄弟の match だけでは ALLOW にならない", () => {
  const old = { ...l2Row(24 * 40, "match"), siblingListing: true, endpointId: SIB };
  const { d } = decideInput([], {
    lastSiblingL2DeliveryOutsideWindow: old,
    siblingDeclaredSchemaByEndpointId: { [SIB]: DECL },
  });
  assert.notEqual(d.recommendation, "ALLOW");
});

test("(q) 根拠のハッシュは、読んだ兄弟の購入 1 行のもの", () => {
  const sib = { ...l2Row(2, "match"), siblingListing: true, endpointId: SIB };
  const { facts } = decideInput([sib], { siblingDeclaredSchemaByEndpointId: { [SIB]: DECL } });
  assert.equal(facts.l2.declaration_hash, sib.l2Detail?.declarationHash);
  assert.equal(facts.l2.response_hash, sib.l2Detail?.responseHash);
});

test("(r) 兄弟に目録があり、照合の宣言がどの目録とも違うなら、402 で照合したとは読まない（WARN のまま）", () => {
  const live = { type: "object", required: ["result"], properties: { result: {} } };
  const sib: PurchaseInput = {
    ...l2Row(2, "match", { declHash: sha(live) }),
    siblingListing: true,
    endpointId: SIB,
    l2Detail: {
      missing: [],
      declarationHash: sha(live),
      responseHash: "r-live",
      reason: null,
      liveOutputExample: { exampleHash: sha({ result: "ok" }) },
    },
  };
  const { d } = decideInput([sib], { siblingDeclaredSchemaByEndpointId: { [SIB]: AGENTDATA_CATALOG } });
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("l2_not_checked"));
});

test("(e6) 照合できない見本の最新行は通常兄弟へ戻す（影なし match + 古い通常兄弟）", () => {
  const catHash = sha(DECL);
  const exampleOnly = { result: "ok" };
  const exHash = sha(exampleOnly);
  const newestExample: PurchaseInput = {
    ...l2Row(2, "match", { declHash: exHash }),
    siblingListing: true,
    exampleQuerySibling: true,
    endpointId: EXAMPLE_EP,
    payTo: "0xabc",
    bodyHead: "x".repeat(400),
    l2Detail: {
      missing: [],
      declarationHash: exHash,
      responseHash: "r-new",
      reason: null,
      liveOutputExample: { exampleHash: exHash },
    },
  };
  const olderRegular: PurchaseInput = {
    ...l2Row(8, "match"),
    siblingListing: true,
    endpointId: REGULAR_EP,
    payTo: "0xabc",
    l2Detail: {
      missing: [],
      declarationHash: sha(DECL),
      responseHash: "r-old",
      reason: null,
      liveOutputExample: { exampleHash: sha({ result: "ok" }) },
      catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
    },
  };
  const { d, facts, out } = decideInput([newestExample, olderRegular], {
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL, [EXAMPLE_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
    listingNetwork: "eip155:8453",
    listingPayTo: "0xabc",
  });
  assert.equal(d.recommendation, "ALLOW");
  assert.equal(facts.l2.status, "conform");
  assert.equal(out.l2FromSibling, true);
  assert.equal(out.l2SourceDelivery?.endpointId, REGULAR_EP);
});

test("(e6i) 比べた記録の無い mismatch の見本は、見本が無いのと同じ（通常兄弟へ戻す）", () => {
  const catHash = sha(DECL);
  const exampleOnly = { result: "ok" };
  const exHash = sha(exampleOnly);
  const newestExample: PurchaseInput = {
    ...l2Row(2, "mismatch", { declHash: exHash }),
    siblingListing: true,
    exampleQuerySibling: true,
    endpointId: EXAMPLE_EP,
    payTo: "0xabc",
    bodyHead: "x".repeat(400),
    l2Detail: {
      missing: [],
      declarationHash: exHash,
      responseHash: "r-new",
      reason: null,
      liveOutputExample: { exampleHash: exHash },
    },
  };
  const olderRegular: PurchaseInput = {
    ...l2Row(8, "match"),
    siblingListing: true,
    endpointId: REGULAR_EP,
    payTo: "0xabc",
    l2Detail: {
      missing: [],
      declarationHash: sha(DECL),
      responseHash: "r-old",
      reason: null,
      liveOutputExample: { exampleHash: sha({ result: "ok" }) },
      catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
    },
  };
  const { d, facts, out } = decideInput([newestExample, olderRegular], {
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL, [EXAMPLE_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
    listingNetwork: "eip155:8453",
    listingPayTo: "0xabc",
  });
  assert.equal(d.recommendation, "ALLOW");
  assert.equal(facts.l2.status, "conform");
  assert.equal(out.l2FromSibling, true);
  assert.equal(out.l2SourceDelivery?.endpointId, REGULAR_EP);
});

test("(e6b) 見本の declarationHash 違いの影 match も通常兄弟へ戻す", () => {
  const catHash = sha(DECL);
  const exampleOnly = { result: "ok" };
  const exHash = sha(exampleOnly);
  const newestExample: PurchaseInput = {
    ...l2Row(2, "match", { declHash: exHash }),
    siblingListing: true,
    exampleQuerySibling: true,
    endpointId: EXAMPLE_EP,
    l2Detail: {
      missing: [],
      declarationHash: exHash,
      responseHash: "r-new",
      reason: null,
      liveOutputExample: { exampleHash: exHash },
      catalogSibling: { declarationHash: "0".repeat(64), status: "match", reason: null, missing: [] },
    },
  };
  const olderRegular: PurchaseInput = {
    ...l2Row(8, "match"),
    siblingListing: true,
    endpointId: REGULAR_EP,
    l2Detail: {
      missing: [],
      declarationHash: sha(DECL),
      responseHash: "r-old",
      reason: null,
      liveOutputExample: { exampleHash: sha({ result: "ok" }) },
      catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
    },
  };
  const { d, out } = decideInput([newestExample, olderRegular], {
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
    listingNetwork: "eip155:8453",
    listingPayTo: "0xabc",
  });
  assert.equal(d.recommendation, "ALLOW");
  assert.equal(out.l2SourceDelivery?.endpointId, REGULAR_EP);
});

test("(e6c) 見本の hash 一致 mismatch は WARN のまま", () => {
  const catHash = sha(DECL);
  const newestExample: PurchaseInput = {
    ...l2Row(2, "mismatch"),
    siblingListing: true,
    exampleQuerySibling: true,
    endpointId: EXAMPLE_EP,
    l2Detail: {
      missing: ["result"],
      declarationHash: sha(DECL),
      responseHash: "r-m",
      reason: "missing_keys",
      liveOutputExample: { exampleHash: sha({ result: "ok" }) },
      catalogSibling: { declarationHash: catHash, status: "mismatch", reason: "missing_keys", missing: ["result"] },
    },
  };
  const olderRegular: PurchaseInput = {
    ...l2Row(8, "match"),
    siblingListing: true,
    endpointId: REGULAR_EP,
    l2Detail: {
      missing: [],
      declarationHash: sha(DECL),
      responseHash: "r-old",
      reason: null,
      liveOutputExample: { exampleHash: sha({ result: "ok" }) },
      catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
    },
  };
  const { d, facts } = decideInput([newestExample, olderRegular], {
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
    listingNetwork: "eip155:8453",
    listingPayTo: "0xabc",
  });
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
});

test("(e6d) 別 network の見本は使わない", () => {
  const catHash = sha(DECL);
  const exOnly = { result: "ok" };
  const example: PurchaseInput = {
    ...l2Row(2, "match", { declHash: sha(exOnly) }),
    siblingListing: true,
    exampleQuerySibling: true,
    endpointId: EXAMPLE_EP,
    network: "eip155:1",
    payTo: "0xabc",
    l2Detail: {
      missing: [],
      declarationHash: sha(exOnly),
      responseHash: "r-ex",
      reason: null,
      liveOutputExample: { exampleHash: sha(exOnly) },
      catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
    },
  };
  const { d } = decideInput([example], {
    siblingDeclaredSchemaByEndpointId: { [EXAMPLE_EP]: null },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
    listingNetwork: "eip155:8453",
    listingPayTo: "0xabc",
  });
  assert.equal(d.recommendation, "WARN");
});

test("(e6e) 窓外の見本（印付き・影なし）は catalogRequired 道に入らず WARN", () => {
  const catHash = sha(DECL);
  const exOnly = { result: "ok" };
  const outside: PurchaseInput = {
    ...l2Row(40, "match", { declHash: sha(exOnly) }),
    siblingListing: true,
    exampleQuerySibling: true,
    endpointId: EXAMPLE_EP,
    l2Detail: {
      missing: [],
      declarationHash: sha(exOnly),
      responseHash: "r-out",
      reason: null,
      liveOutputExample: { exampleHash: sha(exOnly) },
    },
  };
  const { d } = decideInput([], {
    lastExampleQueryL2Outside: outside,
    siblingDeclaredSchemaByEndpointId: { [EXAMPLE_EP]: DECL },
    catalogSiblingShadowEnabled: false,
    exampleQuerySiblingL2Enabled: true,
    listingNetwork: "eip155:8453",
    listingPayTo: "0xabc",
  });
  assert.equal(d.recommendation, "WARN");
});

test("(e6f) 窓外の見本・影 match は ALLOW", () => {
  const catHash = sha(DECL);
  const exOnly = { result: "ok" };
  const inWindowL1: PurchaseInput = {
    ...l2Row(5, "match"),
    siblingListing: true,
    endpointId: REGULAR_EP,
    l2Detail: {
      missing: [],
      declarationHash: sha(DECL),
      responseHash: "r-in",
      reason: null,
      liveOutputExample: { exampleHash: sha({ result: "ok" }) },
      catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
    },
  };
  const outside: PurchaseInput = {
    ...l2Row(1, "match", { declHash: sha(exOnly) }),
    siblingListing: true,
    exampleQuerySibling: true,
    endpointId: EXAMPLE_EP,
    payTo: "0xabc",
    l2Detail: {
      missing: [],
      declarationHash: sha(exOnly),
      responseHash: "r-out",
      reason: null,
      liveOutputExample: { exampleHash: sha(exOnly) },
      catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
    },
  };
  const { d, facts, out } = decideInput([inWindowL1], {
    lastExampleQueryL2Outside: outside,
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL, [EXAMPLE_EP]: null },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
    listingNetwork: "eip155:8453",
    listingPayTo: "0xabc",
  });
  assert.equal(facts.l2.status, "conform");
  assert.equal(d.recommendation, "ALLOW");
  assert.equal(out.l2SourceDelivery?.endpointId, EXAMPLE_EP);
});

test("(e6g) Solana payTo は大小文字を区別する", () => {
  const catHash = sha(DECL);
  const exOnly = { result: "ok" };
  const listingPay = "AbCdEfGh";
  const purchasePay = "abcdefgh";
  const example: PurchaseInput = {
    ...l2Row(2, "match", { declHash: sha(exOnly) }),
    siblingListing: true,
    exampleQuerySibling: true,
    endpointId: EXAMPLE_EP,
    network: "solana:mainnet",
    payTo: purchasePay,
    l2Detail: {
      missing: [],
      declarationHash: sha(exOnly),
      responseHash: "r-sol",
      reason: null,
      liveOutputExample: { exampleHash: sha(exOnly) },
      catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
    },
  };
  const { d } = decideInput([example], {
    siblingDeclaredSchemaByEndpointId: { [EXAMPLE_EP]: null },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
    listingNetwork: "solana:mainnet",
    listingPayTo: listingPay,
  });
  assert.equal(d.recommendation, "WARN");
});

test("(e6h) 見本追加で ALLOW→WARN になるのは hash 一致 mismatch が最新のときだけ（500+）", () => {
  let seed = 0x12345678;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x1_0000_0000;
  };
  const catHash = sha(DECL);
  const enabled = true;
  for (let i = 0; i < 520; i++) {
    const regulars: PurchaseInput[] = [];
    const nReg = Math.floor(rnd() * 3);
    for (let j = 0; j < nReg; j++) {
      const h = 5 + Math.floor(rnd() * 20);
      regulars.push({
        ...l2Row(h, rnd() < 0.8 ? "match" : "mismatch"),
        siblingListing: true,
        endpointId: REGULAR_EP,
        payTo: "0xabc",
        l2Detail: {
          missing: [],
          declarationHash: sha(DECL),
          responseHash: `r${j}`,
          reason: null,
          liveOutputExample: { exampleHash: sha({ result: "ok" }) },
          catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
        },
      });
    }
    const base = decideInput(regulars, {
      siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
      catalogSiblingShadowEnabled: true,
      exampleQuerySiblingL2Enabled: enabled,
      listingNetwork: "eip155:8453",
      listingPayTo: "0xabc",
    });
    const kind = Math.floor(rnd() * 5);
    const exOnly = { result: "ok" };
    const exHash = sha(exOnly);
    let example: PurchaseInput = {
      ...l2Row(1, "match", { declHash: exHash }),
      siblingListing: true,
      exampleQuerySibling: true,
      endpointId: EXAMPLE_EP,
      payTo: "0xabc",
      l2Detail: {
        missing: [],
        declarationHash: exHash,
        responseHash: "r-ex",
        reason: null,
        liveOutputExample: { exampleHash: exHash },
      },
    };
    let expectBlock = false;
    if (kind === 0) {
      example = {
        ...example,
        l2Schema: "mismatch",
        l2Detail: {
          ...example.l2Detail!,
          missing: ["result"],
          reason: "missing_keys",
          catalogSibling: { declarationHash: catHash, status: "mismatch", reason: "missing_keys", missing: ["result"] },
        },
      };
      expectBlock = true;
    } else if (kind === 1) {
      example = {
        ...example,
        l2Detail: {
          ...example.l2Detail!,
          catalogSibling: { declarationHash: "0".repeat(64), status: "match", reason: null, missing: [] },
        },
      };
    } else if (kind === 2) {
      const { catalogSibling: _c, ...rest } = example.l2Detail!;
      example = { ...example, bodyHead: "trunc".repeat(80), l2Detail: rest };
    } else if (kind === 3) {
      example = { ...example, network: "eip155:1" };
    } else {
      example = {
        ...example,
        l2Detail: {
          ...example.l2Detail!,
          catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
        },
      };
    }
    const withEx = decideInput([example, ...regulars], {
      siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL, [EXAMPLE_EP]: DECL },
      catalogSiblingShadowEnabled: true,
      exampleQuerySiblingL2Enabled: enabled,
      listingNetwork: "eip155:8453",
      listingPayTo: "0xabc",
    });
    if (base.d.recommendation === "ALLOW" && withEx.d.recommendation === "WARN") {
      assert.equal(expectBlock, true, `case ${i} kind=${kind} should only WARN-from-ALLOW on hash-mismatch block`);
    }
    if (!expectBlock && base.d.recommendation === "ALLOW") {
      assert.equal(withEx.d.recommendation, "ALLOW", `case ${i} kind=${kind} should stay ALLOW`);
    }
  }
});

// --- own が未確認／宣言なしのとき、新しい買い直し兄弟（影 match）を読む（2027-01-02.1）---

const OWN_OUTSIDE_H = 24 * 31;

function ownNoDeclaration(h: number): PurchaseInput {
  return {
    ...l2Row(h, "no_declaration", { declHash: null }),
    l2Schema: "no_declaration",
    l2Detail: { missing: [], declarationHash: null, responseHash: "r-own", reason: null },
  };
}

function repurchaseShadowMatch(h: number, over: Partial<PurchaseInput> & { catalogStatus?: string; catHash?: string } = {}): PurchaseInput {
  const catHash = over.catHash ?? sha(DECL);
  const body = { result: "ok" };
  const { catalogStatus, catHash: _c, ...rest } = over;
  return {
    ...l2Row(h, "match", { declHash: sha(body) }),
    siblingListing: true,
    endpointId: REGULAR_EP,
    payTo: "0xabc",
    network: "eip155:8453",
    l2Detail: {
      missing: [],
      declarationHash: sha(body),
      responseHash: `r-sib-${h}`,
      reason: null,
      liveOutputExample: { exampleHash: sha(body) },
      catalogSibling: {
        declarationHash: catHash,
        status: catalogStatus ?? "match",
        reason: catalogStatus === "mismatch" ? "missing_keys" : null,
        missing: catalogStatus === "mismatch" ? ["result"] : [],
      },
    },
    ...rest,
  };
}

function ownStaleBase(over: Partial<SellerFactsInput> = {}) {
  const own = ownNoDeclaration(OWN_OUTSIDE_H);
  const sib = repurchaseShadowMatch(2);
  return decideInput([sib], {
    lastDeliveryOutsideWindow: own,
    lastDeliveredAt: own.attemptedAt,
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
    ...over,
  });
}

test("(own-stale a) own=no_declaration（窓外）＋買い直し shadow match → conform・根拠は買い直し", () => {
  const { d, facts, out } = ownStaleBase();
  assert.equal(facts.l2.status, "conform");
  assert.equal(d.recommendation, "ALLOW");
  assert.ok(d.reason_codes.includes("l2_conform"));
  assert.equal(out.l2FromSibling, true);
  assert.equal(out.l2SourceDelivery?.endpointId, REGULAR_EP);
  assert.equal(facts.l2.observed_at, toIsoUtc(hoursAgo(2)));
});

test("(own-stale b) 門の前の時刻 → not_checked のまま", () => {
  const { d, facts } = ownStaleBase({ exampleQuerySiblingL2Enabled: false });
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("l2_not_checked"));
});

test("(own-stale c) 買い直し catalogSibling mismatch → own のまま not_checked", () => {
  const own = ownNoDeclaration(OWN_OUTSIDE_H);
  const { d, facts } = decideInput([repurchaseShadowMatch(2, { catalogStatus: "mismatch" })], {
    lastDeliveryOutsideWindow: own,
    lastDeliveredAt: own.attemptedAt,
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
  });
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
  assert.notEqual(d.recommendation, "BLOCK");
});

test("(own-stale d) 影の declarationHash が今の目録と違う → own のまま", () => {
  const own = ownNoDeclaration(OWN_OUTSIDE_H);
  const { d, facts } = decideInput([repurchaseShadowMatch(2, { catHash: "0".repeat(64) })], {
    lastDeliveryOutsideWindow: own,
    lastDeliveredAt: own.attemptedAt,
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
  });
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
});

test("(own-stale e) 買い直しの payTo／network が掲載と違う → own のまま", () => {
  const own = ownNoDeclaration(OWN_OUTSIDE_H);
  const badNet = decideInput([repurchaseShadowMatch(2, { network: "eip155:1" })], {
    lastDeliveryOutsideWindow: own,
    lastDeliveredAt: own.attemptedAt,
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
  });
  assert.equal(badNet.facts.l2.status, "not_checked");
  const badPay = decideInput([repurchaseShadowMatch(2, { payTo: "0xdef" })], {
    lastDeliveryOutsideWindow: own,
    lastDeliveredAt: own.attemptedAt,
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
  });
  assert.equal(badPay.facts.l2.status, "not_checked");
});

test("(own-stale f) own mismatch ＋新しい買い直し match → BLOCK のまま", () => {
  const own = l2Row(4, "mismatch");
  const sib = repurchaseShadowMatch(2);
  const { d, facts } = decideInput([own, sib], {
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
  });
  assert.equal(facts.l2.status, "mismatch");
  assert.equal(d.recommendation, "BLOCK");
});

test("(own-stale g) own の方が買い直しより新しい → own のまま", () => {
  const own = ownNoDeclaration(3);
  const sib = repurchaseShadowMatch(10);
  const { d, facts } = decideInput([own, sib], {
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
  });
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
});

test("(own-stale h) own=match → 今までどおり", () => {
  const own = l2Row(3, "match");
  const sib = repurchaseShadowMatch(2);
  const { d, facts, out } = decideInput([own, sib], {
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
  });
  assert.equal(facts.l2.status, "conform");
  assert.equal(d.recommendation, "ALLOW");
  assert.notEqual(out.l2FromSibling, true);
});

test("(own-stale i) 最新の買い直しが不合格なら古い合格は見ない", () => {
  const own = ownNoDeclaration(OWN_OUTSIDE_H);
  const bad = repurchaseShadowMatch(2, { catHash: "0".repeat(64) });
  const good = repurchaseShadowMatch(20);
  const { d, facts } = decideInput([bad, good], {
    lastDeliveryOutsideWindow: own,
    lastDeliveredAt: own.attemptedAt,
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
  });
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
});

test("(own-stale j) 同じ時刻の買い直しが 2 件で片方が不合格 → 並び順に関わらず own のまま", () => {
  const own = ownNoDeclaration(OWN_OUTSIDE_H);
  const good = repurchaseShadowMatch(2);
  const bad = { ...repurchaseShadowMatch(2, { catHash: "0".repeat(64) }), attemptedAt: good.attemptedAt };
  for (const rows of [[good, bad], [bad, good]]) {
    const { facts } = decideInput(rows, {
      lastDeliveryOutsideWindow: own,
      lastDeliveredAt: own.attemptedAt,
      siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
      catalogSiblingShadowEnabled: true,
      exampleQuerySiblingL2Enabled: true,
    });
    assert.equal(facts.l2.status, "not_checked");
  }
});

test("(own-stale k) 一番新しい買い直しが読めない → それより古い合格へ降りず own のまま", () => {
  const own = ownNoDeclaration(OWN_OUTSIDE_H);
  const older = repurchaseShadowMatch(3);
  const unreadable = { ...repurchaseShadowMatch(2), httpStatusPaid: 500 };
  const at = (rows: PurchaseInput[]) => decideInput(rows, {
    lastDeliveryOutsideWindow: own,
    lastDeliveredAt: own.attemptedAt,
    siblingDeclaredSchemaByEndpointId: { [REGULAR_EP]: DECL },
    catalogSiblingShadowEnabled: true,
    exampleQuerySiblingL2Enabled: true,
  }).facts.l2.status;
  assert.equal(at([older]), "conform");
  assert.equal(at([older, unreadable]), "not_checked");
  assert.equal(at([older, { ...unreadable, attemptedAt: older.attemptedAt }]), "not_checked");
});
