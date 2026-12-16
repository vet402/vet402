// L1: 必須入力の署名前見送り（2026-12-16）。
// Run: npx tsx --test tests/l1-skip-required-input.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  bumpRequiredInputSkipSummary,
  emptyRequiredInputSkipSummary,
  endpointShouldBlockForPriorMissingInput,
  hasRequiredInputDeclaration,
  inputJsonSchemaFromOffer,
  missingRequiredInputFields,
  paidResponseIndicatesMissingRequiredInput,
  plannedRequestPayloadFromChallenge,
  requiredInputSkipDecision,
  resolveInputJsonSchema,
} from "@/lib/observatory/required-input-skip";
import { parseCatalogItem } from "@/lib/observatory/catalog-source";

const PYDANTIC_MISSING = `{"detail":[{"type":"missing","loc":["query","brand_ids"],"msg":"Field required","input":{}}]}`;
const HEADER_MISSING = `{"detail":[{"type":"missing","loc":["header","authorization"],"msg":"Field required","input":{}}]}`;
const MIXED_QUERY_AND_HEADER = `{"detail":[{"type":"missing","loc":["query","brand_ids"],"msg":"Field required"},{"type":"missing","loc":["header","x-api-key"],"msg":"Field required"}]}`;
const BEST_MATCH_400 = `{"error":"Model 'best_match' is not supported"}`;

