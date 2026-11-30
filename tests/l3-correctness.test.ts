// Run: env -u DATABASE_URL -u POSTGRES_URL npx tsx --test tests/l3-correctness.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyL3Field } from "@/lib/observatory/l3/classify";
import { checkL3Correctness, l3OffOnTwoDays } from "@/lib/observatory/l3/check";
import { l3CorrectnessEnabled, runL3CorrectnessCron } from "@/lib/observatory/l3/cron";
import type { L3FetchFn } from "@/lib/observatory/l3/types";
import { BASE_BLOCK_TIME_SCHEDULE, timestampOfBlock } from "@/lib/chain/block-clock";

const ATTEMPTED = "2026-06-15T12:34:56.000Z";
const MINUTE_START = Math.floor(Date.parse(ATTEMPTED) / 60_000) * 60;

function mockFetch(handlers: Record<string, (url: string) => unknown>): L3FetchFn {
  return async (url, init) => {
    for (const [prefix, fn] of Object.entries(handlers)) {
      if (url.startsWith(prefix) || url.includes(prefix)) {
        const body = fn(url);
        if (init?.method === "POST") {
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: body }), { status: 200 });
        }
        if (typeof body === "string") return new Response(body, { status: 200 });
        return new Response(JSON.stringify(body), { status: 200 });
      }
    }
    return new Response("not found", { status: 404 });
  };
}

const cryptoHandlers = (closeCb: number, closeKr: number) =>
  mockFetch({
    "api.exchange.coinbase.com": () => [[MINUTE_START, 1, 2, 1, closeCb, 0]],
    // 実物の形（2026-11-30 の点検で GET して確かめた）: 時刻は秒、値は文字列、キーは XXBTZUSD 等。
    "api.kraken.com": () => ({
      error: [],
      result: {
        XXBTZUSD: [
          [MINUTE_START - 60, "1", "2", "1", "1.5", "1.5", "0.1", 3],
          [MINUTE_START, "1", "2", "1", String(closeKr), String(closeKr), "0.1", 3],
        ],
        last: MINUTE_START,
      },
    }),
  });

test("crypto_price: correct within 1%", async () => {
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "BTC spot price",
      resourceUrl: "https://example.com/price/btc?vs=usd",
      bodyText: '{"price":50100}',
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    cryptoHandlers(50000, 50200),
  );
  assert.equal(r.result, "correct");
  assert.equal(r.field, "crypto_price");
  assert.equal(r.reference?.sources.length, 2);
  assert.ok(r.reference?.sources.every((s) => s.value > 0 && s.at));
});

test("crypto_price: off outside 1%", async () => {
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "ETH quote",
      resourceUrl: "https://example.com/ticker/ETH-USD",
      bodyText: '{"last":4000}',
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    mockFetch({
      "api.exchange.coinbase.com": () => [[MINUTE_START, 1, 1, 1, 3000, 0]],
      "api.kraken.com": () => ({
        error: [], result: { XETHZUSD: [[MINUTE_START, "1", "1", "1", "3000", "3000", "0", 1]], last: MINUTE_START },
      }),
    }),
  );
  assert.equal(r.result, "off");
});

test("crypto_price: boundary at 1% is correct", async () => {
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "SOL spot price quote",
      resourceUrl: "https://example.com/ticker/SOL",
      bodyText: '{"usd":101}',
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    mockFetch({
      "api.exchange.coinbase.com": () => [[MINUTE_START, 1, 1, 1, 100, 0]],
      "api.kraken.com": () => ({
        error: [], result: { XSOLZUSD: [[MINUTE_START, "1", "1", "1", "100", "100", "0", 1]], last: MINUTE_START },
      }),
    }),
  );
  assert.equal(r.result, "correct");
});

test("crypto_price: one source only -> not_checked", async () => {
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "BTC price",
      resourceUrl: "https://example.com/btc-usd",
      bodyText: '{"price":1}',
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    mockFetch({
      "api.exchange.coinbase.com": () => [[MINUTE_START, 1, 1, 1, 1, 0]],
    }),
  );
  assert.equal(r.result, "not_checked");
  assert.equal(r.reason, "sources_unavailable");
});

