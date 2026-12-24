// ============================================================
// L2 バイナリ宣言（2026-12-24.3）: 購入の読み直し・古い不一致の置き換え。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  assembleSellerFacts,
  l1NotCountedOf,
  l1TimelineOf,
  l0UnverifiedCauseOf,
  type ProbeInput,
  type PurchaseInput,
  type SellerFactsInput,
} from "@/lib/decision/seller-facts";
import { decidePayer } from "@/lib/decision/rules";
import { explainReasons } from "@/lib/decision/reason-explain";
import { L2_CONFORM_BINARY_READING_TEXT } from "@/lib/decision/reason-text";
import { l2ReadingOf, binaryKindExactPassOf, catalogDeclaresOutput } from "@/lib/observatory/l2-check";

const NOW = new Date("2026-12-24T18:00:00Z");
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

const CDP_BAZAAR_DECLARED_SCHEMA = {
  type: "object",
  required: ["input"],
  properties: {
    input: {
      type: "object",
      required: ["type", "method"],
      properties: {
        type: { type: "string", const: "http" },
        method: { enum: ["GET"], type: "string" },
        queryParams: {
          type: "object",
          required: ["text"],
          properties: { size: { type: "string" }, text: { type: "string", maxLength: 2048 } },
        },
      },
      additionalProperties: false,
    },
    output: {
      type: "object",
      required: ["type"],
      properties: {
        type: { type: "string" },
        example: { type: "string", contentMediaType: "image/png" },
      },
    },
  },
};

const PNG_HEAD = "\uFFFDPNG\r\n\u001a\nx";

function answerCheckBinaryPass(exact = true) {
  return {
    version: 2,
    checked: true,
    outcome: "match",
    verdicts: [{ check: "binary_kind", result: "pass", reason: "match", detail: { exact } }],
  };
}

let seq = 0;
const delivered = (
  h: number,
  over: Partial<PurchaseInput> & { l2Schema?: string } = {},
): PurchaseInput => ({
  attemptedAt: hoursAgo(h),
  status: "settled",
  latencyMs: 100,
  httpStatusPaid: 200,
  payloadNonEmpty: true,
  l2Schema: over.l2Schema ?? "no_declaration",
  txHash: `0x${(++seq).toString(16).padStart(64, "0")}`,
  network: "eip155:8453",
  l2Detail: {
    missing: [],
    declarationHash: null,
    responseHash: createHash("sha256").update("body", "utf8").digest("hex"),
    reason: null,
  },
  requestMeta: {},
  contentType: "image/png",
  ...over,
});

function decideInput(purchases: PurchaseInput[], over: Partial<SellerFactsInput> = {}) {
  const sorted = [...purchases].sort((a, b) => (a.attemptedAt < b.attemptedAt ? 1 : -1));
  const input: SellerFactsInput = {
    probes: PROBES,
    purchases: sorted,
    settlements30d: { raw: 1, real: 1, test: 0, uniquePayersReal: 1 },
    payees: [],
    declaredSchema: null,
    method: "GET",
    declaredInput: null,
    lastAttemptAt: sorted[0]?.attemptedAt ?? null,
    lastSignedAttemptAt: sorted[0]?.attemptedAt ?? null,
    lastDeliveredAt: sorted.find((p) => p.httpStatusPaid === 200)?.attemptedAt ?? null,
    listingNetwork: "eip155:8453",
    ...over,
  };
  const l1Timeline = l1TimelineOf(input, NOW.getTime());
  const out: { l2ConformBinaryMedia?: boolean; l2ConformNoRequiredKeys?: boolean } = {};
  const facts = assembleSellerFacts(input, { l1Timeline, out });
  const d = decidePayer(facts, {
    l1NotCounted: l1NotCountedOf(input, NOW.getTime()),
    l0UnverifiedCause: l0UnverifiedCauseOf(input.probes),
    l1Timeline,
    now: NOW,
    ...(out.l2ConformBinaryMedia ? { l2ConformBinaryMedia: true } : {}),
    ...(out.l2ConformNoRequiredKeys ? { l2ConformNoRequiredKeys: true } : {}),
  });
  return { d, facts, out, input };
}

