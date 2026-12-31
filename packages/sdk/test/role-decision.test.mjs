import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import {
  parseDecision,
  fillDecision,
  checkDecision,
  projectPublic,
  __testOnlyRoundTripDisplay,
  __testOnlyParseUsdAtomicDisplay,
} from "../dist/role-decision.js";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const RESOURCE = "https://api.weather.example/v1/forecast";
const HOST = "api.weather.example";

function sourceBytes(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { sha256, bytes };
}

function sourceBytesRaw(jsonText) {
  const bytes = new TextEncoder().encode(jsonText);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { sha256, bytes };
}

function baseQuote(over = {}) {
  return {
    amount_atomic: "500000",
    asset: USDC,
    network: "eip155:8453",
    pay_to: "0x" + "11".repeat(20),
    url: "",
    ...over,
  };
}

function baseQuote402(over = {}) {
  return {
    amount_atomic: "500000",
    asset: USDC,
    network: "eip155:8453",
    pay_to: "0x" + "11".repeat(20),
    ...over,
  };
}

function minimalDecision(over = {}) {
  return {
    role: "weather",
    action: "buy",
    resource_url: RESOURCE,
    reasons: [
      {
        text: "price {p} (/price_atomic)",
        values: {
          p: {
            source: "",
            pointer: "/price_atomic",
            unit: "usd_atomic",
          },
        },
      },
    ],
    quote: baseQuote(),
    ...over,
  };
}

test("parseDecision: unknown top-level field fails", () => {
  const r = parseDecision({ ...minimalDecision(), extra: 1 });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.startsWith("unknown_field:")));
});

test("parseDecision: valid minimal shape passes", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision();
  d.reasons[0].values.p.source = src.sha256;
  const r = parseDecision(d);
  assert.equal(r.ok, true);
});

test("checkDecision: source only inside request bytes fails without receipt blob", () => {
  const body = { price_usd: "0.01" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "price {p} (/price_usd)",
        values: {
          p: { source: src.sha256, pointer: "/price_usd", unit: "usd_atomic" },
        },
      },
    ],
  });
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
});

test("checkDecision: matching receipt blob resolves pointer", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision();
  d.reasons[0].values.p.source = src.sha256;
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, true);
  assert.match(r.decision.reasons[0].filled_text, /0\.010000/);
});

test("checkDecision: role name must match listing", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({ role: "../spend-rules" });
  d.reasons[0].values.p.source = src.sha256;
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes("role_name_invalid"));
});

test("checkDecision: host must be on role allow list (exact match)", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    resource_url: "https://evil-example.com/v1/x",
  });
  d.reasons[0].values.p.source = src.sha256;
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes("host_not_allowed"));
});

test("checkDecision: resource_url with userinfo fails", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    resource_url: "https://user:pass@api.weather.example/v1/forecast",
  });
  d.reasons[0].values.p.source = src.sha256;
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes("resource_url_userinfo"));
});

test("fillDecision: extra written number outside holes fails", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "price is 0.50 and {p} (/price_atomic)",
        values: {
          p: { source: src.sha256, pointer: "/price_atomic", unit: "usd_atomic" },
        },
      },
    ],
  });
  const r = fillDecision({ decision: parseDecision(d).decision, sources: [src], quote402: baseQuote402() });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes("extra_number_in_text"));
});

test("fillDecision: five and 五 without holes fail after fill", () => {
  for (const word of ["five", "五"]) {
    const body = {};
    const src = sourceBytes(body);
    const d = minimalDecision({
      reasons: [{ text: `paused ${word}`, values: {} }],
    });
    const parsed = parseDecision(d);
    assert.equal(parsed.ok, true);
    const r = fillDecision({
      decision: parsed.decision,
      sources: [src],
      quote402: baseQuote402(),
    });
    assert.equal(r.ok, false);
    assert.ok(r.reasons.includes("extra_number_in_text"));
  }
});

