// find-fit サーバー（設計の表・変異の元）。Run: env -u DATABASE_URL npx tsx --test-concurrency=2 --test tests/find-fit-server.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PgDialect } from "drizzle-orm/pg-core";
import type { FindListing } from "@/lib/find/reads";
import { handleFind, type FindDeps } from "@/lib/find/find-handler";
import { rankFindAlternatives } from "@/lib/find/rank";
import { jobOf } from "@/lib/find/terms";
import {
  CALL_FILTER_REASONS,
  maxUsdToMicros,
  payWithSupportsMaxUsd,
  PLAIN_GET_CALL,
} from "@/lib/find/call-filter";
import { declaredSchemaSql } from "@/lib/find/declared-schema-read";
import {
  parsePayWith,
  rankPayable,
  type PayWith,
  type PayWithReader,
  type PayWithRecord,
} from "@/lib/find/pay-with";
import { plainGetOf } from "@/lib/find/plain-get";

delete process.env.DATABASE_URL;
delete process.env.PROTECT_RANKING_BLEND_ENABLED;

const BASE = "eip155:8453";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const NO_INPUT_SCHEMA = {
  type: "object",
  properties: {
    input: {
      type: "object",
      required: ["type", "method"],
      properties: {
        type: { type: "string", const: "http" },
        method: { enum: ["GET"], type: "string" },
        queryParams: { type: "object", properties: {} },
      },
    },
  },
};
const QUERY_REQUIRED_SCHEMA = {
  type: "object",
  properties: {
    input: {
      type: "object",
      properties: {
        type: { type: "string", const: "http" },
        method: { enum: ["GET"], type: "string" },
        queryParams: { type: "object", required: ["q"], properties: { q: { type: "string" } } },
      },
    },
  },
};

function row(partial: Partial<FindListing> & Pick<FindListing, "url" | "resourceKey" | "observatoryId">): FindListing {
  return {
    description: "Weather API",
    priceAsset: null, priceAmount: "10000",
    network: BASE,
    method: "GET",
    delivered30d: 20,
    paidAttempts30d: 20,
    lastAttemptAt: "2026-12-20T10:00:00.000Z",
    ...partial,
  };
}

function baseRecord(amount: string): PayWithRecord {
  return {
    accept: {
      network: BASE,
      asset: BASE_USDC,
      amount,
      payTo: "0x1111111111111111111111111111111111111111",
      scheme: "exact",
    },
    paidAttemptsOnAsset30d: 3,
    deliveredOnAsset30d: 3,
    lastDeliveredOnAssetAt: "2026-12-21T00:00:00Z",
    lastDeliveredOnAssetTx: `0x${"ab".repeat(32)}`,
    lastDeliveredOnAssetNetwork: BASE,
  };
}

function deps(
  pool: FindListing[],
  records: Map<string, PayWithRecord>,
  schemas: Map<string, unknown | null> = new Map(),
): FindDeps {
  return {
    findAlternatives: async () => ({ fetchedAt: "2026-12-25T00:00:00.000Z", listings: pool }),
    db: null,
    payWithRecords: async (ids) => {
      const out = new Map<string, PayWithRecord>();
      for (const id of ids) {
        const rec = records.get(id);
        if (rec) out.set(id, rec);
      }
      return out;
    },
    declaredSchemas: async (ids) => {
      const out = new Map<string, unknown | null>();
      for (const id of ids) {
        if (schemas.has(id)) out.set(id, schemas.get(id)!);
        else out.set(id, NO_INPUT_SCHEMA);
      }
      return out;
    },
  };
}

const FIND_Q =
  `q=weather&pay_network=base&pay_asset=USDC&call=${PLAIN_GET_CALL}&max_usd=0.01`;

test("maxUsdToMicros parses decimals without floating point", () => {
  assert.equal(maxUsdToMicros("0.01"), 10_000n);
  assert.equal(maxUsdToMicros("1"), 1_000_000n);
  assert.equal(maxUsdToMicros("0.000001"), 1n);
  assert.equal(maxUsdToMicros("0"), null);
  assert.equal(maxUsdToMicros("1.2.3"), null);
});

test("max_usd works with USDC by symbol or by asset id, and with nothing else", () => {
  const supports = (n: string, a: string) => {
    const p = parsePayWith(n, a);
    assert.ok(p.ok && p.value, `${n} ${a}`);
    return payWithSupportsMaxUsd(p.value);
  };
  assert.equal(supports("base", "USDC"), true);
  assert.equal(supports("eip155:8453", BASE_USDC), true);
  assert.equal(supports("eip155:8453", BASE_USDC.toLowerCase()), true);
  assert.equal(supports("base", "EURC"), false);
  assert.equal(supports("eip155:8453", "0x1111111111111111111111111111111111111111"), false);
  assert.equal(supports("stellar:pubnet", "USDC"), false);
  for (const n of ["eip155:8453", "eip155:5042", "eip155:42220", "eip155:42161", "eip155:43114"]) assert.equal(supports(n, "USDC"), true, n);
});

