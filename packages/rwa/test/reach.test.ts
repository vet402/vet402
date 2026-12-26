// SPEC patch 020 (reach): any wallet gets a fast, stable, honest answer.
//
// - an address holding no canonical Stock Token gets the same stated answer every time,
//   at the cost of NVDA's receiving side only on the public RPC
// - with RWA_ALCHEMY_URL, alchemy_getAssetTransfers finds every canonical token the
//   address ever moved, so a sold-out position is in scope and the gap is dropped
// - without it, nothing changes: no alchemy_* call, the log walk, the gap stays
// - the read RPC is chosen from env at call time and its URL never leaks into an error
//
// Chain answers are scripted; response shapes follow the JSON-RPC spec and Alchemy's
// public docs for alchemy_getAssetTransfers / alchemy_getTokenBalances.
//
// Run from the repo root: npx tsx --test packages/rwa/test/reach.test.ts
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { encodeAbiParameters, encodeFunctionResult, getAddress, parseAbi } from "viem";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import { AlchemyNotConfigured, getAddressTransfers, getAssetTransfers, getTokenBalances } from "../alchemy";
import { failureAnswer } from "../answers";
import { ReconstructionTimeout, TooBusy, __resetFactsCacheForTest, cachedFactsWith } from "../cache";
import { MAX_LOG_RANGES, fetchMultiplierLogs, fetchTransfersIn } from "../chain";
import { NVDA, RWA_PUBLIC_RPC_URL, RWA_RPC_FALLBACK_URL, rwaAlchemyUrl, rwaRpcSource, rwaRpcUrl } from "../config";
import { TOPICS } from "../events";
import { MULTICALL3 } from "../feed";
import { MAX_TOKENS_ALCHEMY, MAX_TOKENS_PUBLIC, MAX_TXS_ALCHEMY, MAX_TXS_PUBLIC, NoStockTokenActivity, SCOPE_RULE_ALL, WalletTooLarge, noActivityAnswer, reconstructFacts, type RwaFacts } from "../facts";
import { CANONICAL_TOKENS, tokenByAddress } from "../registry";
import { __resetRefusedUrlsForTest, noteRefused, rpcCall } from "../rpc";
import { GET, RWA_ANSWER_CACHE_CONTROL, RWA_FACTS_CACHE_CONTROL } from "../../../src/app/api/v1/rwa/facts/[address]/route";
import { GET as PAID_GET } from "../../../src/app/api/v1/rwa/paid/facts/[address]/route";
import { LOOKALIKE_END_BY_MS } from "../../../src/lib/rwa-paid";
import { FACILITATOR_URL, PAY_TO, PERMIT2, PRICE_ATOMIC, USDG, X402_PERMIT2_PROXY, b64json, paymentRequirements } from "../x402";

const ME = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const TSLA = tokenByAddress("0x322F0929c4625eD5bAd873c95208D54E1c003b2d")!;
const HEAD = 75_000_000;
const ALCHEMY = "https://alchemy.test/v2/SECRETKEY";
const TS = 1_790_000_000;

const u256 = (n: bigint) => encodeAbiParameters([{ type: "uint256" }], [n]);
const pad = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const multicallAbi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);

type Call = { url: string; method: string; params: unknown[] };
type Chain = {
  balances?: Record<string, bigint>;
  receipts?: Record<string, object>;
  alchemy?: (params: Record<string, unknown>) => object;
  logs?: (filter: Record<string, unknown>) => object[];
  logsError?: string;
};

/** A scripted Robinhood Chain behind fetch. Records every JSON-RPC item it answers. */
function fakeChain(chain: Chain) {
  const calls: Call[] = [];
  const answer = (url: string, method: string, params: unknown[]): { result?: unknown; error?: object } => {
    calls.push({ url, method, params });
    switch (method) {
      case "eth_blockNumber":
        return { result: `0x${HEAD.toString(16)}` };
      case "eth_getBlockByNumber":
        return { result: { timestamp: `0x${TS.toString(16)}` } };
      case "eth_getTransactionCount":
        return { result: "0x3" };
      case "eth_getCode":
        return { result: "0x" };
      case "eth_getLogs":
        if (chain.logsError) return { error: { code: -32602, message: chain.logsError } };
        return { result: chain.logs ? chain.logs(params[0] as Record<string, unknown>) : [] };
      case "eth_getTransactionReceipt":
        return { result: chain.receipts?.[params[0] as string] ?? null };
      case "alchemy_getAssetTransfers":
        return { result: chain.alchemy ? chain.alchemy(params[0] as Record<string, unknown>) : { transfers: [] } };
      case "eth_call": {
        const { to, data } = params[0] as { to: string; data: string };
        if (to.toLowerCase() === MULTICALL3.toLowerCase()) {
          const result = CANONICAL_TOKENS.map((t) => ({ success: true, returnData: u256(chain.balances?.[t.token.toLowerCase()] ?? 0n) }));
          return { result: encodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", result }) };
        }
        const sel = data.slice(0, 10);
        if (sel === "0x70a08231") return { result: u256(chain.balances?.[to.toLowerCase()] ?? 0n) };
        if (sel === "0xa60bf13d") return { result: u256(10n ** 18n) };
        if (sel === "0x7706ba52") return { result: u256(0n) };
        if (sel === "0x313ce567") return { result: u256(8n) };
        if (sel === "0xfeaf968c")
          return { result: encodeAbiParameters(Array(5).fill({ type: "uint256" }), [1n, 40_000_000_000n, BigInt(TS - 60), BigInt(TS - 60), 1n]) };
        return { error: { code: 3, message: "execution reverted" } };
      }
      default:
        return { error: { code: -32601, message: `unscripted ${method}` } };
    }
  };
  const fetchImpl = (async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    const list = Array.isArray(body) ? body : [body];
    const out = list.map((b: { id: number; method: string; params: unknown[] }) => ({ jsonrpc: "2.0", id: b.id, ...answer(url, b.method, b.params) }));
    return new Response(JSON.stringify(Array.isArray(body) ? out : out[0]), { status: 200 });
  }) as unknown as typeof fetch;
  const count = (m: string) => calls.filter((c) => c.method === m).length;
  return { fetchImpl, calls, count, opts: { fetchImpl, sleep: async () => {} } };
}

function receipt(hash: string, from: string, to: string, token: string, sender: string, recipient: string, amount: bigint, block: number) {
  return {
    transactionHash: hash,
    blockNumber: `0x${block.toString(16)}`,
    from,
    to,
    logs: [{ address: token.toLowerCase(), topics: [TOPICS.transfer, pad(sender), pad(recipient)], data: u256(amount), logIndex: "0x0" }],
  };
}