test("fillDecision: 一時停止 does not fail for missing numeric holes", () => {
  const src = sourceBytes({});
  const d = minimalDecision({
    reasons: [{ text: "一時停止", values: {} }],
  });
  const parsed = parseDecision(d);
  const r = fillDecision({
    decision: parsed.decision,
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, true);
});

test("checkDecision: calendar_date split with three count holes fails", () => {
  const body = { y: 2026, m: 12, d: 31 };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "expires {y}-{m}-{d} (/y)",
        values: {
          y: { source: src.sha256, pointer: "/y", unit: "count" },
          m: { source: src.sha256, pointer: "/m", unit: "count" },
          d: { source: src.sha256, pointer: "/d", unit: "count" },
        },
      },
    ],
  });
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes("hole_gap_dash_slash"));
});

test("checkDecision: pointer not in text fails for delivery_rate swap", () => {
  const body = { delivery_rate: "20000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "price {p}",
        values: {
          p: { source: src.sha256, pointer: "/delivery_rate", unit: "usd_atomic" },
        },
      },
    ],
  });
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
});

test("checkDecision: sku partial usd_atomic does not read 0.50 from 10050", () => {
  const body = { sku: "10050", price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "sku {s} (/sku)",
        values: {
          s: { source: src.sha256, pointer: "/sku", unit: "usd_atomic" },
        },
      },
    ],
  });
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, true);
  assert.match(r.decision.reasons[0].filled_text, /0\.010050/);
});

test("checkDecision: ratio 2/3 accepts 67% only", () => {
  const body = { a: 2, b: 3 };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "share {r} (/a) (/b)",
        values: {
          r: {
            source: src.sha256,
            pointer: "/a",
            unit: "ratio_0_1",
            op: { kind: "ratio", numerator: "/a", denominator: "/b" },
          },
        },
      },
    ],
  });
  const ok = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(ok.ok, true);
  assert.ok(ok.decision.reasons[0].filled_text.includes("67%"));
});

test("checkDecision: ratio display would be 66% if computed wrong", () => {
  const body = { a: 2, b: 3 };
  const src = sourceBytes(body);
  const spec = {
    source: src.sha256,
    pointer: "/a",
    unit: "ratio_0_1",
    op: { kind: "ratio", numerator: "/a", denominator: "/b" },
  };
  const display = __testOnlyRoundTripDisplay(body, spec);
  assert.equal(display?.display, "67%");
});

test("checkDecision: hole gap with only dashes fails", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "{a}-{b} (/price_atomic)",
        values: {
          a: { source: src.sha256, pointer: "/price_atomic", unit: "usd_atomic" },
          b: { source: src.sha256, pointer: "/price_atomic", unit: "usd_atomic" },
        },
      },
    ],
  });
  const r = fillDecision({
    decision: parseDecision(d).decision,
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes("hole_gap_dash_slash"));
});

test("fillDecision: quote url matches normalizeFindBuySource", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision();
  d.reasons[0].values.p.source = src.sha256;
  const r = fillDecision({
    decision: parseDecision(d).decision,
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, true);
  assert.equal(r.decision.quote.url, "https://api.weather.example/v1/forecast");
});

test("property: 1000 random usd_atomic values round-trip within atomic units", () => {
  for (let i = 0; i < 1000; i++) {
    const atomic = BigInt(1 + Math.floor(Math.random() * 10_000_000));
    const body = { price_atomic: atomic.toString() };
    const spec = { source: "x", pointer: "/price_atomic", unit: "usd_atomic" };
    const display = __testOnlyRoundTripDisplay(body, spec);
    assert.ok(display);
    const back = __testOnlyParseUsdAtomicDisplay(display.display);
    assert.equal(back, atomic);
  }
});

test("property: hole gap matching filled display still fails", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "about 0.010000 and {p} (/price_atomic)",
        values: { p: { source: src.sha256, pointer: "/price_atomic", unit: "usd_atomic" } },
      },
    ],
  });
  const r = fillDecision({
    decision: parseDecision(d).decision,
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
});

test("property: safe JSON number usd_atomic round-trips", () => {
  for (let i = 0; i < 200; i++) {
    const atomic = BigInt(1 + Math.floor(Math.random() * 9_007_199_254_090_000));
    const body = { price_atomic: Number(atomic) };
    const spec = { source: "x", pointer: "/price_atomic", unit: "usd_atomic" };
    const display = __testOnlyRoundTripDisplay(body, spec);
    assert.ok(display);
    const back = __testOnlyParseUsdAtomicDisplay(display.display);
    assert.equal(back, atomic);
  }
});