test("#17 the four parameters go together and bad values are 400", async () => {
  const all: Record<string, string> = { call: PLAIN_GET_CALL, max_usd: "0.01", pay_network: BASE, pay_asset: BASE_USDC };
  const cases: [Record<string, string | null>, string, string][] = [
    // 2026-12-28: max_usd は call なしでも受ける（pay_network は要る）。前はここが missing_call だった。
    [{ call: null, pay_network: null, pay_asset: null }, "invalid_call_filter", "missing_pay_network"],
    [{ call: null, pay_asset: "EURC" }, "invalid_call_filter", "max_usd_needs_usdc"],
    [{ max_usd: null }, "invalid_call_filter", "missing_max_usd"],
    [{ pay_network: null }, "invalid_call_filter", "missing_pay_network"],
    [{ pay_asset: null }, "invalid_call_filter", "missing_pay_asset"],
    [{ pay_network: null, pay_asset: null }, "invalid_call_filter", "missing_pay_network"],
    [{ pay_network: "nochain" }, "invalid_call_filter", "unknown_pay_network"],
    [{ call: "PLAIN_GET" }, "invalid_call_filter", "invalid_call"],
    [{ call: "" }, "invalid_call_filter", "invalid_call"],
    ...["", "0", "0.0", "-1", "1e3", ".5", "1.", "0.0000001", "1234567", " 0.01"].map(
      (v): [Record<string, string | null>, string, string] => [{ max_usd: v }, "invalid_call_filter", "invalid_max_usd"],
    ),
    [{ pay_asset: "EURC" }, "invalid_call_filter", "max_usd_needs_usdc"],
    [{ call: null, max_usd: null, pay_network: "nochain" }, "invalid_pay_with", "unknown_pay_network"],
  ];
  for (const [change, error, reason] of cases) {
    const params = new URLSearchParams({ q: "weather" });
    for (const [k, v] of Object.entries({ ...all, ...change })) if (v !== null) params.set(k, v);
    const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${params}`), deps([], new Map()));
    assert.equal(res.status, 400, params.toString());
    const body = await res.json();
    assert.deepEqual([body.error, body.reason], [error, reason], params.toString());
  }
  const twice = await handleFind(new Request(`https://vet402.com/api/v1/find?${FIND_Q}&call=${PLAIN_GET_CALL}`), deps([], new Map()));
  assert.equal(twice.status, 400);
  assert.equal((await twice.json()).error, "invalid_query");
});

test("the request the SDK sends (chain id and USDC address) is accepted", async () => {
  const pool = [row({ observatoryId: "a", url: "https://a.example/weather", resourceKey: "a" })];
  const params = new URLSearchParams({ q: "weather", pay_network: BASE, pay_asset: BASE_USDC, call: PLAIN_GET_CALL, max_usd: "0.01" });
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${params}`), deps(pool, new Map([["a", baseRecord("5000")]])));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.call, PLAIN_GET_CALL);
  assert.equal(body.alternatives.length, 1);
});

test("left_out counts only listings that are payable before the filter", async () => {
  const pool = [
    row({ observatoryId: "a", url: "https://shop.example/w", resourceKey: "shop.example/w" }),
    row({ observatoryId: "b", url: "https://shop.example/w?x=1", resourceKey: "shop.example/w", method: "POST", delivered30d: 0, paidAttempts30d: 0 }),
    row({ observatoryId: "c", url: "https://c.example/weather", resourceKey: "c", method: "POST" }),
  ];
  const res = await handleFind(
    new Request(`https://vet402.com/api/v1/find?${FIND_Q}`),
    deps(pool, new Map([["b", baseRecord("1000")], ["c", baseRecord("1000")]])),
  );
  const body = await res.json();
  assert.equal(body.pay_with.payable, 1);
  assert.equal(body.pay_with.not_payable, 1);
  assert.deepEqual(body.left_out, { not_get: 1, input_required: 0, unknown: 0, bad_amount: 0, over_max: 0 });
});