test("crypto_price: time skew -> not_checked", async () => {
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "BTC price",
      resourceUrl: "https://example.com/btc",
      bodyText: '{"price":100}',
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    mockFetch({
      "api.exchange.coinbase.com": () => [[MINUTE_START - 3600, 1, 1, 1, 100, 0]],
      "api.kraken.com": () => ({
        error: [],
        result: { XXBTZUSD: [[MINUTE_START - 3600, "1", "1", "1", "100", "100", "0", 1]], last: MINUTE_START - 3600 },
      }),
    }),
  );
  assert.equal(r.result, "not_checked");
  // 応答の分の足が無ければ使わない（別の分の足で代用しない）。
});

test("body not json -> not_checked", async () => {
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "BTC price",
      resourceUrl: "https://example.com/btc",
      bodyText: "not-json",
      bodyIncomplete: false,
      requestText: null,
      contentType: "text/plain",
    },
    cryptoHandlers(1, 1),
  );
  assert.equal(r.result, "not_checked");
});

test("body incomplete -> not_checked", async () => {
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "BTC price",
      resourceUrl: "https://example.com/btc",
      bodyText: '{"price":',
      bodyIncomplete: true,
      requestText: null,
      contentType: "application/json",
    },
    cryptoHandlers(1, 1),
  );
  assert.equal(r.result, "not_checked");
  assert.equal(r.reason, "body_incomplete");
});

test("classify: weather listing is not crypto_price", () => {
  const c = classifyL3Field({
    description: "weather forecast",
    resourceUrl: "https://example.com/weather/tokyo",
    bodyText: '{"temperature":22}',
    requestText: null,
  });
  assert.equal(c, null);
});

// Base のブロックの時刻はリポの正典の BASE_BLOCK_TIME_SCHEDULE で真似る（2 秒 → 0.2 秒の切り替えを含む）。
function rpcFetch(
  blocks: { n: number; gwei: number; ts: number }[],
  balance?: string,
  opts?: { blocksBroken?: boolean; skewSeconds?: number },
) {
  const gwei = blocks[0]!.gwei;
  return (async (url, init) => {
    if (!url.includes("mainnet.base.org") || init?.method !== "POST") {
      return new Response("not found", { status: 404 });
    }
    const body = JSON.parse(String(init?.body));
    if (body.method === "eth_getBlockByNumber") {
      if (opts?.blocksBroken) {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000 } }), { status: 200 });
      }
      const n = Number.parseInt(body.params[0], 16);
      const ts = timestampOfBlock(BASE_BLOCK_TIME_SCHEDULE, BigInt(n)) + (opts?.skewSeconds ?? 0);
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            number: `0x${n.toString(16)}`,
            timestamp: `0x${ts.toString(16)}`,
            baseFeePerGas: `0x${BigInt(Math.round(gwei * 1e9)).toString(16)}`,
          },
        }),
        { status: 200 },
      );
    }
    if (body.method === "eth_getBalance" && balance) {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: balance }), { status: 200 });
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000 } }), { status: 200 });
  }) as L3FetchFn;
}

test("base_gas: correct within tolerance", async () => {
  const ts = Math.floor(Date.parse(ATTEMPTED) / 1000);
  const center = 50_000_000;
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "Base gas gwei",
      resourceUrl: "https://example.com/gas/base",
      bodyText: '{"gwei":0.05}',
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    rpcFetch(
      [
        { n: center - 15, gwei: 0.05, ts: ts - 30 },
        { n: center, gwei: 0.05, ts },
        { n: center + 15, gwei: 0.05, ts: ts + 30 },
        { n: center + 99, gwei: 0.05, ts },
      ],
    ),
  );
  assert.equal(r.field, "base_gas");
  assert.equal(r.result, "correct");
});