const saved = { alchemy: process.env.RWA_ALCHEMY_URL, rpc: process.env.RWA_RPC_URL, key: process.env.ALCHEMY_API_KEY, usdgLane: process.env.RWA_USDG_LANE };
beforeEach(() => {
  delete process.env.RWA_ALCHEMY_URL;
  delete process.env.RWA_RPC_URL;
  delete process.env.ALCHEMY_API_KEY;
  process.env.RWA_USDG_LANE = "open";
  __resetFactsCacheForTest();
  __resetRefusedUrlsForTest();
});
afterEach(() => {
  if (saved.usdgLane === undefined) delete process.env.RWA_USDG_LANE;
  else process.env.RWA_USDG_LANE = saved.usdgLane;
  if (saved.key === undefined) delete process.env.ALCHEMY_API_KEY;
  else process.env.ALCHEMY_API_KEY = saved.key;
  if (saved.alchemy === undefined) delete process.env.RWA_ALCHEMY_URL;
  else process.env.RWA_ALCHEMY_URL = saved.alchemy;
  if (saved.rpc === undefined) delete process.env.RWA_RPC_URL;
  else process.env.RWA_RPC_URL = saved.rpc;
});

// ---------------------------------------------------------------- RPC choice

test("the read RPC: Alchemy, else RWA_RPC_URL, else the public RPC; anything not https is ignored", () => {
  assert.equal(rwaRpcUrl({}), RWA_PUBLIC_RPC_URL);
  assert.equal(rwaRpcSource({}), "public");
  assert.equal(rwaRpcUrl({ RWA_RPC_URL: "https://rpc.example/abc" }), "https://rpc.example/abc");
  assert.equal(rwaRpcSource({ RWA_RPC_URL: "https://rpc.example/abc" }), "custom");
  assert.equal(rwaRpcUrl({ RWA_RPC_URL: "https://rpc.example/abc", RWA_ALCHEMY_URL: ALCHEMY }), ALCHEMY);
  assert.equal(rwaRpcSource({ RWA_ALCHEMY_URL: ALCHEMY }), "alchemy");
  for (const bad of ["", "  ", "http://plain.example", "rpc.example", "https://has space"]) {
    assert.equal(rwaRpcUrl({ RWA_RPC_URL: bad, RWA_ALCHEMY_URL: bad }), RWA_PUBLIC_RPC_URL, JSON.stringify(bad));
    assert.equal(rwaAlchemyUrl({ RWA_ALCHEMY_URL: bad }), null);
  }
});

test("every read goes to the env RPC, chosen at call time; head reads may still fall back to the public backup", async () => {
  const seen: string[] = [];
  const fetchImpl = (async (url: string, init: { body: string }) => {
    seen.push(url);
    const b = JSON.parse(init.body);
    if (seen.length === 1 && b.method === "eth_blockNumber") return new Response("busy", { status: 503 });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: b.id, result: "0x1" }), { status: 200 });
  }) as unknown as typeof fetch;
  await rpcCall("eth_getTransactionReceipt", ["0x0"], { fetchImpl, sleep: async () => {} });
  assert.deepEqual(seen, [RWA_PUBLIC_RPC_URL]);

  process.env.RWA_RPC_URL = "https://rpc.example/key";
  seen.length = 0;
  await rpcCall("eth_blockNumber", [], { fetchImpl, retries: 0, sleep: async () => {} });
  assert.deepEqual(seen, ["https://rpc.example/key", RWA_RPC_FALLBACK_URL]);

  process.env.RWA_ALCHEMY_URL = ALCHEMY;
  seen.length = 0;
  await rpcCall("eth_call", [{}, "latest"], { fetchImpl, sleep: async () => {} });
  assert.deepEqual(seen, [ALCHEMY]);
});

test("a transport error never carries the RPC URL (it may hold a key)", async () => {
  const fetchImpl = (async (url: string) => {
    throw new TypeError(`Failed to parse URL from ${url}`);
  }) as unknown as typeof fetch;
  await assert.rejects(
    rpcCall("eth_call", [], { fetchImpl, urls: [ALCHEMY], retries: 1, sleep: async () => {} }),
    (e: unknown) => e instanceof Error && !e.message.includes("SECRETKEY") && /transport TypeError/.test(e.message),
  );
});

test("a provider that allows only a few thousand blocks per log query is refused at once, not walked for minutes", async () => {
  const c = fakeChain({ logsError: "query spans 10000000 blocks (0 to 9999999), but only 10000 are allowed for this request; narrow the block range" });
  await assert.rejects(fetchTransfersIn(NVDA.token, ME, HEAD, c.opts), /log span limit too small/);
  assert.ok(c.count("eth_getLogs") <= 4, `sent ${c.count("eth_getLogs")} log queries`);
  assert.ok(MAX_LOG_RANGES >= 8, "the public RPC's 10M-block ranges must still fit");
});

// ---------------------------------------------------------------- Alchemy client

test("getAssetTransfers: canonical list split per request, every page followed, documented params", async () => {
  const pages: Record<string, unknown>[] = [];
  const c = fakeChain({
    alchemy: (p) => {
      pages.push(p);
      if (pages.length === 1) return { transfers: [{ hash: "0xa", uniqueId: "0xa:log:0" }], pageKey: "next-1" };
      return { transfers: [{ hash: `0x${pages.length}`, uniqueId: `0x${pages.length}:log:0` }] };
    },
  });
  const got = await getAssetTransfers(
    { toAddress: ME.toUpperCase().replace("0X", "0x"), contractAddresses: CANONICAL_TOKENS.map((t) => t.token), toBlock: HEAD },
    { url: ALCHEMY, ...c.opts },
  );
  assert.equal(pages.length, 3, "195 contracts → 2 requests, the first with a second page");
  assert.equal(got.length, 3);
  assert.equal((pages[0].contractAddresses as string[]).length, 100);
  assert.equal((pages[2].contractAddresses as string[]).length, 95);
  assert.equal(pages[1].pageKey, "next-1");
  assert.equal(pages[0].toAddress, ME);
  assert.equal(pages[0].toBlock, `0x${HEAD.toString(16)}`);
  assert.equal(pages[0].fromBlock, "0x0");
  assert.deepEqual(pages[0].category, ["erc20"]);
  assert.equal(pages[0].excludeZeroValue, false);
  assert.equal(pages[0].maxCount, "0x3e8");
  assert.ok(c.calls.every((x) => x.url === ALCHEMY));
});

test("getAddressTransfers asks both sides and keeps each transfer once; not configured → AlchemyNotConfigured", async () => {
  const c = fakeChain({ alchemy: () => ({ transfers: [{ hash: "0xa", uniqueId: "0xa:log:0" }] }) });
  const got = await getAddressTransfers(ME, {}, { url: ALCHEMY, ...c.opts });
  assert.equal(got.length, 1);
  const sides = c.calls.map((x) => x.params[0] as Record<string, unknown>);
  assert.ok(sides.some((p) => p.fromAddress === ME) && sides.some((p) => p.toAddress === ME));
  await assert.rejects(getAssetTransfers({ toAddress: ME }), (e: unknown) => e instanceof AlchemyNotConfigured);
  await assert.rejects(getTokenBalances(ME), (e: unknown) => e instanceof AlchemyNotConfigured);
});