test("no use word in the job: call and max_usd come back and left_out is all zero", async () => {
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${FIND_Q}`), deps([], new Map()));
  const body = await res.json();
  assert.equal(body.call, PLAIN_GET_CALL);
  assert.deepEqual(body.left_out, { not_get: 0, input_required: 0, unknown: 0, bad_amount: 0, over_max: 0 });
});

test("a failed read of the declarations is 503, never an unfiltered list", async () => {
  const pool = [row({ observatoryId: "a", url: "https://a.example/weather", resourceKey: "a" })];
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${FIND_Q}`), {
    ...deps(pool, new Map([["a", baseRecord("5000")]])),
    declaredSchemas: async () => {
      throw new Error("db down");
    },
  });
  assert.equal(res.status, 503);
});

test("#1 GET Base USDC within cap with no required input is kept", async () => {
  const pool = [row({ observatoryId: "a", url: "https://a.example/weather", resourceKey: "a" })];
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${FIND_Q}`), deps(pool, new Map([["a", baseRecord("5000")]])));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.alternatives.map((a: { url: string }) => a.url), ["https://a.example/weather"]);
  assert.equal(body.call, PLAIN_GET_CALL);
  assert.equal(body.max_usd, "0.01");
});

test("#2 POST or missing method is left out (not_get / unknown)", async () => {
  const pool = [
    row({ observatoryId: "p", url: "https://p.example/weather", resourceKey: "p", method: "POST" }),
    row({ observatoryId: "m", url: "https://m.example/weather", resourceKey: "m", method: undefined }),
  ];
  const schemas = new Map([
    ["p", NO_INPUT_SCHEMA],
    ["m", NO_INPUT_SCHEMA],
  ]);
  const records = new Map([
    ["p", baseRecord("1000")],
    ["m", baseRecord("1000")],
  ]);
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${FIND_Q}`), deps(pool, records, schemas));
  const body = await res.json();
  assert.equal(body.alternatives.length, 0);
  assert.equal(body.left_out.not_get, 1);
  assert.equal(body.left_out.unknown, 1);
});

test("#3 Solana-only accept does not enter candidates", async () => {
  const pool = [row({ observatoryId: "s", url: "https://s.example/weather", resourceKey: "s" })];
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${FIND_Q}`), deps(pool, new Map()));
  const body = await res.json();
  assert.equal(body.alternatives.length, 0);
});

test("#4 dual-network listing uses Base accept amount", async () => {
  const pool = [row({ observatoryId: "d", url: "https://d.example/weather", resourceKey: "d" })];
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${FIND_Q}`), deps(pool, new Map([["d", baseRecord("9000")]])));
  const body = await res.json();
  assert.equal(body.alternatives.length, 1);
});

test("#5 at cap kept, one micro over and non-integer amount left out", async () => {
  const pool = [
    row({ observatoryId: "ok", url: "https://ok.example/weather", resourceKey: "ok", delivered30d: 30, paidAttempts30d: 30 }),
    row({ observatoryId: "hi", url: "https://hi.example/weather", resourceKey: "hi", delivered30d: 25, paidAttempts30d: 25 }),
    row({ observatoryId: "bad", url: "https://bad.example/weather", resourceKey: "bad", delivered30d: 22, paidAttempts30d: 22 }),
  ];
  const records = new Map([
    ["ok", baseRecord("10000")],
    ["hi", baseRecord("10001")],
    ["bad", { ...baseRecord("1000"), accept: { ...baseRecord("1000").accept, amount: "0.01" } }],
  ]);
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${FIND_Q}`), deps(pool, records));
  const body = await res.json();
  assert.deepEqual(body.alternatives.map((a: { url: string }) => a.url), ["https://ok.example/weather"]);
  assert.equal(body.left_out.over_max, 1);
  assert.equal(body.left_out.bad_amount, 1);
});

test("#7 GET with body.required is input_required", async () => {
  const bodyReq = {
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: {
          method: { enum: ["GET"], type: "string" },
          body: { type: "object", required: ["x"], properties: { x: { type: "string" } } },
        },
      },
    },
  };
  const pool = [row({ observatoryId: "b", url: "https://b.example/weather", resourceKey: "b" })];
  const res = await handleFind(
    new Request(`https://vet402.com/api/v1/find?${FIND_Q}`),
    deps(pool, new Map([["b", baseRecord("1000")]]), new Map([["b", bodyReq]])),
  );
  const body = await res.json();
  assert.equal(body.left_out.input_required, 1);
});

test("#6 queryParams.required name excludes listing", async () => {
  const pool = [row({ observatoryId: "q", url: "https://q.example/weather", resourceKey: "q" })];
  const schemas = new Map([["q", QUERY_REQUIRED_SCHEMA]]);
  const res = await handleFind(
    new Request(`https://vet402.com/api/v1/find?${FIND_Q}`),
    deps(pool, new Map([["q", baseRecord("1000")]]), schemas),
  );
  const body = await res.json();
  assert.equal(body.alternatives.length, 0);
  assert.equal(body.left_out.input_required, 1);
});