test("catalog example contentMediaType only は JSON 出力を宣言していない", () => {
  assert.equal(catalogDeclaresOutput(CDP_BAZAAR_DECLARED_SCHEMA), false);
});

test("no_declaration + answerCheck binary_kind pass exact → ALLOW・l2_conform・l2_conform_binary_media", () => {
  const row = delivered(2, {
    answerCheck: answerCheckBinaryPass(),
    bodyHead: PNG_HEAD,
  });
  const { d, facts, out } = decideInput([row]);
  assert.equal(facts.l2.status, "conform");
  assert.equal(d.recommendation, "ALLOW");
  assert.ok(d.reason_codes.includes("l2_conform"));
  assert.ok(d.reason_codes.includes("l2_conform_binary_media"));
  assert.equal(out.l2ConformBinaryMedia, true);
  const l2Reason = explainReasons({
    codes: d.reason_codes,
    role: "payer",
    basis: null,
    observatoryId: "obs",
    verifiedTerms: null,
    l2: facts.l2,
    l2PurchaseId: facts.l1.last_purchase_id,
    l2ConformBinaryMedia: true,
  }).find((r) => r.code === "l2_conform");
  assert.equal(l2Reason?.text, L2_CONFORM_BINARY_READING_TEXT);
});

test("兄弟が保存 match だけ（バイナリ無し）→ 古い unexplained mismatch は置き換えない", () => {
  const old = delivered(48, {
    l2Schema: "mismatch",
    network: "eip155:8453",
    l2Detail: {
      missing: [],
      declarationHash: "h",
      responseHash: "r1",
      reason: "not_json_content_type",
    },
  });
  const newer = {
    ...delivered(2, {
      l2Schema: "match",
      l2Detail: {
        missing: [],
        declarationHash: "h2",
        responseHash: "r2",
        reason: null,
      },
    }),
    siblingListing: true,
    endpointId: "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
  };
  const { d, facts } = decideInput([old, newer], { listingNetwork: "eip155:8453" });
  assert.equal(facts.l2.status, "mismatch");
  assert.equal(d.recommendation, "WARN");
});

test("binary conform は l2ObservedAt に attemptedAt を載せる", () => {
  const row = delivered(2, {
    answerCheck: answerCheckBinaryPass(),
    bodyHead: PNG_HEAD,
  });
  const { facts } = decideInput([row]);
  assert.equal(facts.l2.observed_at, row.attemptedAt);
});

test("image/png 宣言だが本文が HTML → 合格にしない", () => {
  const row = delivered(2, {
    answerCheck: {
      verdicts: [{ check: "binary_kind", result: "not_checked", reason: "binary_text_body" }],
    },
    bodyHead: "<html></html>",
  });
  const reading = l2ReadingOf(
    { l2Schema: row.l2Schema, l2Detail: row.l2Detail, bodyHead: row.bodyHead, contentType: row.contentType },
    null,
    { answerCheck: row.answerCheck },
  );
  assert.notEqual(reading, "match");
  const { facts } = decideInput([row]);
  assert.notEqual(facts.l2.status, "conform");
});

test("answerCheck 無し → 読み直しで match にしない", () => {
  const row = delivered(2, { bodyHead: PNG_HEAD });
  const reading = l2ReadingOf(
    { l2Schema: row.l2Schema, l2Detail: row.l2Detail },
    null,
    {},
  );
  assert.equal(reading, "no_declaration");
});

test("binary_kind pass だが exact でない → match にしない", () => {
  assert.equal(binaryKindExactPassOf(answerCheckBinaryPass(false)), false);
  const row = delivered(2, {
    answerCheck: answerCheckBinaryPass(false),
  });
  const { facts } = decideInput([row]);
  assert.notEqual(facts.l2.status, "conform");
});