test("projectPublic: output omits text pay_to query and receipt values", () => {
  const row = projectPublic({
    role: "weather",
    action: "buy",
    host: "api.weather.example?pay_to=0xabc",
    pathname: "/v1/forecast?k=secret#hunter2",
    amount_atomic: "500000",
    decision_sha256: "a".repeat(64),
    recorded_at_ms: 1,
    tx_ref: "0xabc",
    pay_to: "hunter2",
    text: "secret reason",
  });
  assert.equal(row.host, "api.weather.example");
  assert.equal(row.pathname, "/v1/forecast");
  assert.deepEqual(Object.keys(row).sort(), [
    "action",
    "amount_atomic",
    "decision_sha256",
    "host",
    "pathname",
    "recorded_at_ms",
    "role",
    "tx_ref",
  ]);
  const serialized = JSON.stringify(row);
  assert.ok(!serialized.includes("hunter2"));
  assert.ok(!serialized.includes("k=secret"));
  assert.ok(!serialized.includes("pay_to"));
  assert.ok(!serialized.includes("reasons"));
  assert.ok(!serialized.includes("text"));
  assert.ok(!serialized.includes("query"));
});

test("projectPublic: row JSON never contains decision-only fields", () => {
  const row = projectPublic({
    role: "weather",
    action: "buy",
    host: HOST,
    pathname: "/v1/forecast",
    amount_atomic: "500000",
    decision_sha256: "b".repeat(64),
    recorded_at_ms: 2,
    tx_ref: "0xdef",
  });
  const blob = JSON.stringify(row);
  assert.ok(!blob.includes("hunter2"));
  assert.ok(!blob.includes("k=secret"));
  assert.ok(!blob.includes("reasons"));
  assert.ok(!blob.includes("resource_url"));
});

test("fillDecision: honest source wins over same-sha256 lie bytes", () => {
  const honest = sourceBytes({ price_atomic: "10000" });
  const lieBytes = new TextEncoder().encode('{"price_atomic":"99999000000"}');
  const lie = { sha256: honest.sha256, bytes: lieBytes };
  const d = minimalDecision();
  d.reasons[0].values.p.source = honest.sha256;
  const r = fillDecision({
    decision: parseDecision(d).decision,
    sources: [honest, lie],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, true);
  assert.match(r.decision.reasons[0].filled_text, /0\.010000/);
});

test("fillDecision: sha256 with no matching honest blob is source_missing", () => {
  const honest = sourceBytes({ price_atomic: "10000" });
  const lieBytes = new TextEncoder().encode('{"price_atomic":"99999000000"}');
  const lie = { sha256: honest.sha256, bytes: lieBytes };
  const d = minimalDecision();
  d.reasons[0].values.p.source = honest.sha256;
  const r = fillDecision({
    decision: parseDecision(d).decision,
    sources: [lie],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.startsWith("source_missing:")));
});

test("checkDecision: unsafe JSON integer literal in source bytes fails", () => {
  const src = sourceBytesRaw('{"price_atomic":9007199254740993}');
  const d = minimalDecision();
  d.reasons[0].values.p.source = src.sha256;
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.startsWith("source_number_unsafe:")));
});

test("checkDecision: big integer string usd_atomic round-trips", () => {
  const body = { price_atomic: "9007199254740993" };
  const src = sourceBytes(body);
  const d = minimalDecision();
  d.reasons[0].values.p.source = src.sha256;
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, true);
  const back = __testOnlyParseUsdAtomicDisplay(
    r.decision.reasons[0].filled_text.match(/[0-9]+\.[0-9]{6}/)[0],
  );
  assert.equal(back, 9007199254740993n);
});