test("#8 declaration missing or $ref shape is unknown", async () => {
  const pool = [row({ observatoryId: "u", url: "https://u.example/weather", resourceKey: "u" })];
  const schemas = new Map([["u", { $ref: "#/x" }]]);
  const res = await handleFind(
    new Request(`https://vet402.com/api/v1/find?${FIND_Q}`),
    deps(pool, new Map([["u", baseRecord("1000")]]), schemas),
  );
  const body = await res.json();
  assert.equal(body.left_out.unknown, 1);
});

test("#11 same resource_key keeps GET row when POST sibling is filtered out", async () => {
  const pool: FindListing[] = [
    row({
      observatoryId: "post",
      url: "https://x.example/weather",
      resourceKey: "x.example/w",
      method: "POST",
      delivered30d: 50,
      paidAttempts30d: 50,
    }),
    row({
      observatoryId: "get",
      url: "https://x.example/weather?v=2",
      resourceKey: "x.example/w",
      method: "GET",
      delivered30d: 40,
      paidAttempts30d: 40,
    }),
  ];
  const records = new Map([
    ["post", baseRecord("1000")],
    ["get", baseRecord("1000")],
  ]);
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${FIND_Q}`), deps(pool, records));
  const body = await res.json();
  assert.equal(body.alternatives.length, 1);
  assert.equal(body.alternatives[0].url, "https://x.example/weather?v=2");
});

test("#20 I.required type and method only with optional query is kept", async () => {
  const pool = [row({ observatoryId: "t", url: "https://t.example/weather", resourceKey: "t" })];
  const res = await handleFind(
    new Request(`https://vet402.com/api/v1/find?${FIND_Q}`),
    deps(pool, new Map([["t", baseRecord("1000")]]), new Map([["t", NO_INPUT_SCHEMA]])),
  );
  assert.equal((await res.json()).alternatives.length, 1);
});

test("#21 I.required lists queryParams without required names is unknown", async () => {
  const g = {
    type: "object",
    properties: {
      input: {
        type: "object",
        required: ["type", "method", "queryParams"],
        properties: {
          type: { type: "string", const: "http" },
          method: { enum: ["GET"], type: "string" },
          queryParams: { type: "object", required: [], properties: {} },
        },
      },
    },
  };
  const pool = [row({ observatoryId: "g", url: "https://g.example/weather", resourceKey: "g" })];
  const res = await handleFind(
    new Request(`https://vet402.com/api/v1/find?${FIND_Q}`),
    deps(pool, new Map([["g", baseRecord("1000")]]), new Map([["g", g]])),
  );
  assert.equal((await res.json()).left_out.unknown, 1);
});

test("#22 unknown schema keywords are unknown", async () => {
  const pool = [row({ observatoryId: "o", url: "https://o.example/weather", resourceKey: "o" })];
  const oneOf = {
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: {
          queryParams: { type: "object", oneOf: [{ type: "object" }], properties: {} },
        },
      },
    },
  };
  const res = await handleFind(
    new Request(`https://vet402.com/api/v1/find?${FIND_Q}`),
    deps(pool, new Map([["o", baseRecord("1000")]]), new Map([["o", oneOf]])),
  );
  assert.equal((await res.json()).left_out.unknown, 1);
});