test("base_gas: off when far from reference", async () => {
  const ts = Math.floor(Date.parse(ATTEMPTED) / 1000);
  const center = 50_000_000;
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "base fee gwei",
      resourceUrl: "https://example.com/base/gas",
      bodyText: '{"gwei":1}',
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    rpcFetch([
      { n: center - 15, gwei: 0.05, ts: ts - 30 },
      { n: center, gwei: 0.05, ts },
      { n: center + 15, gwei: 0.05, ts: ts + 30 },
      { n: center + 99, gwei: 0.05, ts },
    ]),
  );
  assert.equal(r.result, "off");
});

test("base_balance: exact match", async () => {
  const addr = "0x1111111111111111111111111111111111111111";
  const wei = BigInt("1000000000000000000");
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "Base wallet balance",
      resourceUrl: `https://example.com/base/balance/${addr}`,
      bodyText: `{"balance_eth":1,"address":"${addr}"}`,
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    rpcFetch([{ n: 1, gwei: 1, ts: 1 }], `0x${wei.toString(16)}`),
  );
  assert.equal(r.field, "base_balance");
  assert.equal(r.result, "correct");
});

test("fx_rate: correct with ECB mock", async () => {
  const xml = `<?xml version="1.0"?><gesmes:Envelope><Cube><Cube time="2026-06-15">
    <Cube currency="USD" rate="1.10"/><Cube currency="GBP" rate="0.85"/></Cube></Cube></gesmes:Envelope>`;
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "EUR/USD fx rate",
      resourceUrl: "https://example.com/fx?from=EUR&to=USD",
      bodyText: '{"rate":1.1}',
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    mockFetch({
      "ecb.europa.eu": () => xml,
    }),
  );
  assert.equal(r.field, "fx_rate");
  assert.equal(r.result, "correct");
  assert.equal(r.reference?.sources.length, 1);
});

test("L3 cron disabled without env", async () => {
  const prev = process.env.L3_CORRECTNESS_ENABLED;
  delete process.env.L3_CORRECTNESS_ENABLED;
  assert.equal(l3CorrectnessEnabled(), false);
  const r = await runL3CorrectnessCron();
  assert.equal(r.disabled, true);
  assert.equal(r.processed, 0);
  if (prev) process.env.L3_CORRECTNESS_ENABLED = prev;
});

test("decide.ts and rules.ts do not import l3", () => {
  const decide = readFileSync(join(process.cwd(), "src/lib/decision/decide.ts"), "utf8");
  const rules = readFileSync(join(process.cwd(), "src/lib/decision/rules.ts"), "utf8");
  const reason = readFileSync(join(process.cwd(), "src/lib/decision/reason-codes.ts"), "utf8");
  for (const [name, text] of [
    ["decide.ts", decide],
    ["rules.ts", rules],
    ["reason-codes.ts", reason],
  ]) {
    assert.equal(text.includes("observatory/l3"), false, `${name} must not wire l3`);
  }
});

test("l3OffOnTwoDays", () => {
  assert.equal(
    l3OffOnTwoDays([
      { result: "off", checkedAt: "2026-01-01T10:00:00.000Z" },
      { result: "off", checkedAt: "2026-01-01T12:00:00.000Z" },
    ]),
    false,
  );
  assert.equal(
    l3OffOnTwoDays([
      { result: "off", checkedAt: "2026-01-01T10:00:00.000Z" },
      { result: "off", checkedAt: "2026-01-02T10:00:00.000Z" },
    ]),
    true,
  );
});
test("units that cannot be told apart are not checked (a bare balance could be wei or ETH)", async () => {
  const addr = "0x1111111111111111111111111111111111111111";
  const wei = BigInt("1000000000000000000");
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "Base wallet balance",
      resourceUrl: `https://example.com/base/balance/${addr}`,
      bodyText: `{"balance":"1000000000000000000","address":"${addr}"}`,
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    rpcFetch([{ n: 1, gwei: 1, ts: 1 }], `0x${wei.toString(16)}`),
  );
  assert.equal(r.result, "not_checked");
  assert.equal(r.reason, "value_unreadable");
});