test("最新が unexplained mismatch のとき、それより古い conform は読み替えに使わない", () => {
  const older = delivered(48, {
    l2Schema: "match",
    l2Detail: {
      missing: [],
      declarationHash: createHash("sha256").update(JSON.stringify({ contentMediaType: "image/png" }), "utf8").digest("hex"),
      responseHash: "ro",
      reason: null,
    },
    answerCheck: answerCheckBinaryPass(),
  });
  const latest = delivered(2, {
    l2Schema: "mismatch",
    l2Detail: {
      missing: [],
      declarationHash: "h",
      responseHash: "r1",
      reason: "not_json_content_type",
    },
  });
  const { d, facts } = decideInput([latest, older]);
  assert.equal(facts.l2.status, "mismatch");
  assert.equal(d.recommendation, "WARN");
});

const OLD_MISMATCH = () =>
  delivered(48, {
    l2Schema: "mismatch",
    network: "eip155:8453",
    l2Detail: { missing: [], declarationHash: "h", responseHash: "r1", reason: "not_json_content_type" },
  });
const siblingRow = (hours: number, over: Parameters<typeof delivered>[1], id = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb") => ({
  ...delivered(hours, { network: "eip155:8453", ...over }),
  siblingListing: true,
  endpointId: id,
});
const BINARY_MATCH = {
  l2Schema: "match",
  l2Detail: {
    missing: [],
    declarationHash: createHash("sha256").update(JSON.stringify({ contentMediaType: "image/png" }), "utf8").digest("hex"),
    responseHash: "r2",
    reason: null,
    binary: { declaredMediaType: "image/png", detectedKind: "png", exact: true, contentTypeAgrees: true },
  },
} as Parameters<typeof delivered>[1];

test("古い unexplained mismatch + 新しい兄弟のバイナリ合格（同 network）→ ALLOW。必須キー 0 の理由は付けない", () => {
  const { d, facts } = decideInput([siblingRow(2, BINARY_MATCH), OLD_MISMATCH()], { listingNetwork: "eip155:8453" });
  assert.equal(facts.l2.status, "conform");
  assert.equal(d.recommendation, "ALLOW");
  assert.ok(!d.reason_codes.includes("l2_conform_no_required_keys"));
});

test("新しい順に 不一致 → バイナリ合格 → 自身の不一致 なら、間の合格は使わない（最新だけを見る）", () => {
  const latestBad = siblingRow(
    1,
    { l2Schema: "mismatch", l2Detail: { missing: [], declarationHash: "h", responseHash: "r3", reason: "not_json_content_type" } },
    "cccccccc-cccc-4ccc-bccc-cccccccccccc",
  );
  for (const rows of [
    [latestBad, siblingRow(2, BINARY_MATCH), OLD_MISMATCH()],
    [siblingRow(2, BINARY_MATCH), latestBad, OLD_MISMATCH()],
  ]) {
    const { d, facts } = decideInput(rows, { listingNetwork: "eip155:8453" });
    assert.equal(facts.l2.status, "mismatch");
    assert.equal(d.recommendation, "WARN");
  }
});

test("例のクエリの兄弟と、時刻の読めない兄弟は、古い不一致を置き換えない", () => {
  const example = { ...siblingRow(2, BINARY_MATCH), exampleQuerySibling: true };
  const noTime = { ...siblingRow(2, BINARY_MATCH), attemptedAt: "not-a-date" };
  for (const row of [example, noTime]) {
    const { facts } = decideInput([row, OLD_MISMATCH()], { listingNetwork: "eip155:8453" });
    assert.equal(facts.l2.status, "mismatch");
  }
});

test("新しい購入が別 network → 古い不一致のまま WARN", () => {
  const old = delivered(48, {
    l2Schema: "mismatch",
    network: "stellar:pubnet",
    l2Detail: {
      missing: [],
      declarationHash: "h",
      responseHash: "r1",
      reason: "not_json_content_type",
    },
  });
  const newer = {
    ...delivered(2, {
      l2Schema: "match",
      answerCheck: answerCheckBinaryPass(),
      network: "eip155:8453",
    }),
    siblingListing: true,
    endpointId: "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
  };
  const { d, facts } = decideInput([old, newer], { listingNetwork: "stellar:pubnet" });
  assert.equal(facts.l2.status, "mismatch");
  assert.equal(d.recommendation, "WARN");
});