test("getTokenBalances parses the documented answer, an errored contract reads as null", async () => {
  const fetchImpl = (async (_url: string, init: { body: string }) => {
    const b = JSON.parse(init.body);
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: b.id,
        result: {
          address: ME,
          tokenBalances: [
            { contractAddress: TSLA.token, tokenBalance: "0x0000000000000000000000000000000000000000000000000de0b6b3a7640000", error: null },
            { contractAddress: NVDA.token, tokenBalance: null, error: "execution reverted" },
          ],
        },
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  const got = await getTokenBalances(ME, [TSLA.token, NVDA.token], { url: ALCHEMY, fetchImpl, sleep: async () => {} });
  assert.deepEqual(got, [
    { contractAddress: TSLA.token.toLowerCase(), tokenBalance: 10n ** 18n },
    { contractAddress: NVDA.token.toLowerCase(), tokenBalance: null },
  ]);
});

// ---------------------------------------------------------------- reconstruction

test("public RPC, an address holding nothing: the stated answer, NVDA's receiving side only, the same answer twice", async () => {
  const c = fakeChain({});
  const run = () => reconstructFacts(ME, { ...c.opts, alchemyUrl: null }).then(() => assert.fail("expected no activity"), (e) => e);
  const first = await run();
  assert.ok(first instanceof NoStockTokenActivity);
  assert.equal(c.count("eth_getLogs"), 8, "one side of NVDA at 10M blocks per range, not both sides");
  assert.equal(c.count("alchemy_getAssetTransfers"), 0);
  assert.deepEqual(first.answer, {
    error: "no_stock_token_activity",
    address: ME,
    chain_id: 4663,
    as_of: new Date(TS * 1000).toISOString(),
    as_of_block: HEAD,
    method_version: first.answer.method_version,
    registry_tokens: 195,
    held_tokens: 0,
    history_checked: "nvda_only",
    sent_tx_count: 3,
    is_contract: false,
    gaps: ["exited_positions_not_scanned"],
    detail:
      `Holds none of the 195 canonical Stock Tokens at block ${HEAD}. NVDA was never transferred to this address. ` +
      "Positions in the other tokens that were opened and fully closed are not scanned.",
  });
  const second = await run();
  assert.deepEqual(second.answer, first.answer);
});

test("with Alchemy, an address holding nothing: every canonical token checked, no log walk, no gap", async () => {
  const c = fakeChain({});
  const e = await reconstructFacts(ME, { ...c.opts, alchemyUrl: ALCHEMY }).catch((x) => x);
  assert.ok(e instanceof NoStockTokenActivity);
  assert.equal(e.answer.history_checked, "every_canonical_token");
  assert.deepEqual(e.answer.gaps, []);
  assert.equal(c.count("eth_getLogs"), 0);
  assert.equal(c.count("alchemy_getAssetTransfers"), 2, "2 sides, every ERC-20, one read shared with the look-alike search");
  assert.ok(c.calls.filter((x) => x.method === "alchemy_getAssetTransfers").every((x) => x.url === ALCHEMY));
});

test("with Alchemy, a position opened and fully closed is found and replayed; the exited gap is dropped", async () => {
  const tsla = TSLA.token.toLowerCase();
  const c = fakeChain({
    alchemy: (p) => {
      const inChunk = !p.contractAddresses || (p.contractAddresses as string[]).includes(tsla);
      if (!inChunk) return { transfers: [] };
      const t = (hash: string, from: string, to: string) => ({
        blockNum: "0x10",
        uniqueId: `${hash}:log:0`,
        hash,
        from,
        to,
        value: 5,
        asset: "TSLA",
        category: "erc20",
        rawContract: { value: "0x4563918244f40000", address: tsla, decimal: "0x12" },
      });
      return { transfers: p.toAddress ? [t("0x" + "a".repeat(64), OTHER, ME)] : [t("0x" + "b".repeat(64), ME, OTHER)] };
    },
    receipts: {
      ["0x" + "a".repeat(64)]: receipt("0x" + "a".repeat(64), OTHER, tsla, tsla, OTHER, ME, 5n * 10n ** 18n, 16),
      ["0x" + "b".repeat(64)]: receipt("0x" + "b".repeat(64), ME, tsla, tsla, ME, OTHER, 5n * 10n ** 18n, 17),
    },
  });
  const f: RwaFacts = await reconstructFacts(ME, { ...c.opts, alchemyUrl: ALCHEMY });
  assert.deepEqual(f.scope.scanned, ["TSLA"]);
  assert.equal(f.scope.rule, SCOPE_RULE_ALL);
  assert.ok(!f.gaps.includes("exited_positions_not_scanned"), f.gaps.join(","));
  assert.equal(f.tokens.length, 1);
  assert.equal(f.tokens[0].raw, "0");
  assert.equal(f.tokens[0].replayed_raw, "0");
  assert.equal(f.events_summary.transfer, 2);
  assert.equal(c.count("eth_getLogs"), 0, "NVDA is not walked when Alchemy has answered for every token");
});

test("without Alchemy nothing changes: no alchemy_* call, NVDA walked both sides, the exited gap stays", async () => {
  const nvda = NVDA.token.toLowerCase();
  const hash = "0x" + "c".repeat(64);
  const c = fakeChain({
    balances: { [nvda]: 2n * 10n ** 18n },
    logs: (f) => ((f.topics as (string | null)[])[2] === pad(ME) && f.fromBlock === "0x0" ? [{ transactionHash: hash, blockNumber: "0x10", logIndex: "0x0", topics: [], data: "0x", address: nvda }] : []),
    receipts: { [hash]: receipt(hash, OTHER, nvda, nvda, OTHER, ME, 2n * 10n ** 18n, 16) },
  });
  const f = await reconstructFacts(ME, c.opts);
  assert.equal(c.count("alchemy_getAssetTransfers"), 0);
  const nvdaLogs = c.calls.filter((x) => x.method === "eth_getLogs" && (x.params[0] as { address?: string }).address === nvda).length;
  assert.equal(nvdaLogs, 16, "both sides of NVDA, 8 ranges each (the look-alike search reads its own recent window)");
  assert.ok(f.gaps.includes("exited_positions_not_scanned"));
  assert.notEqual(f.scope.rule, SCOPE_RULE_ALL);
  assert.deepEqual(f.scope.scanned, ["NVDA"]);
  assert.equal(f.tokens[0].replayed_raw, f.tokens[0].raw);
});

test("RWA_ALCHEMY_URL in env is picked up by the default path (the one the paid lane uses)", async () => {
  process.env.RWA_ALCHEMY_URL = ALCHEMY;
  const c = fakeChain({});
  const e = await reconstructFacts(ME, c.opts).catch((x) => x);
  assert.ok(e instanceof NoStockTokenActivity);
  assert.equal(e.answer.history_checked, "every_canonical_token");
  assert.ok(c.calls.length > 0 && c.calls.every((x) => x.url === ALCHEMY), "no read may go to the public RPC");
});

test("Alchemy failing falls back to the log walk, and the record says so with the gap", async () => {
  const c = fakeChain({ alchemy: () => ({ nope: true }) });
  const e = await reconstructFacts(ME, { ...c.opts, alchemyUrl: ALCHEMY }).catch((x) => x);
  assert.ok(e instanceof NoStockTokenActivity);
  assert.equal(e.answer.history_checked, "nvda_only");
  // M2 (2026-09-30 audit): the answer names the fallback, not only the narrower scope.
  assert.deepEqual(e.answer.gaps, ["exited_positions_not_scanned", "alchemy_unavailable"]);
  assert.match(e.answer.detail, /The Alchemy read was not available, so only this narrower check ran\.$/);
});

// ---------------------------------------------------------------- the free route

const route = (address: string) =>
  GET(new NextRequest(`http://localhost/api/v1/rwa/facts/${address}`, { headers: { "x-forwarded-for": "203.0.113.9" } }), {
    params: Promise.resolve({ address }),
  });

test("free route, empty wallet: 404 with the stated answer, cacheable, identical on the second call", async () => {
  const answer = noActivityAnswer({ address: ME, block: HEAD, blockTimestamp: TS, historyChecked: "nvda_only", sentTxCount: 0, isContract: false });
  await cachedFactsWith(ME, async () => {
    throw new NoStockTokenActivity(answer);
  }).catch(() => {});
  const a = await route(ME);
  const b = await route(ME);
  assert.equal(a.status, 404);
  assert.equal(b.status, 404);
  const body = await a.json();
  assert.deepEqual(body, { ...answer, address: "0x1111111111111111111111111111111111111111" });
  assert.deepEqual(await b.json(), body);
  assert.equal(a.headers.get("Cache-Control"), RWA_ANSWER_CACHE_CONTROL);
});

test("free route, no slot: 503 too_busy with the reason and Retry-After; failures each have one body", async () => {
  let release!: () => void;
  const slot = cachedFactsWith(OTHER, () => new Promise((r) => (release = () => r({} as never))));
  try {
    const res = await route(ME);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("Retry-After"), "30");
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await res.json(), failureAnswer(new TooBusy()));
  } finally {
    release();
    await slot;
  }
  assert.equal(failureAnswer(new ReconstructionTimeout()).error, "still_reading");
  const down = failureAnswer(new Error("HTTP 429"));
  assert.equal(down.error, "chain_unavailable");
  assert.equal(down.retry_after_sec, 60);
});