test("the price symbol is not read from the description (payment in USDC is not the asset)", () => {
  const c = classifyL3Field({
    description: "Spot price of any token. Pay 0.01 USDC per call.",
    resourceUrl: "https://example.com/price",
    bodyText: '{"price":50100}',
    requestText: null,
  });
  assert.equal(c, null);
});

test("two assets in the URL or body leave the symbol unknown", () => {
  const c = classifyL3Field({
    description: "price",
    resourceUrl: "https://example.com/price/btc?vs=eth",
    bodyText: '{"price":20}',
    requestText: null,
  });
  assert.equal(c, null);
});

test("a BTC-USDC pair reads BTC", () => {
  const c = classifyL3Field({
    description: "spot price",
    resourceUrl: "https://example.com/ticker/BTC-USDC",
    bodyText: '{"last":50100}',
    requestText: null,
  });
  assert.equal(c?.field, "crypto_price");
  assert.equal((c as { symbol?: string }).symbol, "BTC");
});

test("gas and balances of other chains are not compared with Base", () => {
  assert.equal(
    classifyL3Field({
      description: "Ethereum base fee in gwei",
      resourceUrl: "https://example.com/eth/gas",
      bodyText: '{"gwei":12}',
      requestText: null,
    }),
    null,
  );
  assert.equal(
    classifyL3Field({
      description: "wallet balance",
      resourceUrl: "https://example.com/balance/0x1111111111111111111111111111111111111111",
      bodyText: '{"balance_eth":1}',
      requestText: null,
    }),
    null,
  );
});

test("a correct BTC price quoted in EUR is not checked, not off", async () => {
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "BTC spot price",
      resourceUrl: "https://example.com/price/btc?vs=EUR",
      bodyText: '{"price":46000,"currency":"EUR"}',
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    cryptoHandlers(50000, 50000),
  );
  assert.equal(r.result, "not_checked");
});

test("the balance address is read from the URL and body, not from the description", () => {
  const c = classifyL3Field({
    description: "Base wallet balance. Pay to 0x1111111111111111111111111111111111111111",
    resourceUrl: "https://example.com/base/balance/0x2222222222222222222222222222222222222222",
    bodyText: '{"balance_eth":1}',
    requestText: null,
  });
  assert.equal((c as { address?: string } | null)?.address, "0x2222222222222222222222222222222222222222");
  assert.equal(
    classifyL3Field({
      description: "Base token balance",
      resourceUrl: "https://example.com/balance/0x2222222222222222222222222222222222222222",
      bodyText: '{"balance_eth":1,"token":"0x3333333333333333333333333333333333333333"}',
      requestText: null,
    }),
    null,
  );
});

test("gas is not checked when the blocks cannot be read", async () => {
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "Base gas gwei",
      resourceUrl: "https://example.com/gas/base",
      bodyText: '{"gwei":0.05}',
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    rpcFetch([{ n: 1, gwei: 0.05, ts: 0 }], undefined, { blocksBroken: true }),
  );
  assert.equal(r.result, "not_checked");
});

test("the stored source time is the block time and sits next to the response time", async () => {
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "Base gas gwei",
      resourceUrl: "https://example.com/gas/base",
      bodyText: '{"gwei":0.05}',
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    rpcFetch([{ n: 1, gwei: 0.05, ts: 0 }]),
  );
  assert.equal(r.result, "correct");
  for (const s of r.reference!.sources) assert.ok(Math.abs(Date.parse(s.at) - Date.parse(ATTEMPTED)) <= 32_000, s.at);
});

test("an FX pair named only in the description is not checked", () => {
  assert.equal(
    classifyL3Field({
      description: "EUR/USD and other fx rates",
      resourceUrl: "https://example.com/fx",
      bodyText: '{"rate":0.9}',
      requestText: null,
    }),
    null,
  );
});