test("新しいバイナリ合格がこの掲載と別の network なら、古い不一致と同じ network でも WARN のまま", () => {
  const net = (n: string) => ({ network: n }) as Parameters<typeof delivered>[1];
  const old = { ...OLD_MISMATCH(), network: "stellar:pubnet" };
  const stellar = decideInput([siblingRow(2, { ...BINARY_MATCH, ...net("stellar:pubnet") }), old], { listingNetwork: "eip155:8453" });
  assert.equal(stellar.facts.l2.status, "mismatch");
  assert.equal(stellar.d.recommendation, "WARN");
  const base = decideInput([siblingRow(2, { ...BINARY_MATCH, ...net("eip155:8453") }), old], { listingNetwork: "eip155:8453" });
  assert.equal(base.d.recommendation, "ALLOW");
});

test("この掲載の目録が JSON のキーを宣言しているなら、兄弟の画像の合格では古い不一致を置き換えない", () => {
  const declaresKeys = { properties: { output: { properties: { example: { type: "object", required: ["price"], properties: { price: { type: "number" } } } } } } };
  assert.equal(catalogDeclaresOutput(declaresKeys), true);
  const { d, facts } = decideInput([siblingRow(2, BINARY_MATCH), OLD_MISMATCH()], { listingNetwork: "eip155:8453", declaredSchema: declaresKeys });
  assert.notEqual(facts.l2.status, "conform");
  assert.notEqual(d.recommendation, "ALLOW");
});

test("欠けたキーのある mismatch → 変わらない BLOCK", () => {
  const old = delivered(48, {
    l2Schema: "mismatch",
    l2Detail: {
      missing: ["price"],
      declarationHash: "h",
      responseHash: "r1",
      reason: "missing_keys",
    },
    contentType: "application/json",
  });
  const newer = {
    ...delivered(2, {
      l2Schema: "match",
      answerCheck: answerCheckBinaryPass(),
    }),
    siblingListing: true,
    endpointId: "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
  };
  const { d, facts } = decideInput([old, newer]);
  assert.equal(facts.l2.status, "mismatch");
  assert.equal(d.recommendation, "BLOCK");
});

test("JSON の宣言がある掲載 → バイナリ読み直しは効かない", () => {
  const DECL = {
    properties: {
      output: {
        properties: {
          example: { type: "object", required: ["x"], properties: { x: { type: "string" } } },
        },
      },
    },
  };
  const row = delivered(2, {
    answerCheck: answerCheckBinaryPass(),
  });
  const reading = l2ReadingOf({ l2Schema: "no_declaration", l2Detail: row.l2Detail }, DECL, {
    answerCheck: row.answerCheck,
  });
  assert.equal(reading, "no_declaration");
});

test("自身の配達が無く、目録が JSON の出力を宣言しているなら、兄弟の画像の合格で conform にしない", () => {
  const withRequired = { properties: { output: { properties: { example: { type: "object", required: ["price"], properties: { price: { type: "number" } } } } } } };
  const withoutRequired = { properties: { output: { properties: { example: { type: "object", properties: { price: { type: "number" } } } } } } };
  for (const declaredSchema of [withRequired, withoutRequired]) {
    assert.equal(catalogDeclaresOutput(declaredSchema), true);
    const { d, facts } = decideInput([siblingRow(2, BINARY_MATCH)], { declaredSchema });
    assert.notEqual(facts.l2.status, "conform");
    assert.notEqual(d.recommendation, "ALLOW");
  }
  const { facts } = decideInput([siblingRow(2, BINARY_MATCH)]);
  assert.equal(facts.l2.status, "conform", "宣言の無い掲載では使う");
});

test("自身の行が種類だけの合格でも、今の目録が JSON の出力を宣言していれば l2_not_checked の WARN", () => {
  const declaredSchema = { properties: { output: { properties: { example: { type: "object", properties: { price: { type: "number" } } } } } } };
  const { d, facts } = decideInput([delivered(2, BINARY_MATCH)], { declaredSchema });
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("l2_not_checked"));
});