test("checkDecision: ratio large numerators use bigint percent", () => {
  const body = { a: "9007199254740993", b: "1" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "share {r} (/a) (/b)",
        values: {
          r: {
            source: src.sha256,
            pointer: "/a",
            unit: "ratio_0_1",
            op: { kind: "ratio", numerator: "/a", denominator: "/b" },
          },
        },
      },
    ],
  });
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, true);
  assert.ok(r.decision.reasons[0].filled_text.includes("900719925474099300%"));
});

test("checkDecision: pointer substring /price vs /price_atomic fails", () => {
  const body = { price: "1", price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "price {p} (/price_atomic)",
        values: {
          p: { source: src.sha256, pointer: "/price", unit: "usd_atomic" },
        },
      },
    ],
  });
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.startsWith("pointer_not_in_text:")));
});

test("checkDecision: ratio numerator not in text fails", () => {
  const body = { a: 1, b: 2, hidden: 2 };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "share {r} (/a)",
        values: {
          r: {
            source: src.sha256,
            pointer: "/a",
            unit: "ratio_0_1",
            op: { kind: "ratio", numerator: "/hidden", denominator: "/b" },
          },
        },
      },
    ],
  });
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.startsWith("pointer_not_in_text:")));
});

test("fillDecision: matching display digit outside hole fails", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "fee 0.010000 and price {p} (/price_atomic)",
        values: {
          p: { source: src.sha256, pointer: "/price_atomic", unit: "usd_atomic" },
        },
      },
    ],
  });
  const r = fillDecision({
    decision: parseDecision(d).decision,
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes("extra_number_in_text"));
});

test("fillDecision: twenty and 五円 and 五万 fail", () => {
  const src = sourceBytes({ price_atomic: "10000" });
  for (const text of [
    "limit twenty and {p} (/price_atomic)",
    "料金五円 {p} (/price_atomic)",
    "約五万 {p} (/price_atomic)",
  ]) {
    const d = minimalDecision({
      reasons: [{ text, values: { p: { source: src.sha256, pointer: "/price_atomic", unit: "usd_atomic" } } }],
    });
    const r = fillDecision({
      decision: parseDecision(d).decision,
      sources: [src],
      quote402: baseQuote402(),
    });
    assert.equal(r.ok, false, text);
    assert.ok(r.reasons.includes("extra_number_in_text"), text);
  }
});

test("checkDecision: Japanese date holes fail gap rule", () => {
  const body = { y: 2026, m: 12, d: 31 };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "on {y}年{m}月{d}日 (/y)",
        values: {
          y: { source: src.sha256, pointer: "/y", unit: "count" },
          m: { source: src.sha256, pointer: "/m", unit: "count" },
          d: { source: src.sha256, pointer: "/d", unit: "count" },
        },
      },
    ],
  });
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes("hole_gap_dash_slash"));
});

test("fillDecision: duplicate hole name fills both", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [{ text: "{p} and {p} (/price_atomic)", values: { p: { source: src.sha256, pointer: "/price_atomic", unit: "usd_atomic" } } }],
  });
  const r = fillDecision({
    decision: parseDecision(d).decision,
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, true);
  assert.equal(r.decision.reasons[0].filled_text, "0.010000 and 0.010000 (/price_atomic)");
});

test("parseDecision: unknown op field fails", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "x {p} (/price_atomic)",
        values: {
          p: {
            source: src.sha256,
            pointer: "/price_atomic",
            unit: "usd_atomic",
            op: { kind: "diff", minuend: "/price_atomic", subtrahend: "/price_atomic", note: "x" },
          },
        },
      },
    ],
  });
  const r = parseDecision(d);
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.includes("op_invalid")));
});

test("checkDecision: array pointer /01 does not read wrong index", () => {
  const src = sourceBytesRaw('["skip","999"]');
  const d = minimalDecision({
    reasons: [
      {
        text: "n {n} (/01)",
        values: {
          n: { source: src.sha256, pointer: "/01", unit: "count" },
        },
      },
    ],
  });
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.startsWith("value_compute_failed:")));
});