test("a balance read at a block far from the response time is not checked", async () => {
  const addr = "0x1111111111111111111111111111111111111111";
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "Base wallet balance",
      resourceUrl: `https://example.com/base/balance/${addr}`,
      bodyText: '{"balance_eth":1}',
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    rpcFetch([{ n: 1, gwei: 1, ts: 0 }], `0x${(BigInt("2000000000000000000")).toString(16)}`, { skewSeconds: 3 * 3600 }),
  );
  assert.equal(r.result, "not_checked");
  assert.equal(r.reason, "time_skew");
});

test("ECB rates are units per EUR, so EUR to USD is the USD rate and USD to GBP is GBP over USD", async () => {
  const { ecbFxRate } = await import("@/lib/observatory/l3/sources");
  const xml = `<Cube><Cube time="2026-06-15"><Cube currency="USD" rate="1.10"/><Cube currency="GBP" rate="0.88"/></Cube></Cube>`;
  const f = (async () => new Response(xml, { status: 200 })) as L3FetchFn;
  assert.equal((await ecbFxRate("EUR", "USD", ATTEMPTED, f))!.value, 1.1);
  assert.ok(Math.abs((await ecbFxRate("USD", "EUR", ATTEMPTED, f))!.value - 1 / 1.1) < 1e-12);
  assert.ok(Math.abs((await ecbFxRate("USD", "GBP", ATTEMPTED, f))!.value - 0.88 / 1.1) < 1e-12);
});

test("a chain named in the query or body other than Base is not compared with Base", () => {
  for (const url of [
    "https://example.com/base/gas?chain=ethereum",
    "https://example.com/base/gas?network=eip155:42161",
  ]) {
    assert.equal(classifyL3Field({ description: "Base gas gwei", resourceUrl: url, bodyText: '{"gwei":1}', requestText: null }), null, url);
  }
  assert.equal(
    classifyL3Field({
      description: "Base wallet balance",
      resourceUrl: "https://example.com/balance/0x2222222222222222222222222222222222222222?chain=polygon",
      bodyText: '{"balance_eth":1}',
      requestText: null,
    }),
    null,
  );
  assert.equal(
    classifyL3Field({ description: "Base gas gwei", resourceUrl: "https://example.com/gas?chain=base", bodyText: '{"gwei":1}', requestText: null })?.field,
    "base_gas",
  );
});

test("a fiat currency anywhere in the query, such as pair=ETH-EUR, keeps the price unchecked", () => {
  assert.equal(
    classifyL3Field({ description: "spot price", resourceUrl: "https://example.com/price?pair=ETH-EUR", bodyText: '{"price":3000}', requestText: null }),
    null,
  );
});

test("a token named in the query keeps a balance unchecked", () => {
  assert.equal(
    classifyL3Field({
      description: "Base wallet balance",
      resourceUrl: "https://example.com/balance/0x2222222222222222222222222222222222222222?token=USDC",
      bodyText: '{"balance_eth":1}',
      requestText: null,
    }),
    null,
  );
});

test("Base must be named in the URL or body, and another chain anywhere in them stops the check", () => {
  const gas = (url: string, body = '{"gwei":1}', description = "Base gas gwei") =>
    classifyL3Field({ description, resourceUrl: url, bodyText: body, requestText: null })?.field ?? null;
  assert.equal(gas("https://example.com/v1/ethereum/gas"), null, "chain in the path");
  assert.equal(gas("https://example.com/gas", '{"gwei":1,"network":{"name":"arbitrum"}}'), null, "chain object in the body");
  assert.equal(gas("https://example.com/gas"), null, "Base only in the description");
  assert.equal(gas("https://example.com/base/gas"), "base_gas");
  assert.equal(gas("https://example.com/gas?chainId=8453"), "base_gas");
  assert.equal(
    classifyL3Field({
      description: "Base wallet balance",
      resourceUrl: "https://example.com/polygon/balance/0x2222222222222222222222222222222222222222",
      bodyText: '{"balance_eth":1}',
      requestText: null,
    }),
    null,
  );
});

