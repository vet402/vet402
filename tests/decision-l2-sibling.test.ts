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

test("(e) exampleQuerySibling は 2027-01-05.1 より前は兄弟 L2 に使わない", () => {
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