test("checkDecision: two source_missing reasons at once", () => {
  const missing = "a".repeat(64);
  const missing2 = "b".repeat(64);
  const d = minimalDecision({
    reasons: [
      {
        text: "a {p} (/price_atomic)",
        values: { p: { source: missing, pointer: "/price_atomic", unit: "usd_atomic" } },
      },
      {
        text: "b {q} (/price_atomic)",
        values: { q: { source: missing2, pointer: "/price_atomic", unit: "usd_atomic" } },
      },
    ],
  });
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.equal(r.reasons.filter((x) => x.startsWith("source_missing:")).length, 2);
});

test("checkDecision: lone surrogate in text returns decision_hash_failed", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [{ text: `x \uD800 {p} (/price_atomic)`, values: { p: { source: src.sha256, pointer: "/price_atomic", unit: "usd_atomic" } } }],
  });
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes("decision_hash_failed"));
});

test("parseDecision: __proto__ value name fails", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const raw = JSON.parse(
    `{"role":"weather","action":"buy","resource_url":"https://api.weather.example/v1/forecast","reasons":[{"text":"x {__proto__} (/price_atomic)","values":{"__proto__":{"source":"${src.sha256}","pointer":"/price_atomic","unit":"usd_atomic"}}}],"quote":{"amount_atomic":"500000","asset":"${USDC}","network":"eip155:8453","pay_to":"0x${"11".repeat(20)}","url":""}}`,
  );
  const r = parseDecision(raw);
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.includes("__proto___invalid")));
});

test("checkDecision: unrelated 1e2 in source does not fail safe integer hole", () => {
  const src = sourceBytesRaw('{"other":1e2,"price_atomic":10000}');
  const d = minimalDecision();
  d.reasons[0].values.p.source = src.sha256;
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, true);
});

test("checkDecision: stable sha256 for same filled content", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision();
  d.reasons[0].values.p.source = src.sha256;
  const a = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  const b = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.decision_sha256, b.decision_sha256);
});

test("checkDecision: unicode-escaped duplicate keys fail source_duplicate_key", () => {
  const src = sourceBytesRaw('{"price_atomic":"10000","\\u0070rice_atomic":"99999000000"}');
  const d = minimalDecision();
  d.reasons[0].values.p.source = src.sha256;
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.startsWith("source_duplicate_key:")));
});

test("checkDecision: slash-escaped duplicate keys fail", () => {
  const src = sourceBytesRaw('{"a/b":"1","a\\/b":"2"}');
  const d = minimalDecision({
    reasons: [
      {
        text: "v {p} (/a~1b)",
        values: { p: { source: "", pointer: "/a~1b", unit: "count" } },
      },
    ],
  });
  d.reasons[0].values.p.source = src.sha256;
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.startsWith("source_duplicate_key:")));
});

test("checkDecision: array element duplicate keys fail", () => {
  const src = sourceBytesRaw('[{"price_atomic":"10000","price_atomic":"99999000000"}]');
  const d = minimalDecision({
    reasons: [
      {
        text: "price {p} (/0/price_atomic)",
        values: { p: { source: "", pointer: "/0/price_atomic", unit: "usd_atomic" } },
      },
    ],
  });
  d.reasons[0].values.p.source = src.sha256;
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.startsWith("source_duplicate_key:")));
});

test("checkDecision: unsafe literals at cited pointers fail", () => {
  const cases = [
    '{"price_atomic":9007199254740993}',
    '{"price_atomic":1e2}',
    '{"price_atomic":0.5}',
    '{"price_atomic":1.0}',
    '{"\\u0070rice_atomic":1.0}',
    '{"\\u0070rice_atomic":1e2}',
  ];
  for (const json of cases) {
    const src = sourceBytesRaw(json);
    const d = minimalDecision();
    d.reasons[0].values.p.source = src.sha256;
    if (json.includes("\\u0070")) {
      d.reasons[0].values.p.pointer = "/price_atomic";
    }
    const r = checkDecision({
      decision: d,
      roleNames: ["weather"],
      allowHosts: [HOST],
      sources: [src],
      quote402: baseQuote402(),
    });
    assert.equal(r.ok, false, json);
    assert.ok(r.reasons.some((x) => x.startsWith("source_number_unsafe:")), json);
  }
});

