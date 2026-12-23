// A seller, a facilitator and a chain in one process, for tests of the code vet402 gives to buyers.
//
// The seller is x402HTTPResourceServer and the facilitator is ExactEvmScheme, both from the official x402 packages.
// Only the chain is simulated: it checks the EIP-712 signature and moves balances the way USDC does. A payment is
// counted by how far a balance moved. Every request to a host that is not listed here throws, so nothing leaves.
import { createServer } from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, getAddress, parseAbi, recoverTypedDataAddress, serializeSignature } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const require = createRequire(import.meta.url);
const { x402Facilitator } = require("@x402/core/facilitator");
const { x402ResourceServer, x402HTTPResourceServer } = require("@x402/core/server");
const { ExactEvmScheme: ServerScheme } = require("@x402/evm/exact/server");
const { ExactEvmScheme: FacilitatorScheme } = require("@x402/evm/exact/facilitator");
const { ExactEvmSchemeV1: FacilitatorSchemeV1 } = require("@x402/evm/exact/v1/facilitator");

export const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const NETWORK = "eip155:8453";
export const SELLER = "https://seller.example";
const RPC_HOSTS = new Set(["mainnet.base.org", "rpc.example"]);
const API_HOSTS = new Set(["vet402.com", "www.vet402.com"]);

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64");
const unb64 = (s) => JSON.parse(Buffer.from(s, "base64").toString("utf8"));
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const events = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
]);
/** The official facilitator tells a revert from a failed read by the word in the message. */
const revert = (reason) => new Error(`execution reverted: ${reason}`);
const token = parseAbi([
  "function balanceOf(address) view returns (uint256)", "function authorizationState(address, bytes32) view returns (bool)",
  "function name() view returns (string)", "function version() view returns (string)",
]);
const authTypes = {
  TransferWithAuthorization: [
    { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
  ],
};

/**
 * Where a body without an end stops by itself: a little over the largest limit a package has (100 MiB), and after a few
 * seconds. A package whose own limit is broken would otherwise fill the machine's memory, and a read loop that never
 * waits also keeps every timer from firing. Passing either limit is a failure: the world says so on the next
 * `moved()`, and the process ends with an error even when nothing asks.
 */
export const BODY_LIMIT_BYTES = 160 * 1024 * 1024;
export const BODY_LIMIT_MS = 8_000;

/** Date.now() the seller side sees. The buyer's clock can be shifted without shifting the seller's. */
const realNow = Date.now.bind(Date);
const sellerSide = new AsyncLocalStorage();

export function createOfficialWorld({ payTo = privateKeyToAccount(generatePrivateKey()).address, buyerKey = generatePrivateKey(), buyerBalance = 10_000_000n, verdict = "ALLOW", verifiedAmount = "10000" } = {}) {
  const buyer = privateKeyToAccount(buyerKey);
  const relayer = privateKeyToAccount(generatePrivateKey());
  const balances = new Map([[buyer.address, buyerBalance]]);
  const used = new Map(); // nonce -> tx
  const receipts = new Map();
  const chain = { down: false, timeShift: 0, apiShift: 0, head: 1000, calls: [] };
  const balanceOf = (a) => balances.get(getAddress(a)) ?? 0n;
  const now = () => Math.floor(realNow() / 1000) + chain.timeShift;

  async function check([from, to, value, validAfter, validBefore, nonce, v, r, s]) {
    if (BigInt(now()) <= validAfter) throw revert("FiatTokenV2: authorization is not yet valid");
    if (BigInt(now()) >= validBefore) throw revert("FiatTokenV2: authorization is expired");
    if (used.has(nonce.toLowerCase())) throw revert("FiatTokenV2: authorization is used or canceled");
    const signer = await recoverTypedDataAddress({
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC },
      types: authTypes, primaryType: "TransferWithAuthorization",
      message: { from, to, value, validAfter, validBefore, nonce },
      signature: serializeSignature({ r, s, yParity: Number(v) - 27 }),
    });
    if (getAddress(signer) !== getAddress(from)) throw revert("FiatTokenV2: invalid signature");
    if (balanceOf(from) < value) throw revert("ERC20: transfer amount exceeds balance");
  }
  const signer = {
    getAddresses: () => [relayer.address],
    getCode: async ({ address }) => (getAddress(address) === getAddress(USDC) ? "0x60" : undefined),
    verifyTypedData: async ({ address, ...rest }) => getAddress(await recoverTypedDataAddress(rest)) === getAddress(address),
    readContract: async ({ functionName, args }) => {
      if (functionName === "transferWithAuthorization") return check(args);
      if (functionName === "balanceOf") return balanceOf(args[0]);
      if (functionName === "authorizationState") return used.has(args[1].toLowerCase());
      if (functionName === "tryAggregate") {
        return args[1].map(({ callData }) => {
          const call = decodeFunctionData({ abi: token, data: callData });
          const result =
            call.functionName === "balanceOf" ? balanceOf(call.args[0])
            : call.functionName === "authorizationState" ? used.has(call.args[1].toLowerCase())
            : call.functionName === "name" ? "USD Coin" : "2";
          return { success: true, returnData: encodeFunctionResult({ abi: token, functionName: call.functionName, result }) };
        });
      }
      throw new Error(`unexpected read ${functionName}`);
    },
    writeContract: async ({ functionName, args }) => {
      if (functionName !== "transferWithAuthorization") throw new Error(`unexpected write ${functionName}`);
      await check(args);
      const [from, to, value, , , nonce] = args;
      balances.set(getAddress(from), balanceOf(from) - value);
      balances.set(getAddress(to), balanceOf(to) + value);
      const tx = `0x${createHash("sha256").update(nonce).digest("hex")}`;
      used.set(nonce.toLowerCase(), tx);
      chain.head += 1;
      const topicsOf = (eventName, a) => encodeEventTopics({ abi: events, eventName, args: a });
      const at = { address: USDC, transactionHash: tx, blockNumber: `0x${chain.head.toString(16)}`, logIndex: "0x0" };
      receipts.set(tx, {
        status: "0x1", transactionHash: tx, blockNumber: at.blockNumber,
        logs: [
          { ...at, topics: topicsOf("AuthorizationUsed", { authorizer: from, nonce }), data: "0x" },
          { ...at, topics: topicsOf("Transfer", { from, to }), data: encodeAbiParameters([{ type: "uint256" }], [value]) },
        ],
      });
      return tx;
    },
    sendTransaction: async () => { throw new Error("unexpected sendTransaction"); },
    waitForTransactionReceipt: async ({ hash }) => ({ status: "success", logs: receipts.get(hash).logs }),
  };
  const facilitator = new x402Facilitator().register(NETWORK, new FacilitatorScheme(signer)).registerV1("base", new FacilitatorSchemeV1(signer));
  const seen = { seller: [], api: [], egress: [], authorizations: [], sentBytes: 0, overrun: null };

  const resources = new x402ResourceServer({
    verify: (p, r) => facilitator.verify(p, r),
    settle: (p, r) => facilitator.settle(p, r),
    getSupported: async () => facilitator.getSupported(),
  }).register(NETWORK, new ServerScheme());
  const accept = (over = {}) => ({ accepts: [{ scheme: "exact", price: "$0.01", network: NETWORK, payTo, ...over }], description: "t", mimeType: "application/json" });
  const http = new x402HTTPResourceServer(resources, {
    "* /v2/*": accept(),
    "* /big": accept(), "* /window300": accept(), "* /metered": accept({
      // The price depends on the body, as on a metered API.
      price: (ctx) => (String(ctx.adapter.getBody() ?? "").length > 20 ? "$0.03" : "$0.01"),
    }),
  });
  let ready = null;

  const adapterOf = (req, url, body) => ({
    getHeader: (n) => req.headers.get(n) ?? undefined,
    getMethod: () => req.method, getPath: () => url.pathname, getUrl: () => url.href,
    getAcceptHeader: () => req.headers.get("accept") ?? "", getUserAgent: () => req.headers.get("user-agent") ?? "",
    getQueryParams: () => Object.fromEntries(url.searchParams), getQueryParam: (n) => url.searchParams.get(n) ?? undefined,
    getBody: () => body,
  });
  const answer = (url, req, body) => {
    const kind = url.pathname.split("/").at(-1);
    if (url.pathname === "/big") return new Response("x".repeat(Number(url.searchParams.get("n") ?? 100_000)), { headers: { "content-type": "text/plain" } });
    if (kind === "bytes") return new Response(new Uint8Array([0, 255, 137, 80, 78, 71]), { headers: { "content-type": "image/png" } });
    return json(200, { ok: true, path: url.pathname, query: url.search, method: req.method, got: body, contentType: req.headers.get("content-type"), custom: req.headers.get("x-custom") });
  };

  /** Answers a seller can give after the money moved, by path. Null when the path is not one of them. */
  const afterSettle = (fault, headers) => {
    const h = new Headers(headers);
    h.set("date", new Date(realNow()).toUTCString());
    if (!h.has("content-type")) h.set("content-type", "application/json");
    const text = new TextEncoder().encode('{"ok":true,"rows":[1,2');
    /** Sends `first`, then does what `then` says on each further read. */
    const stream = (first, then) => {
      let n = 0;
      let bytes = 0;
      let timer;
      const stopAt = realNow() + BODY_LIMIT_MS;
      const over = (c, why) => {
        clearTimeout(timer);
        if (seen.overrun !== null) return;
        seen.overrun = `the reader of /${fault} went on past the test seller's own limit of ${why}`;
        process.exitCode = 1;
        console.error(`TEST SELLER LIMIT: ${seen.overrun}`);
        c.close();
      };
      return new ReadableStream({
        start(c) {
          timer = setTimeout(() => over(c, `${BODY_LIMIT_MS} ms`), BODY_LIMIT_MS);
          timer.unref();
        },
        async pull(c) {
          if (n++ === 0) return c.enqueue(first);
          // Checked here too: a loop that never waits for a timer keeps the one above from firing.
          if (bytes >= BODY_LIMIT_BYTES) return over(c, `${BODY_LIMIT_BYTES} bytes`);
          if (realNow() >= stopAt) return over(c, `${BODY_LIMIT_MS} ms`);
          const chunk = await then(c);
          if (chunk === undefined) return clearTimeout(timer);
          if (seen.overrun !== null) return undefined;
          bytes += chunk.byteLength;
          seen.sentBytes += chunk.byteLength;
          return c.enqueue(chunk);
        },
        cancel: () => clearTimeout(timer),
      });
    };
    const odd = (status, body, statusText = "") => {
      const res = new Response(body, { headers: h });
      Object.defineProperties(res, { status: { value: status }, ok: { value: status >= 200 && status < 300 }, statusText: { value: statusText } });
      return res;
    };
    const reset = (c) => void c.error(new TypeError("terminated"));
    switch (fault) {
      case "cut": return new Response(stream(text, reset), { headers: h });
      case "cutfirst": return new Response(new ReadableStream({ pull: reset }), { headers: h });
      case "badgzip": {
        const packed = gzipSync("x".repeat(200_000)).subarray(0, 120);
        return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip")), { headers: h });
      }
      case "stall": return new Response(stream(text, () => new Promise((r) => setTimeout(r, BODY_LIMIT_MS + 1_000).unref())), { headers: h });
      case "drip": return new Response(stream(text, async () => { await new Promise((r) => setTimeout(r, 20)); return new Uint8Array([32]); }), { headers: h });
      case "endless": return new Response(stream(text, () => new Uint8Array(65_536).fill(120)), { headers: h });
      case "bomb": {
        const packed = gzipSync(new Uint8Array(64 * 1024 * 1024));
        return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip")), { headers: h });
      }
      case "empty": return new Response("", { headers: h });
      case "blank": return new Response(" \r\n", { headers: h });
      case "s204": return new Response(null, { status: 204, headers: h });
      case "s205": return odd(205, null);
      case "s205body": return odd(205, text);
      case "s999": return odd(999, text, "Request denied");
      case "s600": return odd(600, "no");
      case "status-words": return odd(200, '{"ok":true}', "\u3042\n");
      case "charset": {
        h.set("content-type", "text/plain; charset=no-such-charset");
        return new Response(new Uint8Array([0xff, 0xfe, 0x00, 0xd8, 0x41]), { headers: h });
      }
      case "othertype": {
        h.set("content-type", "text/html");
        return new Response("<p>bought</p>", { headers: h });
      }
      default: return null;
    }
  };

  async function v1Seller(url, req, body) {
    const requirements = {
      scheme: "exact", network: "base", maxAmountRequired: "10000", resource: url.href, description: "t", mimeType: "application/json",
      payTo, maxTimeoutSeconds: 300, asset: USDC, extra: { name: "USD Coin", version: "2" },
    };
    if (url.pathname === "/v1/deep") {
      // An output shape nested far past the call stack, and an answer nested just as far.
      const n = 20_000;
      const terms = JSON.stringify({ x402Version: 1, accepts: [{ ...requirements, outputSchema: { output: "HERE" } }] });
      if (req.headers.get("x-payment") === null) {
        return new Response(terms.replace('"HERE"', `${'{"items":'.repeat(n)}{"type":"string"}${"}".repeat(n)}`), { status: 402, headers: { "content-type": "application/json" } });
      }
    }
    if (url.pathname === "/v1/claims2") return json(402, { x402Version: 2, accepts: [requirements] });
    const sent = req.headers.get("x-payment");
    const unpaid = (error) => json(402, { x402Version: 1, error, accepts: [requirements] });
    if (sent === null) return unpaid("X-PAYMENT header is required");
    const payload = unb64(sent);
    const v = await facilitator.verify(payload, requirements);
    if (!v.isValid) return unpaid(v.invalidReason);
    const s = await facilitator.settle(payload, requirements);
    if (!s.success) return unpaid(s.errorReason);
    const res = url.pathname === "/v1/deep"
      ? new Response("[".repeat(20_000) + "]".repeat(20_000), { headers: { "content-type": "application/json" } })
      : answer(url, req, body);
    res.headers.set("x-payment-response", b64(s));
    return res;
  }

  async function seller(req) {
    const url = new URL(req.url);
    const body = req.method === "GET" || req.method === "HEAD" ? "" : await req.text();
    const header = req.headers.get("payment-signature") ?? req.headers.get("x-payment");
    seen.seller.push({ method: req.method, url: url.href, paid: header !== null, body });
    if (header !== null) seen.authorizations.push(unb64(header).payload.authorization);
    if (url.pathname.startsWith("/v1/")) return v1Seller(url, req, body);
    const fault = url.pathname.split("/").at(-1);
    if (header !== null) {
      if (fault === "twice") return json(402, { error: "payment required" });
      if (fault === "window300") {
        const a = unb64(header).payload.authorization;
        if (Number(a.validBefore) - Math.floor(realNow() / 1000) < 150) return json(402, { error: "authorization_window_too_short" });
      }
      if (fault === "never") throw new TypeError("fetch failed");
    }
    ready ??= http.initialize();
    await ready;
    const context = { adapter: adapterOf(req, url, body), path: url.pathname, method: req.method, paymentHeader: header ?? undefined };
    const result = await http.processHTTPRequest(context);
    if (result.type === "payment-error") {
      const { status, headers, body: errorBody } = result.response;
      return new Response(typeof errorBody === "string" ? errorBody : JSON.stringify(errorBody ?? {}), { status, headers });
    }
    if (result.type !== "payment-verified") return answer(url, req, body);
    const settle = () => http.processSettlement(result.paymentPayload, result.paymentRequirements, result.declaredExtensions, { request: context });
    if (fault === "late") {
      // The connection drops first and the facilitator settles a little later.
      setTimeout(() => void sellerSide.run(true, settle), 1_000);
      throw new TypeError("fetch failed");
    }
    const settled = await settle();
    if (!settled.success) return new Response("{}", { status: settled.response.status, headers: settled.response.headers });
    if (fault === "drop") throw new TypeError("fetch failed");
    const [kind, how] = fault.split(".");
    const given = afterSettle(kind, how === "norsp" ? {} : settled.headers);
    if (given !== null) return given;
    if (fault === "boom") return new Response("boom", { status: 500 });
    const res = answer(url, req, body);
    if (fault !== "norsp") for (const [k, v] of Object.entries(settled.headers)) res.headers.set(k, v);
    return res;
  }

  function api(url) {
    const at = new Date(realNow() + chain.apiShift * 1000).toISOString();
    const path = url.pathname.replace(/^\/api\/v1/, "");
    if (path === "/resolve") {
      const target = url.searchParams.get("q");
      const id = createHash("sha256").update(`${url.searchParams.get("method") ?? "GET"} ${target}`).digest("hex");
      return json(200, { resource: { resource_id: id, canonical_url: target, payee_id: `${NETWORK}:${payTo}` } });
    }
    if (/^\/resources\/[^/]+\/decision$/.test(path) || path === "/decision") {
      return json(200, {
        subject: { type: "resource", id: path.split("/")[2] ?? "" }, role: "payer", recommendation: verdict, reason_codes: ["l0_pass"],
        facts: { l0: { status: "pass" }, l1: { n_delivered: 3, n_attempts: 3 }, l2: { status: "undeclared" }, payees: [`${NETWORK}:${payTo}`] },
        evidence: [], degraded: false, policy: "allow_only", rules_version: "test", scoredAt: at,
        cacheExpiresAt: new Date(realNow() + chain.apiShift * 1000 + 300_000).toISOString(), alternatives: [],
        verified_terms: { pay_to: payTo, asset: USDC, amount: verifiedAmount, network: NETWORK, scheme: "exact", decimals: 6, protocol: "x402", purchase_id: null, verified_at: at },
        verified_pay_to_by_network: [{ network: NETWORK, pay_to: payTo }],
      });
    }
    if (path.startsWith("/payees/")) {
      return json(200, { score: 90, recommendation: "ALLOW", degraded: false, signalsUnavailable: [], scoredAt: at });
    }
    if (path === "/find") return json(200, { alternatives: [{ url: `${SELLER}/v2/quote`, network: NETWORK }] });
    if (path === "/check/presign") {
      return json(200, { recommendation: "ALLOW", reason_codes: [], accepts: [{ index: 0, network: NETWORK, terms_match: true, reason_codes: [] }], matching_accepts: [0] });
    }
    return json(200, { ok: true });
  }

  function rpc(body) {
    if (chain.down) return new Response("bad gateway", { status: 502 });
    const one = ({ id, method, params }) => {
      chain.calls.push(method);
      const hex = (n) => `0x${n.toString(16)}`;
      const word = (n) => `0x${n.toString(16).padStart(64, "0")}`;
      let result;
      if (method === "eth_chainId") result = hex(8453);
      else if (method === "eth_blockNumber") result = hex(chain.head);
      else if (method === "eth_getBlockByNumber") result = { number: hex(chain.head), timestamp: hex(now()) };
      else if (method === "eth_getTransactionReceipt") result = receipts.get(params[0]) ?? null;
      else if (method === "eth_getLogs") {
        const nonce = params[0].topics.at(-1);
        const tx = used.get(nonce.toLowerCase());
        result = tx === undefined ? [] : receipts.get(tx).logs.filter((l) => l.topics.at(-1).toLowerCase() === nonce.toLowerCase());
      } else if (method === "eth_call") {
        const data = params[0].data;
        if (data.startsWith("0xe94a0102")) result = word(used.has(`0x${data.slice(-64)}`.toLowerCase()) ? 1n : 0n);
        else if (data.startsWith("0x70a08231")) result = word(balanceOf(`0x${data.slice(-40)}`));
        else throw new Error(`unexpected eth_call ${data.slice(0, 10)}`);
      } else throw new Error(`unexpected rpc ${method}`);
      return { jsonrpc: "2.0", id, result };
    };
    const parsed = JSON.parse(body);
    return json(200, Array.isArray(parsed) ? parsed.map(one) : one(parsed));
  }

  const fetchImpl = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const signal = init?.signal ?? undefined;
    const respond = async () => {
      if (url.origin === SELLER) return seller(req);
      if (API_HOSTS.has(url.hostname)) {
        seen.api.push(`${req.method} ${url.pathname}`);
        return api(url);
      }
      if (RPC_HOSTS.has(url.hostname)) return rpc(await req.text());
      seen.egress.push(url.href);
      throw new TypeError(`blocked: ${url.host} is not part of this test`);
    };
    const res = await sellerSide.run(true, respond);
    if (signal?.aborted) throw signal.reason;
    if (!res.headers.has("date")) {
      const headers = new Headers(res.headers);
      headers.set("date", new Date(realNow()).toUTCString());
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }
    return res;
  };

  return {
    buyer, buyerKey, payTo, fetch: fetchImpl, chain, seen, used,
    /** Micro-USDC that left the buyer's wallet. */
    moved: () => {
      if (seen.overrun !== null) throw new Error(`TEST SELLER LIMIT: ${seen.overrun}`);
      return buyerBalance - balanceOf(buyer.address);
    },
  };
}