test("#12 filter before top-3 cap lets 4th GET through", async () => {
  const pool: FindListing[] = [
    row({ observatoryId: "1", url: "https://1.example/weather", resourceKey: "1", method: "POST", delivered30d: 50, paidAttempts30d: 50 }),
    row({ observatoryId: "2", url: "https://2.example/weather", resourceKey: "2", method: "POST", delivered30d: 49, paidAttempts30d: 49 }),
    row({ observatoryId: "3", url: "https://3.example/weather", resourceKey: "3", method: "POST", delivered30d: 48, paidAttempts30d: 48 }),
    row({ observatoryId: "4", url: "https://4.example/weather", resourceKey: "4", method: "GET", delivered30d: 10, paidAttempts30d: 12 }),
  ];
  const records = new Map(pool.map((s) => [s.observatoryId, baseRecord("1000")]));
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${FIND_Q}`), deps(pool, records));
  const body = await res.json();
  assert.deepEqual(body.alternatives.map((a: { url: string }) => a.url), ["https://4.example/weather"]);
});

test("#18 without call filter matches origin/main ranking on the same pool and clock", async () => {
  const pool: FindListing[] = [
    row({ observatoryId: "c", url: "https://c.example/weather", resourceKey: "c", delivered30d: 40, paidAttempts30d: 40 }),
    row({ observatoryId: "b", url: "https://b.example/weather", resourceKey: "b", delivered30d: 20, paidAttempts30d: 20 }),
    row({ observatoryId: "a", url: "https://a.example/weather", resourceKey: "a", delivered30d: 10, paidAttempts30d: 12 }),
  ];
  const fetchedAt = "2026-12-25T00:00:00.000Z";
  const job = jobOf("weather");
  const mainOrder = rankFindAlternatives(pool, null, 3, job, null).alternatives.map((s) => s.url);
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=weather"), deps(pool, new Map()));
  const body = await res.json();
  assert.deepEqual(body.alternatives.map((a: { url: string }) => a.url), mainOrder);
  assert.equal(body.call, undefined);
  assert.equal(body.max_usd, undefined);
  assert.equal(body.left_out, undefined);
});

test("pay_with counts stay at pre-filter payable totals when call filter is on", async () => {
  const pool = [
    row({ observatoryId: "a", url: "https://a.example/weather", resourceKey: "a" }),
    row({ observatoryId: "b", url: "https://b.example/weather", resourceKey: "b", method: "POST" }),
  ];
  const records = new Map([
    ["a", baseRecord("1000")],
    ["b", baseRecord("1000")],
  ]);
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${FIND_Q}`), deps(pool, records));
  const body = await res.json();
  assert.equal(body.pay_with.payable, 2);
  assert.equal(body.alternatives.length, 1);
});

test("declaredSchemaSql uses uuid[] on endpoint ids", () => {
  const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const { sql, params } = new PgDialect().sqlToQuery(declaredSchemaSql([id]));
  assert.match(sql, /uuid\[\]/);
  assert.match(sql, /declared_schema/);
  assert.ok(!sql.includes(id), "uses bind param");
});

test("openapi documents call and max_usd on GET /api/v1/find", () => {
  const yaml = readFileSync("docs/openapi.yaml", "utf8");
  const doc = yaml.slice(yaml.indexOf("\n    FindDocument:\n"), yaml.indexOf("\n    RwaFactsDocument:\n"));
  assert.ok(doc.length > 0, "FindDocument is before RwaFactsDocument in components");
  const slice = yaml.slice(yaml.indexOf("  /api/v1/find:"), yaml.indexOf("  /api/v1/paid/find:")) + doc;
  assert.match(slice, /name: call/);
  assert.match(slice, /plain_get/);
  assert.match(slice, /name: max_usd/);
  assert.match(slice, /left_out/);
  assert.ok(slice.includes(`enum: [${CALL_FILTER_REASONS.join(", ")}]`), "openapi lists the call filter reasons");
});

test("API doc includes the published call filter sentence unchanged", () => {
  const src = readFileSync("src/lib/docs/api-endpoints-data.tsx", "utf8");
  const published =
    "call=plain_get` keeps listings whose catalog entry says GET and declares no required input. Listings where the declaration cannot be read are left out. `max_usd` keeps listings that ask for at most that amount in the asset you named, which must be USDC on Base, Arc, Celo, Arbitrum One or Avalanche C-Chain. Send both together with `pay_network` and `pay_asset`.";
  assert.ok(src.includes(published.replace(/`/g, "\\`")));
});

// --- 変異試験用のフック（同一ファイル内で壊して落ちることを確かめる） ---
test("mutation hook: plainGetOf rules are wired into rankPayable", async () => {
  const pool = [row({ observatoryId: "x", url: "https://x.example/weather", resourceKey: "x", method: "POST" })];
  const pw = parsePayWith("base", "USDC");
  assert.ok(pw.ok && pw.value);
  const reader: PayWithReader = async (ids) => new Map(ids.map((id) => [id, baseRecord("1000")]));
  const schemaMap = new Map([["x", NO_INPUT_SCHEMA]]);
  const out = await rankPayable(pool, {
    excludeUrl: null,
    job: jobOf("weather"),
    protectRanking: null,
    cap: 3,
    payWith: pw.value as PayWith,
    reader,
    plainGet: {
      callFilter: { call: PLAIN_GET_CALL, maxUsd: "0.01", maxMicros: 10_000n },
      schemaFor: (id) => schemaMap.get(id),
    },
  });
  assert.equal(out.alternatives.length, 0);
  assert.equal(out.leftOut.not_get, 1);
  assert.equal(plainGetOf({ method: "POST", declaredSchema: NO_INPUT_SCHEMA }), "not_get");
});