function bazaarDoc(input: {
  schema?: unknown;
  queryParams?: Record<string, unknown>;
  body?: unknown;
  accepts?: unknown[];
}): unknown {
  return {
    x402Version: 2,
    accepts: input.accepts ?? [{ scheme: "exact", network: "eip155:8453", amount: "1000", asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", payTo: "0x" + "b".repeat(40) }],
    extensions: {
      bazaar: {
        schema: input.schema,
        info: {
          input: {
            method: "GET",
            ...(input.queryParams !== undefined ? { queryParams: input.queryParams } : {}),
            ...(input.body !== undefined ? { body: input.body } : {}),
          },
        },
      },
    },
  };
}

const SCHEMA_BRAND_REQUIRED = {
  properties: {
    input: {
      properties: {
        queryParams: {
          type: "object",
          required: ["brand_ids"],
          properties: { brand_ids: { type: "array", items: { type: "string" } } },
        },
      },
    },
  },
};

test("必須 query を宣言しているが見本値が無い → 買わない", () => {
  const doc = bazaarDoc({ schema: SCHEMA_BRAND_REQUIRED, queryParams: {} });
  const { paidRequestBody, paidRequestUrl } = plannedRequestPayloadFromChallenge({
    resourceUrl: "https://seller.example/api",
    challengeDocument: doc,
    method: "GET",
  });
  const missing = missingRequiredInputFields({
    challengeDocument: doc,
    catalogDeclaredSchema: null,
    resourceUrl: "https://seller.example/api",
    method: "GET",
    paidRequestBody,
    paidRequestUrl,
  });
  assert.deepEqual(missing, { where: "query", missing: ["brand_ids"] });
  assert.equal(
    requiredInputSkipDecision({
      challengeDocument: doc,
      catalogDeclaredSchema: null,
      resourceUrl: "https://seller.example/api",
      method: "GET",
      paidRequestBody,
      paidRequestUrl,
      priorMissingRequiredFailure: false,
    })?.kind,
    "required_input_unfilled",
  );
});

test("必須 query に見本値がある → 買ってよい（見送りしない）", () => {
  const doc = bazaarDoc({
    schema: SCHEMA_BRAND_REQUIRED,
    queryParams: { brand_ids: "1,2" },
  });
  const { paidRequestBody, paidRequestUrl } = plannedRequestPayloadFromChallenge({
    resourceUrl: "https://seller.example/api",
    challengeDocument: doc,
    method: "GET",
  });
  assert.equal(paidRequestUrl.source, "declared");
  assert.equal(missingRequiredInputFields({
    challengeDocument: doc,
    catalogDeclaredSchema: null,
    resourceUrl: "https://seller.example/api",
    method: "GET",
    paidRequestBody,
    paidRequestUrl,
  }), null);
});

test("過去の missing 422 → 次は買わない（required 宣言が無くても）", () => {
  assert.equal(paidResponseIndicatesMissingRequiredInput({ bodyHead: PYDANTIC_MISSING, phase: "paid" }), true);
  const doc = bazaarDoc({});
  const { paidRequestBody, paidRequestUrl } = plannedRequestPayloadFromChallenge({
    resourceUrl: "https://seller.example/api",
    challengeDocument: doc,
    method: "GET",
  });
  assert.equal(hasRequiredInputDeclaration(resolveInputJsonSchema(doc, null)), false);
  assert.equal(
    requiredInputSkipDecision({
      challengeDocument: doc,
      catalogDeclaredSchema: null,
      resourceUrl: "https://seller.example/api",
      method: "GET",
      paidRequestBody,
      paidRequestUrl,
      priorMissingRequiredFailure: true,
    })?.kind,
    "prior_missing_required_input",
  );
});

test("header / 認証の missing は prior 判定に数えない", () => {
  assert.equal(paidResponseIndicatesMissingRequiredInput({ bodyHead: HEADER_MISSING, phase: "paid" }), false);
});

test("query missing が混在していれば prior 判定に数える", () => {
  assert.equal(paidResponseIndicatesMissingRequiredInput({ bodyHead: MIXED_QUERY_AND_HEADER, phase: "paid" }), true);
});

test("必須入力見送りは購入行を書かない（refreshMaxUnits と同じ）", () => {
  const src = readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
  const start = src.indexOf("if (requiredInputSkip) {");
  assert.ok(start >= 0);
  const end = src.indexOf("if (candidate.refreshMaxUnits !== undefined", start);
  assert.ok(end > start);
  const block = src.slice(start, end);
  assert.ok(!block.includes("await record("), "required-input skip must not call record()");
});

test("prior missing: 直近30日の 400/422 のみ・missing の後に settled 2xx があれば止めない", () => {
  const t0 = new Date("2026-12-10T12:00:00Z");
  const t1 = new Date("2026-12-11T12:00:00Z");
  const missing = { bodyHead: PYDANTIC_MISSING, phase: "paid" };
  const fail422 = {
    attemptedAt: t0,
    httpStatusPaid: 422,
    status: "settle_failed",
    rawResponseMeta: missing,
    authNonce: "n1",
  };
  assert.equal(
    endpointShouldBlockForPriorMissingInput([
      {
        attemptedAt: t1,
        httpStatusPaid: 200,
        status: "settled",
        rawResponseMeta: { phase: "paid" },
        authNonce: "n2",
      },
      fail422,
    ]),
    false,
  );
  assert.equal(endpointShouldBlockForPriorMissingInput([fail422]), true);
  assert.equal(
    endpointShouldBlockForPriorMissingInput([
      fail422,
      {
        attemptedAt: t1,
        httpStatusPaid: 202,
        status: "settled",
        rawResponseMeta: { phase: "paid" },
        authNonce: "n3",
      },
    ]),
    true,
    "202 は回復に数えない",
  );
});

test("summary: host ごとの必須入力見送り件数と理由（項目名）を残す", () => {
  const summary = emptyRequiredInputSkipSummary();
  bumpRequiredInputSkipSummary(summary, "seller.example", {
    kind: "required_input_unfilled",
    where: "query",
    missing: ["brand_ids"],
  });
  bumpRequiredInputSkipSummary(summary, "seller.example", { kind: "prior_missing_required_input" });
  bumpRequiredInputSkipSummary(summary, "other.example", {
    kind: "required_input_unfilled",
    where: "body",
    missing: ["prompt"],
  });
  assert.equal(summary.requiredInputSignSkipped, 3);
  assert.deepEqual(summary.requiredInputSignSkippedByHost, {
    "seller.example": 2,
    "other.example": 1,
  });
  assert.equal(summary.requiredInputSignSkips.length, 3);
  assert.deepEqual(summary.requiredInputSignSkips[0], {
    host: "seller.example",
    reason: "required_input_unfilled",
    missingWhere: "query",
    missingFields: ["brand_ids"],
  });
});

test("missing でない 400 → 今までどおり（過去フラグだけでは止めない）", () => {
  assert.equal(paidResponseIndicatesMissingRequiredInput({ bodyHead: BEST_MATCH_400, phase: "paid" }), false);
  const doc = bazaarDoc({});
  const { paidRequestBody, paidRequestUrl } = plannedRequestPayloadFromChallenge({
    resourceUrl: "https://seller.example/api",
    challengeDocument: doc,
    method: "GET",
  });
  assert.equal(
    requiredInputSkipDecision({
      challengeDocument: doc,
      catalogDeclaredSchema: null,
      resourceUrl: "https://seller.example/api",
      method: "GET",
      paidRequestBody,
      paidRequestUrl,
      priorMissingRequiredFailure: false,
    }),
    null,
  );
});

test("判定・集計モジュールはこの試験の対象外（git diff で別表チェック）", () => {
  const decision = readFileSync("src/lib/decision/rules-text.ts", "utf8");
  const fixModes = readFileSync("src/lib/sellers/fix-modes.ts", "utf8");
  assert.ok(!decision.includes("required-input-skip"), "decision build must not import the presign gate");
  assert.ok(!fixModes.includes("required-input-skip"), "seller fix-modes / verdict keys unchanged by this feature");
});

test("api.aisa.one（Circle フィクスチャ）: 宣言スキーマが無い出品はルール1では止められない", () => {
  const raw = JSON.parse(readFileSync("tests/fixtures/circle-x402-discovery-gateway-only.json", "utf8"));
  const item = parseCatalogItem(raw);
  const doc = { x402Version: 2, accepts: raw.accepts };
  const schema = resolveInputJsonSchema(doc, item.declaredSchema);
  assert.equal(schema, null);
  assert.equal(hasRequiredInputDeclaration(schema), false);
});

test("カタログだけ required・402 は accepts のみ（retest qa/qf 形）→ ルール1では止めない", () => {
  const catalogOnlyQuerySchema = {
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: {
          queryParams: {
            type: "object",
            properties: { q: { type: "string" } },
            required: ["q"],
          },
        },
      },
    },
  };
  const doc = { x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:8453", amount: "1800" }] };
  assert.equal(hasRequiredInputDeclaration(inputJsonSchemaFromOffer(doc)), false);
  const { paidRequestBody, paidRequestUrl } = plannedRequestPayloadFromChallenge({
    resourceUrl: "https://qa.example/get",
    challengeDocument: doc,
    method: "GET",
  });
  assert.equal(
    missingRequiredInputFields({
      challengeDocument: doc,
      catalogDeclaredSchema: catalogOnlyQuerySchema,
      resourceUrl: "https://qa.example/get",
      method: "GET",
      paidRequestBody,
      paidRequestUrl,
    }),
    null,
  );
});

test("ルール2: 402 に required 無し・過去 missing 422 → retest 列でも止める（prior フラグ）", () => {
  const doc = bazaarDoc({});
  const { paidRequestBody, paidRequestUrl } = plannedRequestPayloadFromChallenge({
    resourceUrl: "https://api.aisa.one/x",
    challengeDocument: doc,
    method: "GET",
  });
  assert.equal(
    requiredInputSkipDecision({
      challengeDocument: doc,
      catalogDeclaredSchema: SCHEMA_BRAND_REQUIRED,
      resourceUrl: "https://api.aisa.one/x",
      method: "GET",
      paidRequestBody,
      paidRequestUrl,
      priorMissingRequiredFailure: true,
    })?.kind,
    "prior_missing_required_input",
  );
});

test("ルール2: カタログだけ required でも prior missing なら止める（aisa の brand_ids 本体）", () => {
  const doc = { x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:8453", amount: "1000" }] };
  const { paidRequestBody, paidRequestUrl } = plannedRequestPayloadFromChallenge({
    resourceUrl: "https://api.aisa.one/x",
    challengeDocument: doc,
    method: "GET",
  });
  assert.equal(hasRequiredInputDeclaration(inputJsonSchemaFromOffer(doc)), false);
  assert.equal(
    requiredInputSkipDecision({
      challengeDocument: doc,
      catalogDeclaredSchema: SCHEMA_BRAND_REQUIRED,
      resourceUrl: "https://api.aisa.one/x",
      method: "GET",
      paidRequestBody,
      paidRequestUrl,
      priorMissingRequiredFailure: true,
    })?.kind,
    "prior_missing_required_input",
  );
});

test("l1-runner: retest でも署名前ゲートを掛ける（61798783 の全面免除なし）", () => {
  const src = readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
  assert.ok(
    !src.includes('candidate.selection === "retest"\n      ? null'),
    "retest must not bypass requiredInputSkipDecision",
  );
  assert.ok(
    !src.includes('candidate.selection === "retest" ? false : await endpointHadPriorMissingRequiredInputFailure'),
    "retest must not skip prior-missing DB check",
  );
});

test("api.aisa.one フィクスチャ群: ルール1で見送れる割合（コードからの推定）", () => {
  const page = JSON.parse(readFileSync("tests/fixtures/circle-x402-discovery-page.json", "utf8")) as {
    items: unknown[];
  };
  const aisa = page.items
    .map((it) => parseCatalogItem(it))
    .filter((it) => it.resourceUrl.includes("api.aisa.one"));
  assert.ok(aisa.length > 0, "fixture should include aisa listings");
  const blocked = aisa.filter((it) => {
    const doc = { x402Version: 2, accepts: it.rawAccepts };
    return hasRequiredInputDeclaration(inputJsonSchemaFromOffer(doc));
  });
  const pct = Math.round((blocked.length / aisa.length) * 100);
  console.log(`aisa_rule1_fraction fixture_n=${aisa.length} would_declare_required=${blocked.length} pct=${pct}`);
  assert.equal(blocked.length, 0, "Circle 掲載フィクスチャでは bazaar schema が無く、ルール1の新規阻止は 0% が期待値");
});