test("token prices, crypto quoted pairs and chain names are not read as a major asset in USD", async () => {
  const eth = mockFetch({
    "api.exchange.coinbase.com": () => [[MINUTE_START, 1, 1, 1, 3500, 0]],
    "api.kraken.com": () => ({ error: [], result: { XETHZUSD: [[MINUTE_START, "1", "1", "1", "3500", "3500", "0", 1]], last: MINUTE_START } }),
  });
  const cases = [
    { url: "https://seller.example/api/token/price?symbol=PEPE&chain=eth&vs=usd", body: '{"symbol":"PEPE","price":0.0000123}' },
    { url: "https://seller.example/api/token/price?network=eth&address=0x6982508145454ce325ddbe47a25d4ec3d2311933&vs=usd", body: '{"price":0.0000123}' },
    { url: "https://seller.example/v1/sol/token/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/price?vs=usd", body: '{"price":0.92}' },
    { url: "https://seller.example/price", body: '{"pair":"PEPE-ETH","price":3.5e-9}' },
  ];
  for (const c of cases) {
    const r = await checkL3Correctness(
      { attemptedAt: ATTEMPTED, description: "token price", resourceUrl: c.url, bodyText: c.body, bodyIncomplete: false, requestText: null, contentType: "application/json" },
      eth,
    );
    assert.equal(r.result, "not_checked", c.url);
  }
});

test("a price with no USD evidence in the URL or body is not checked", () => {
  assert.equal(
    classifyL3Field({ description: "BTC price in USD", resourceUrl: "https://example.com/price/btc", bodyText: '{"price":50100}', requestText: null }),
    null,
  );
  assert.equal(
    classifyL3Field({ description: "price", resourceUrl: "https://example.com/price/btc", bodyText: '{"usd":50100}', requestText: null })?.field,
    "crypto_price",
  );
});

test("a balance truncated at the printed digit is correct", async () => {
  const addr = "0x1111111111111111111111111111111111111111";
  const r = await checkL3Correctness(
    {
      attemptedAt: ATTEMPTED,
      description: "wallet balance",
      resourceUrl: `https://example.com/base/balance/${addr}`,
      bodyText: '{"chain":"base","balance_eth":"1.2345"}',
      bodyIncomplete: false,
      requestText: null,
      contentType: "application/json",
    },
    rpcFetch([{ n: 1, gwei: 1, ts: 0 }], `0x${BigInt("1234590000000000000").toString(16)}`),
  );
  assert.equal(r.result, "correct");
});

test("a value for a past date, a candle interval or a past block is not compared with the response time", () => {
  const cases: [string, string][] = [
    ["https://seller.example/price/ETH-USD?date=2024-01-01", '{"symbol":"ETH","date":"2024-01-01","price":2352.1}'],
    ["https://seller.example/ohlc/ETH-USD?interval=1d", '{"symbol":"ETH-USD","open":3300,"high":3550,"low":3280,"close":3400}'],
    ["https://seller.example/base/balance/0x1111111111111111111111111111111111111111?block=20000000", '{"chain":"base","block":20000000,"balance_eth":"0.5"}'],
  ];
  for (const [url, body] of cases) {
    assert.equal(classifyL3Field({ description: "price", resourceUrl: url, bodyText: body, requestText: null }), null, url);
  }
  assert.equal(
    classifyL3Field({ description: "fx", resourceUrl: "https://example.com/fx?from=EUR&to=USD", bodyText: '{"rate":1.1}', requestText: null })?.field,
    "fx_rate",
  );
});

test("a chain name in the path is not the asset when the body names an unknown token", () => {
  assert.equal(
    classifyL3Field({ description: "token price", resourceUrl: "https://seller.example/api/sol/price/BONK?vs=usd", bodyText: '{"symbol":"BONK","price":0.000021}', requestText: null }),
    null,
  );
});