test("example wallets: three, EIP-55, distinct, and no note names an owner", async () => {
  const { EXAMPLE_WALLETS } = await import("../examples");
  const { getAddress } = await import("viem");
  assert.equal(EXAMPLE_WALLETS.length, 3);
  assert.equal(new Set(EXAMPLE_WALLETS.map((w) => w.address.toLowerCase())).size, 3);
  for (const w of EXAMPLE_WALLETS) {
    assert.equal(getAddress(w.address), w.address);
    assert.doesNotMatch(w.note, /\b(owner|owned|belongs|whale|fund|team|founder)\b/i);
    assert.match(w.note, /as of 2026-09-30/);
  }
});

test("public RPC, a wallet holding more tokens than one request can walk: a fast, stated 422 answer, no log walk", async () => {
  const many = Object.fromEntries(CANONICAL_TOKENS.slice(0, MAX_TOKENS_PUBLIC + 1).map((t) => [t.token.toLowerCase(), 1n]));
  const c = fakeChain({ balances: many });
  const e = await reconstructFacts(ME, { ...c.opts, alchemyUrl: null }).catch((x) => x);
  assert.ok(e instanceof WalletTooLarge);
  assert.equal(c.count("eth_getLogs"), 0);
  assert.equal(e.answer.held_tokens, MAX_TOKENS_PUBLIC + 1);
  assert.equal(e.answer.limit.kind, "tokens");
  assert.match(e.answer.detail, /It is not rebuilt\.$/);

  // cached like an answer, and the route says 422 with the holdings
  await cachedFactsWith(ME, async () => {
    throw e;
  }).catch(() => {});
  const res = await route(ME);
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error, "wallet_too_large");
  assert.deepEqual(body.held, e.answer.held);
  assert.equal(res.headers.get("Cache-Control"), RWA_ANSWER_CACHE_CONTROL);
});

test("with Alchemy, a wallet with more transactions than one request can replay: 422, no receipts fetched", async () => {
  const tsla = TSLA.token.toLowerCase();
  const c = fakeChain({
    alchemy: (p) =>
      (!p.contractAddresses || (p.contractAddresses as string[]).includes(tsla)) && p.toAddress
        ? { transfers: Array.from({ length: MAX_TXS_ALCHEMY + 1 }, (_, i) => ({ hash: `0x${i.toString(16).padStart(64, "0")}`, uniqueId: `${i}:log:0`, rawContract: { address: tsla } })) }
        : { transfers: [] },
  });
  const e = await reconstructFacts(ME, { ...c.opts, alchemyUrl: ALCHEMY }).catch((x) => x);
  assert.ok(e instanceof WalletTooLarge);
  assert.equal(e.answer.limit.kind, "transactions");
  assert.equal(c.count("eth_getTransactionReceipt"), 0);
});

// ---------------------------------------------------------------- ALCHEMY_API_KEY and a refused key

const KEY = "sk_SECRET_KEY_123";

/** The scripted chain, except that every request to Alchemy's host gets `refusal`. */
function refusingAlchemy(c: ReturnType<typeof fakeChain>, refusal: () => Response) {
  let alchemyCalls = 0;
  const fetchImpl = (async (url: string, init: { body: string }) => {
    if (url.startsWith("https://robinhood-mainnet.g.alchemy.com/")) {
      alchemyCalls++;
      return refusal();
    }
    return (c.fetchImpl as unknown as (u: string, i: { body: string }) => Promise<Response>)(url, init);
  }) as unknown as typeof fetch;
  return { opts: { fetchImpl, sleep: async () => {} }, alchemyCalls: () => alchemyCalls };
}

test("ALCHEMY_API_KEY alone: the two enhanced calls go to Alchemy's Robinhood host, every plain read stays public", async () => {
  process.env.ALCHEMY_API_KEY = KEY;
  const c = fakeChain({});
  const e = await reconstructFacts(ME, c.opts).catch((x) => x);
  assert.ok(e instanceof NoStockTokenActivity);
  assert.equal(e.answer.history_checked, "every_canonical_token");
  const alchemy = c.calls.filter((x) => x.method.startsWith("alchemy_"));
  assert.equal(alchemy.length, 2);
  assert.ok(alchemy.every((x) => x.url === `https://robinhood-mainnet.g.alchemy.com/v2/${KEY}`));
  assert.ok(c.calls.filter((x) => !x.method.startsWith("alchemy_")).every((x) => x.url === RWA_PUBLIC_RPC_URL));
  assert.ok(!JSON.stringify(e.answer).includes(KEY));
});