test("checkDecision: array /1 in cited text passes for count", () => {
  const src = sourceBytesRaw('["skip","999"]');
  const d = minimalDecision({
    reasons: [
      {
        text: "n {n} (/1)",
        values: {
          n: {
            source: src.sha256,
            pointer: "/1",
            unit: "count",
          },
        },
      },
    ],
  });
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, true);
  assert.match(r.decision.reasons[0].filled_text, /999/);
});

test("fillDecision: fee digit beside cited /1 still fails", () => {
  const src = sourceBytesRaw('["skip","1"]');
  const d = minimalDecision({
    reasons: [
      {
        text: "fee 1 and {n} (/1)",
        values: {
          n: { source: src.sha256, pointer: "/1", unit: "count" },
        },
      },
    ],
  });
  const r = fillDecision({
    decision: parseDecision(d).decision,
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes("extra_number_in_text"));
});

test("parseDecision: unknown op kind does not throw", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "x {p} (/price_atomic)",
        values: {
          p: {
            source: src.sha256,
            pointer: "/price_atomic",
            unit: "usd_atomic",
            op: { kind: "nope" },
          },
        },
      },
    ],
  });
  const r = parseDecision(d);
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.includes("op_invalid")));
});

test("checkDecision: deeply nested source returns source_scan_failed", () => {
  const depth = 200;
  let json = '{"price_atomic":10000}';
  for (let i = 0; i < depth; i++) json = `{"w":${json}}`;
  const src = sourceBytesRaw(json);
  const d = minimalDecision();
  d.reasons[0].values.p.source = src.sha256;
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.startsWith("source_scan_failed:")));
});

test("checkDecision: BOM-prefixed source bytes are not parsed", () => {
  const src = sourceBytesRaw('\uFEFF{"price_atomic":"10000"}');
  const d = minimalDecision();
  d.reasons[0].values.p.source = src.sha256;
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.startsWith("source_missing:")));
  assert.ok(!r.reasons.some((x) => x.includes("99999")));
});

test("checkDecision: object at cited pointer is not scanned as number literal", () => {
  const src = sourceBytesRaw('{"note":1}');
  const d = minimalDecision({
    reasons: [
      {
        text: "n {n} (/)",
        values: {
          n: { source: "", pointer: "/", unit: "count" },
        },
      },
    ],
  });
  d.reasons[0].values.n.source = src.sha256;
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.startsWith("value_compute_failed:")));
  assert.ok(!r.reasons.some((x) => x.startsWith("source_number_unsafe:")));
});

test("parseDecision: prototype-named op kinds fail without throwing", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  for (const kind of ["__proto__", "constructor", "toString"]) {
    const d = minimalDecision({
      reasons: [
        {
          text: "x {p} (/price_atomic)",
          values: {
            p: {
              source: src.sha256,
              pointer: "/price_atomic",
              unit: "usd_atomic",
              op: { kind },
            },
          },
        },
      ],
    });
    const r = parseDecision(d);
    assert.equal(r.ok, false, kind);
    assert.ok(r.reasons.some((x) => x.includes("op_invalid")), kind);
  }
});

test("parseDecision: empty pointer is invalid", () => {
  const body = { price_atomic: "10000" };
  const src = sourceBytes(body);
  const d = minimalDecision({
    reasons: [
      {
        text: "x {p} (/price_atomic)",
        values: { p: { source: src.sha256, pointer: "", unit: "usd_atomic" } },
      },
    ],
  });
  const r = parseDecision(d);
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.includes("pointer_invalid")));
});

test("checkDecision: count op reads array length at pointer", () => {
  const src = sourceBytesRaw('["a","b","c"]');
  const d = minimalDecision({
    reasons: [
      {
        text: "n {n} (/)",
        values: {
          n: {
            source: src.sha256,
            pointer: "/0",
            unit: "count",
            op: { kind: "count", pointer: "/" },
          },
        },
      },
    ],
  });
  const r = checkDecision({
    decision: d,
    roleNames: ["weather"],
    allowHosts: [HOST],
    sources: [src],
    quote402: baseQuote402(),
  });
  assert.equal(r.ok, true);
  assert.match(r.decision.reasons[0].filled_text, /3/);
});