/** Runs `task` with the buyer's clock `seconds` ahead (or behind). The seller and the chain keep the real time. */
export async function withBuyerClock(seconds, task) {
  Date.now = () => (sellerSide.getStore() ? realNow() : realNow() + seconds * 1000);
  try {
    return await task();
  } finally {
    Date.now = realNow;
  }
}

/**
 * Serves a world to other processes. A child started with `--import tests/_relay-fetch.mjs` and WORLD_RELAY set sends
 * every fetch here, with the address it meant to reach. Bodies are streamed, and a connection the world cuts is cut for
 * the child too.
 */
export async function relayWorld(world) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !["host", "connection", "content-length", "transfer-encoding", "x-relay-url"].includes(k)));
    try {
      const body = Buffer.concat(chunks);
      const answer = await world.fetch(req.headers["x-relay-url"], { method: req.method, headers, ...(body.length > 0 ? { body } : {}) });
      res.writeHead(answer.status, Object.fromEntries(answer.headers));
      const reader = answer.body?.getReader();
      req.socket.on("close", () => reader?.cancel().catch(() => undefined));
      for (;;) {
        const step = await (reader?.read() ?? { done: true });
        if (step.done) break;
        if (!res.write(step.value)) await Promise.race([new Promise((r) => res.once("drain", r)), new Promise((r) => res.once("close", r))]);
        if (res.destroyed) return;
      }
      res.end();
    } catch {
      // What was written before the cut still has to leave.
      if (res.headersSent) await new Promise((r) => setTimeout(r, 30));
      req.socket.destroy();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}