for (const [name, refusal] of [
  ["401", () => new Response(JSON.stringify({ error: "Must be authenticated!" }), { status: 401 })],
  ["403", () => new Response("Forbidden", { status: 403 })],
  [
    "network not enabled",
    () =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 0, error: { code: -32600, message: "ROBINHOOD_MAINNET is not enabled for this app. Visit this page to enable the network: https://dashboard.alchemy.com/apps/x/networks" } }), {
        status: 200,
      }),
  ],
] as const) {
  test(`a refused key (${name}) falls back to the public path: the record keeps the exited gap and says why, never the key`, async () => {
    process.env.ALCHEMY_API_KEY = KEY;
    const nvda = NVDA.token.toLowerCase();
    const hash = "0x" + "c".repeat(64);
    const c = fakeChain({
      balances: { [nvda]: 2n * 10n ** 18n },
      logs: (f) => ((f.topics as (string | null)[])[2] === pad(ME) && f.fromBlock === "0x0" && f.address === nvda ? [{ transactionHash: hash, blockNumber: "0x10", logIndex: "0x0", topics: [], data: "0x", address: nvda }] : []),
      receipts: { [hash]: receipt(hash, OTHER, nvda, nvda, OTHER, ME, 2n * 10n ** 18n, 16) },
    });
    const r = refusingAlchemy(c, refusal);
    const f = await reconstructFacts(ME, r.opts);
    assert.equal(r.alchemyCalls(), 1, "refused once, not retried, and the look-alike search does not ask again");
    assert.ok(f.gaps.includes("exited_positions_not_scanned"));
    assert.notEqual(f.scope.rule, SCOPE_RULE_ALL);
    assert.deepEqual(f.scope.scanned, ["NVDA"]);
    assert.ok(f.lookalikes_scope.not_scanned.some((n) => /Alchemy search failed \(alchemy_getAssetTransfers: refused/.test(n)), f.lookalikes_scope.not_scanned.join(" | "));
    assert.ok(!f.lookalikes_scope.searched.some((s) => s.source === "alchemy"));
    const text = JSON.stringify(f);
    assert.ok(!text.includes(KEY) && !text.includes("alchemy.com"), "no key and no host in the record");

    // The refusal is remembered: the next record does not ask Alchemy at all.
    __resetFactsCacheForTest();
    await reconstructFacts(ME, r.opts);
    assert.equal(r.alchemyCalls(), 1);
  });
}

// ---------------------------------------------------------------- RWA_ALCHEMY_URL refused: log reads follow the refusal

for (const status of [401, 403]) {
  test(`RWA_ALCHEMY_URL refused (${status}): the log walk and the multiplier reads move to the public RPC and stay there`, async () => {
    process.env.RWA_ALCHEMY_URL = ALCHEMY;
    const nvda = NVDA.token.toLowerCase();
    const hash = "0x" + "d".repeat(64);
    const c = fakeChain({
      balances: { [nvda]: 2n * 10n ** 18n },
      logs: (f) => ((f.topics as (string | null)[])[2] === pad(ME) && f.fromBlock === "0x0" && f.address === nvda ? [{ transactionHash: hash, blockNumber: "0x10", logIndex: "0x0", topics: [], data: "0x", address: nvda }] : []),
      receipts: { [hash]: receipt(hash, OTHER, nvda, nvda, OTHER, ME, 2n * 10n ** 18n, 16) },
    });
    let alchemyCalls = 0;
    const fetchImpl = (async (url: string, init: { body: string }) => {
      if (url.startsWith("https://alchemy.test/")) {
        alchemyCalls++;
        return new Response("Forbidden", { status });
      }
      return (c.fetchImpl as unknown as (u: string, i: { body: string }) => Promise<Response>)(url, init);
    }) as unknown as typeof fetch;
    const opts = { fetchImpl, sleep: async () => {} };

    const f = await reconstructFacts(ME, opts);
    assert.equal(alchemyCalls, 1, "refused once, then never asked again");
    assert.deepEqual(f.scope.scanned, ["NVDA"]);
    assert.equal(f.tokens[0].raw, (2n * 10n ** 18n).toString());
    assert.ok(!f.gaps.includes("corporate_actions_not_read"), f.gaps.join(","));
    const logs = c.calls.filter((x) => x.method === "eth_getLogs");
    assert.ok(logs.length > 0 && logs.every((x) => x.url === RWA_PUBLIC_RPC_URL));
    assert.ok(!JSON.stringify(f).includes("SECRETKEY"));

    // The multiplier walk on its own, while the refusal stands: straight to the public RPC.
    const before = c.calls.length;
    await fetchMultiplierLogs([{ token: nvda, from: HEAD - 5 }], HEAD, opts);
    assert.equal(alchemyCalls, 1);
    assert.ok(c.calls.slice(before).every((x) => x.url === RWA_PUBLIC_RPC_URL));
  });
}

test("RWA_ALCHEMY_URL refused in the middle of a log walk: the same walk finishes on the public RPC", async () => {
  process.env.RWA_ALCHEMY_URL = ALCHEMY;
  const nvda = NVDA.token.toLowerCase();
  const c = fakeChain({ logs: () => [{ transactionHash: "0x" + "e".repeat(64), blockNumber: "0x10", logIndex: "0x0", topics: [], data: "0x", address: nvda }] });
  let alchemyCalls = 0;
  const fetchImpl = (async (url: string, init: { body: string }) => {
    if (url.startsWith("https://alchemy.test/")) {
      alchemyCalls++;
      return new Response(JSON.stringify({ error: "Must be authenticated!" }), { status: 401 });
    }
    return (c.fetchImpl as unknown as (u: string, i: { body: string }) => Promise<Response>)(url, init);
  }) as unknown as typeof fetch;
  const logs = await fetchTransfersIn(nvda, ME, HEAD, { fetchImpl, sleep: async () => {} });
  assert.ok(logs.length > 0);
  assert.equal(alchemyCalls, 1);
  // Remembered: a later walk does not ask Alchemy.
  noteRefused(ALCHEMY);
  await fetchTransfersIn(nvda, ME, HEAD, { fetchImpl, sleep: async () => {} });
  assert.equal(alchemyCalls, 1);
});

// ---------------------------------------------------------------- the paid lane's look-alike deadline

const NO_TIME = /no time was left inside the record's deadline/;

/** A holder of NVDA with one transfer in, on the public path. */
function nvdaHolder() {
  const nvda = NVDA.token.toLowerCase();
  const hash = "0x" + "f".repeat(64);
  return fakeChain({
    balances: { [nvda]: 2n * 10n ** 18n },
    logs: (f) => ((f.topics as (string | null)[])[2] === pad(ME) && f.fromBlock === "0x0" && f.address === nvda ? [{ transactionHash: hash, blockNumber: "0x10", logIndex: "0x0", topics: [], data: "0x", address: nvda }] : []),
    receipts: { [hash]: receipt(hash, OTHER, nvda, nvda, OTHER, ME, 2n * 10n ** 18n, 16) },
  });
}

test("lookalikeEndBy: a search with no time left is cut and says so; without it the same record searches", async () => {
  const cut = await reconstructFacts(ME, { ...nvdaHolder().opts, lookalikeEndBy: Date.now() - 1 });
  assert.ok(cut.lookalikes_scope.not_scanned.some((n) => NO_TIME.test(n)), cut.lookalikes_scope.not_scanned.join(" | "));
  assert.ok(!cut.lookalikes_scope.searched.some((x) => x.source === "recent_logs"));
  assert.equal(cut.lookalikes_scope.complete, false);

  __resetFactsCacheForTest();
  const full = await reconstructFacts(ME, nvdaHolder().opts);
  assert.ok(!full.lookalikes_scope.not_scanned.some((n) => NO_TIME.test(n)), full.lookalikes_scope.not_scanned.join(" | "));
  assert.ok(full.lookalikes_scope.searched.some((x) => x.source === "recent_logs"));
  // The record itself is the same apart from the look-alike keys.
  const strip = (f: RwaFacts) => ({ ...f, lookalikes: null, lookalikes_scope: null });
  assert.deepEqual(strip(cut), strip(full));
});

// A fixed test key (well known, never funded). Only used to sign in this test.
const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

async function paymentHeader(): Promise<string> {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const m = {
    permitted: { token: USDG as `0x${string}`, amount: BigInt(PRICE_ATOMIC) },
    spender: X402_PERMIT2_PROXY as `0x${string}`,
    nonce: 777n,
    deadline: now + 120n,
    witness: { to: PAY_TO as `0x${string}`, validAfter: now - 60n },
  };
  const signature = await payer.signTypedData({
    domain: { name: "Permit2", chainId: 4663, verifyingContract: PERMIT2 },
    types: {
      PermitWitnessTransferFrom: [
        { name: "permitted", type: "TokenPermissions" },
        { name: "spender", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
        { name: "witness", type: "Witness" },
      ],
      TokenPermissions: [
        { name: "token", type: "address" },
        { name: "amount", type: "uint256" },
      ],
      Witness: [
        { name: "to", type: "address" },
        { name: "validAfter", type: "uint256" },
      ],
    },
    primaryType: "PermitWitnessTransferFrom",
    message: m,
  });
  return b64json({
    x402Version: 2,
    accepted: paymentRequirements(),
    payload: {
      signature,
      permit2Authorization: {
        permitted: { token: m.permitted.token, amount: m.permitted.amount.toString() },
        from: payer.address,
        spender: m.spender,
        nonce: m.nonce.toString(),
        deadline: m.deadline.toString(),
        witness: { to: m.witness.to, validAfter: m.witness.validAfter.toString() },
      },
    },
  });
}

test("paid lane: a slow verify leaves the look-alike search less time, so the first paid call still settles", async () => {
  const c = nvdaHolder();
  const realNow = Date.now;
  let skew = 0;
  const TX = "0x" + "ab".repeat(32);
  const f = mock.method(globalThis, "fetch", async (url: string, init: { body: string }) => {
    const u = String(url);
    if (u.startsWith(FACILITATOR_URL)) {
      const path = new URL(u).pathname;
      // The facilitator took 31 s to verify: the record starts 31 s after the request did.
      if (path === "/verify") {
        skew = LOOKALIKE_END_BY_MS + 1_000;
        return new Response(JSON.stringify({ isValid: true, payer: payer.address }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, transaction: TX, network: "eip155:4663", payer: payer.address }), { status: 200 });
    }
    return (c.fetchImpl as unknown as (u: string, i: { body: string }) => Promise<Response>)(u, init);
  });
  Date.now = () => realNow() + skew;
  try {
    const res = await PAID_GET(new NextRequest(`http://localhost/api/v1/rwa/paid/facts/${ME}`, { headers: { "PAYMENT-SIGNATURE": await paymentHeader() } }), {
      params: Promise.resolve({ address: ME }),
    });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(res.headers.get("X-Payment-Status"), "settled");
    assert.ok(body.lookalikes_scope.not_scanned.some((n: string) => NO_TIME.test(n)), body.lookalikes_scope.not_scanned.join(" | "));
    assert.equal(body.lookalikes_scope.complete, false);
  } finally {
    Date.now = realNow;
    f.mock.restore();
  }
});

// ---------------------------------------------------------------- Alchemy path: too many tokens to read

test("with Alchemy, a wallet that moved more tokens than one request can read: 422 at once, no state or receipt read", async () => {
  const many = CANONICAL_TOKENS.slice(0, MAX_TOKENS_ALCHEMY + 1).map((t) => t.token.toLowerCase());
  const c = fakeChain({
    alchemy: () => ({ transfers: many.map((token, i) => ({ hash: `0x${(i + 1).toString(16).padStart(64, "0")}`, uniqueId: `${i}:log:0`, rawContract: { address: token } })) }),
  });
  const e = await reconstructFacts(ME, { ...c.opts, alchemyUrl: ALCHEMY }).catch((x) => x);
  assert.ok(e instanceof WalletTooLarge, String(e));
  assert.deepEqual(e.answer.limit, { kind: "tokens", max: MAX_TOKENS_ALCHEMY, found: MAX_TOKENS_ALCHEMY + 1 });
  assert.match(e.answer.detail, new RegExp(`reading ${MAX_TOKENS_ALCHEMY + 1} tokens it held or moved, and one request can read ${MAX_TOKENS_ALCHEMY}\\.`));
  assert.equal(c.count("eth_getTransactionReceipt"), 0);
  assert.equal(c.count("eth_call"), 1, "only the one Multicall3 balance read");
  assert.equal(c.count("eth_getLogs"), 0);
});

test("with Alchemy, a wallet holding more tokens than one request can read: 422 from the balance read alone, no transfer read", async () => {
  // Third audit, 2026-09-30: wallets holding 192 of the 195 held the one slot about 11 s in the transfer read.
  const held = (n: number) => Object.fromEntries(CANONICAL_TOKENS.slice(0, n).map((t) => [t.token.toLowerCase(), 1n]));
  for (const n of [MAX_TOKENS_ALCHEMY + 1, 192]) {
    const c = fakeChain({ balances: held(n) });
    const e = await reconstructFacts(ME, { ...c.opts, alchemyUrl: ALCHEMY }).catch((x) => x);
    assert.ok(e instanceof WalletTooLarge, String(e));
    assert.deepEqual(e.answer.limit, { kind: "tokens", max: MAX_TOKENS_ALCHEMY, found: n });
    assert.equal(e.answer.held_tokens, n);
    assert.match(e.answer.detail, new RegExp(`^Holds ${n} of the ${CANONICAL_TOKENS.length} canonical Stock Tokens at block ${HEAD}\\. Rebuilding it means reading at least the ${n} tokens it holds, and one request can read ${MAX_TOKENS_ALCHEMY}\\. It is not rebuilt\\.$`));
    assert.equal(c.count("alchemy_getAssetTransfers"), 0, "no transfer read");
    assert.equal(c.count("eth_call"), 1, "only the one Multicall3 balance read");
    assert.equal(c.count("eth_getLogs"), 0);
    assert.equal(c.count("eth_getTransactionReceipt"), 0);
  }

  // At the budget, nothing changes: the transfer read runs and no 422 comes from the balance read.
  const c = fakeChain({ balances: held(MAX_TOKENS_ALCHEMY) });
  const r = await reconstructFacts(ME, { ...c.opts, alchemyUrl: ALCHEMY }).catch((x) => x);
  assert.ok(!(r instanceof WalletTooLarge), String(r?.answer?.detail));
  assert.equal(c.count("alchemy_getAssetTransfers"), 2, "both sides read as before");

  // The public path keeps its own, lower budget (MAX_TOKENS_PUBLIC, NVDA counted) for the same wallet.
  const p = fakeChain({ balances: held(MAX_TOKENS_ALCHEMY + 1) });
  const pe = await reconstructFacts(ME, { ...p.opts, alchemyUrl: null }).catch((x) => x);
  assert.ok(pe instanceof WalletTooLarge);
  assert.equal(pe.answer.limit.kind, "tokens");
  assert.equal(pe.answer.limit.max, MAX_TOKENS_PUBLIC);
  assert.ok(MAX_TOKENS_PUBLIC < MAX_TOKENS_ALCHEMY, "the public walk never accepts a wallet the Alchemy path refuses");
});

test("paid lane: a wallet too large to rebuild is 422 wallet_too_large charged:false, never settled, not logged as an error", async () => {
  const tooBig = new WalletTooLarge({
    error: "wallet_too_large",
    address: ME,
    chain_id: 4663,
    as_of_block: HEAD,
    method_version: "rwa-recon-0.3",
    held_tokens: 0,
    held: [],
    limit: { kind: "tokens", max: MAX_TOKENS_ALCHEMY, found: MAX_TOKENS_ALCHEMY + 1 },
    detail: "",
  });
  await cachedFactsWith(ME, async () => {
    throw tooBig;
  }).catch(() => {});
  const paths: string[] = [];
  const f = mock.method(globalThis, "fetch", async (url: string) => {
    paths.push(new URL(String(url)).pathname);
    return new Response(JSON.stringify({ isValid: true, payer: payer.address }), { status: 200 });
  });
  const errors = mock.method(console, "error", () => {});
  try {
    const res = await PAID_GET(new NextRequest(`http://localhost/api/v1/rwa/paid/facts/${ME}`, { headers: { "PAYMENT-SIGNATURE": await paymentHeader() } }), {
      params: Promise.resolve({ address: ME }),
    });
    assert.equal(res.status, 422);
    const body = await res.json();
    // The free route's body, plus charged:false.
    assert.deepEqual(body, { ...tooBig.answer, address: getAddress(ME), charged: false });
    assert.equal(res.headers.get("PAYMENT-RESPONSE"), null);
    assert.deepEqual(paths, ["/verify"], "verified, never settled");
    assert.equal(errors.mock.callCount(), 0, "not logged as a server error");
  } finally {
    errors.mock.restore();
    f.mock.restore();
  }
});

// ---------------------------------------------------------------- free route cache headers

test("free route cache: 404 and 422 go stale for 60 s at most, a 200 record keeps its day of stale-while-revalidate", async () => {
  const swr = (h: string | null) => Number(/stale-while-revalidate=(\d+)/.exec(h ?? "")?.[1]);
  const maxAge = (h: string | null) => Number(/(?:^|[ ,])max-age=(\d+)/.exec(h ?? "")?.[1]);
  assert.equal(swr(RWA_ANSWER_CACHE_CONTROL), 60);
  assert.equal(maxAge(RWA_ANSWER_CACHE_CONTROL), 60);
  assert.equal(RWA_FACTS_CACHE_CONTROL, "public, max-age=60, s-maxage=300, stale-while-revalidate=86400");

  const answer = noActivityAnswer({ address: ME, block: HEAD, blockTimestamp: TS, historyChecked: "nvda_only", sentTxCount: 0, isContract: false });
  await cachedFactsWith(ME, async () => {
    throw new NoStockTokenActivity(answer);
  }).catch(() => {});
  const empty = await route(ME);
  assert.equal(empty.status, 404);
  assert.equal(swr(empty.headers.get("Cache-Control")), 60);

  const fakeRecord = { address: OTHER, chain_id: 4663, method_version: "rwa-recon-0.3", r1_status: "partial" };
  await cachedFactsWith(OTHER, async () => fakeRecord as never);
  const ok = await route(OTHER);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("Cache-Control"), RWA_FACTS_CACHE_CONTROL);
});

// ---------------------------------------------------------------- 2026-09-30 audit round 2: huge wallets give the slot back

const BIG = "0x6aa80dbbed9ae5ab45fbf61f9644fada3b29326e";
const hashN = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

/** Alchemy pages that never end: 1,000 new transactions a page, moving NVDA (or, with `spam`, another token outside the filter). */
function endlessAlchemy(spam: boolean) {
  const nvda = NVDA.token.toLowerCase();
  let page = 0;
  return (p: Record<string, unknown>) => {
    page++;
    const canonical = !!p.contractAddresses || !spam;
    const transfers = Array.from({ length: 1000 }, (_, i) => ({
      hash: hashN(page * 1000 + i),
      uniqueId: `${hashN(page * 1000 + i)}:log:0`,
      from: p.fromAddress ?? OTHER,
      to: p.toAddress ?? OTHER,
      rawContract: { address: canonical ? nvda : "0x" + "9".repeat(40), value: "0x1" },
    }));
    return { transfers, pageKey: `k${page}` };
  };
}

test("with Alchemy, a contract with endless Stock Token transfers: 422 from the first page, no public walk", async () => {
  const c = fakeChain({ alchemy: endlessAlchemy(false) });
  const e = await reconstructFacts(BIG, { ...c.opts, alchemyUrl: ALCHEMY }).catch((x) => x);
  assert.ok(e instanceof WalletTooLarge, String(e));
  assert.deepEqual(e.answer.limit, { kind: "transactions", max: MAX_TXS_ALCHEMY, found: 1000 });
  assert.match(e.answer.detail, /replaying more than 600 transactions \(the read stopped at 1000\), and one request can replay 600\. It is not rebuilt\.$/);
  assert.equal(c.count("alchemy_getAssetTransfers"), 1, "the first page already passes 600 transactions");
  assert.equal(c.count("eth_getLogs"), 0, "no fallback to the public log walk");
  assert.equal(c.count("eth_getTransactionReceipt"), 0);
});

test("with Alchemy, endless transfers of other tokens: the canonical read stops at its first page past 600, no public walk", async () => {
  const c = fakeChain({ alchemy: endlessAlchemy(true) });
  const e = await reconstructFacts(BIG, { ...c.opts, alchemyUrl: ALCHEMY }).catch((x) => x);
  assert.ok(e instanceof WalletTooLarge, String(e));
  assert.equal(e.answer.limit.kind, "transactions");
  const canonicalPages = c.calls.filter((x) => x.method === "alchemy_getAssetTransfers" && (x.params[0] as Record<string, unknown>).contractAddresses).length;
  assert.equal(canonicalPages, 1);
  assert.equal(c.count("alchemy_getAssetTransfers"), 41, "20 pages each way of every ERC-20 (the cap as before), then one canonical page");
  assert.equal(c.count("eth_getLogs"), 0);
});

test("the huge wallet frees the one slot: the next wallet is rebuilt, not too_busy, and the second ask is answered from memory", async () => {
  const nvda = NVDA.token.toLowerCase();
  const c = fakeChain({
    alchemy: (p) => ({
      transfers: Array.from({ length: 1000 }, (_, i) => ({ hash: hashN(i + 1), uniqueId: `${i}:log:0`, rawContract: { address: p.contractAddresses ? nvda : "0x" + "9".repeat(40) } })),
      pageKey: "more",
    }),
  });
  const load = (a: string) => reconstructFacts(a, { ...c.opts, alchemyUrl: ALCHEMY });
  const first = await cachedFactsWith(BIG, load).catch((x) => x);
  assert.ok(first instanceof WalletTooLarge);
  const calls = c.calls.length;
  // The slot is free again: another wallet starts at once.
  const other = await cachedFactsWith(OTHER, async () => "rebuilt" as unknown as RwaFacts).catch((x) => x);
  assert.equal(other, "rebuilt");
  // The same huge wallet again: the remembered 422, no new read.
  const again = await cachedFactsWith(BIG, load).catch((x) => x);
  assert.ok(again instanceof WalletTooLarge);
  assert.deepEqual(again.answer, first.answer);
  assert.equal(c.calls.length, calls, "the second ask reads nothing");
  const res = await route(BIG);
  assert.equal(res.status, 422);
  assert.equal((await res.json()).limit.kind, "transactions");
});

test("with Alchemy, more than 20,000 canonical transfers inside 600 transactions: 422 transfers, stated as a lower bound", async () => {
  const nvda = NVDA.token.toLowerCase();
  let n = 0;
  const c = fakeChain({
    alchemy: (p) => ({
      transfers: Array.from({ length: 1000 }, (_, i) => ({ hash: hashN((n % 50) + 1), uniqueId: `u${n++}:${i}`, rawContract: { address: p.contractAddresses ? nvda : "0x" + "9".repeat(40) } })),
      pageKey: "more",
    }),
  });
  const e = await reconstructFacts(BIG, { ...c.opts, alchemyUrl: ALCHEMY }).catch((x) => x);
  assert.ok(e instanceof WalletTooLarge, String(e));
  assert.equal(e.answer.limit.kind, "transfers");
  assert.equal(e.answer.limit.max, 20_000);
  assert.ok(e.answer.limit.found > 20_000);
  assert.match(e.answer.detail, /more than 20000 Stock Token transfers \(the read stopped at \d+\)/);
  assert.equal(c.count("eth_getLogs"), 0);
});

test("public RPC, a contract paid NVDA in thousands of transactions: the walk stops past 600 and answers 422, no receipt read", async () => {
  const nvda = NVDA.token.toLowerCase();
  const c = fakeChain({
    // 200 NVDA transfers to BIG in every 10M-block range, each in its own transaction.
    logs: (f) =>
      f.address === nvda && (f.topics as (string | null)[])[2] === pad(BIG)
        ? Array.from({ length: 200 }, (_, i) => ({ transactionHash: hashN(Number(BigInt(f.fromBlock as string)) + i + 1), blockNumber: f.fromBlock, logIndex: "0x0", topics: [], data: "0x", address: nvda }))
        : [],
  });
  const e = await reconstructFacts(BIG, { ...c.opts, alchemyUrl: null }).catch((x) => x);
  assert.ok(e instanceof WalletTooLarge, String(e));
  assert.equal(e.answer.limit.kind, "transactions");
  assert.equal(e.answer.limit.max, MAX_TXS_PUBLIC);
  assert.ok(e.answer.limit.found > MAX_TXS_PUBLIC);
  assert.match(e.answer.detail, /replaying more than 600 transactions/);
  assert.doesNotMatch(e.answer.detail, /Alchemy/, "Alchemy was not configured, so the answer does not mention it");
  assert.equal(c.count("eth_getLogs"), 4, "one batch of four ranges was enough to pass 600");
  assert.equal(c.count("eth_getTransactionReceipt"), 0);
});

test("Alchemy failing on a huge wallet: the public walk is bounded too, and the 422 says Alchemy was not available", async () => {
  const nvda = NVDA.token.toLowerCase();
  const c = fakeChain({
    alchemy: () => ({ nope: true }),
    logs: (f) =>
      f.address === nvda && (f.topics as (string | null)[])[2] === pad(BIG)
        ? Array.from({ length: 700 }, (_, i) => ({ transactionHash: hashN(Number(BigInt(f.fromBlock as string)) + i + 1), blockNumber: f.fromBlock, logIndex: "0x0", topics: [], data: "0x", address: nvda }))
        : [],
  });
  const e = await reconstructFacts(BIG, { ...c.opts, alchemyUrl: ALCHEMY }).catch((x) => x);
  assert.ok(e instanceof WalletTooLarge, String(e));
  assert.match(e.answer.detail, /The Alchemy read was not available, so this answer comes from the public RPC path\. It is not rebuilt\.$/);
});

test("public RPC, 6 tokens held and NVDA not among them: the 422 counts the 6 held plus NVDA in words", async () => {
  const nvda = NVDA.token.toLowerCase();
  const six = CANONICAL_TOKENS.filter((t) => t.token.toLowerCase() !== nvda).slice(0, MAX_TOKENS_PUBLIC);
  const c = fakeChain({ balances: Object.fromEntries(six.map((t) => [t.token.toLowerCase(), 1n])) });
  const e = await reconstructFacts(ME, { ...c.opts, alchemyUrl: null }).catch((x) => x);
  assert.ok(e instanceof WalletTooLarge, String(e));
  assert.equal(e.answer.held_tokens, 6);
  assert.deepEqual(e.answer.limit, { kind: "tokens", max: 6, found: 7 });
  assert.match(e.answer.detail, /^Holds 6 of the 195 canonical Stock Tokens at block \d+\. Rebuilding it means walking the history of 7 tokens \(the 6 it holds, plus NVDA, which this path always walks\), and one request can walk 6\. It is not rebuilt\.$/);
  assert.equal(c.count("eth_getLogs"), 0);
});

test("Alchemy failing on a wallet with a record: the record carries alchemy_unavailable; the forced public path does not", async () => {
  const nvda = NVDA.token.toLowerCase();
  const hash = "0x" + "d".repeat(64);
  const chain = {
    balances: { [nvda]: 2n * 10n ** 18n },
    logs: (f: Record<string, unknown>) =>
      (f.topics as (string | null)[])[2] === pad(ME) && f.fromBlock === "0x0" && f.address === nvda
        ? [{ transactionHash: hash, blockNumber: "0x10", logIndex: "0x0", topics: [], data: "0x", address: nvda }]
        : [],
    receipts: { [hash]: receipt(hash, OTHER, nvda, nvda, OTHER, ME, 2n * 10n ** 18n, 16) },
  };
  const failing = fakeChain({ ...chain, alchemy: () => ({ nope: true }) });
  const f = await reconstructFacts(ME, { ...failing.opts, alchemyUrl: ALCHEMY });
  assert.ok(f.gaps.includes("alchemy_unavailable"), f.gaps.join(","));
  assert.ok(f.gaps.includes("exited_positions_not_scanned"));
  assert.notEqual(f.scope.rule, SCOPE_RULE_ALL);
  const plain = fakeChain(chain);
  const g = await reconstructFacts(ME, { ...plain.opts, alchemyUrl: null });
  assert.ok(!g.gaps.includes("alchemy_unavailable"), g.gaps.join(","));
});
