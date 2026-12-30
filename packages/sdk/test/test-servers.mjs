import http from "node:http";
import { Challenge } from "mppx";
import { Methods } from "mppx/tempo";
import { PAYMENT_REQUIRED, RESOURCE_ID, SELLER_HOST } from "./fixture.mjs";

export const BLOCK_HOST = "c3-vet402-block-fixture.example";
export const REDIRECT_HOST = "c3-vet402-redirect-fixture.example";
export const POST_HOST = "c3-vet402-post-fixture.example";
export const TEMPO_HOST = "c3-vet402-tempo-fixture.example";
export const PARALLEL_B_HOST = "c3-vet402-parallel-b-fixture.example";

const ALL_HOSTS = [
  BLOCK_HOST,
  SELLER_HOST,
  TEMPO_HOST,
  POST_HOST,
  REDIRECT_HOST,
  PARALLEL_B_HOST,
];

const PAYMENT_HEADER_NAMES = new Set([
  "payment-authorization",
  "authorization",
  "payment-signature",
  "x-payment",
  "x-payment-signature",
]);

function countPaymentHeaders(request) {
  let n = 0;
  const headers =
    request.headers instanceof Headers
      ? request.headers
      : new Headers(request.headers ?? {});
  for (const [key] of headers) {
    const k = key.toLowerCase();
    if (
      PAYMENT_HEADER_NAMES.has(k) ||
      (k === "authorization" && headers.get(key)?.trimStart().startsWith("Payment "))
    ) {
      n += 1;
    }
  }
  return n;
}

function hostFromLookupUrl(lookupUrl) {
  for (const h of ALL_HOSTS) {
    if (lookupUrl.includes(h)) return h;
  }
  return "default";
}

/** MPP `WWW-Authenticate: Payment` tempo charge challenge for a seller host. */
export function tempoMppChallenge(host, { chainId = 4217 } = {}) {
  const expires = new Date(Date.now() + 5 * 60_000).toISOString();
  return Challenge.fromMethod(Methods.charge, {
    id: `charge-${host}-${chainId}`,
    realm: host,
    expires,
    request: {
      amount: "1000",
      decimals: 6,
      currency: "0x20c000000000000000000000f37de3740ADec032",
      recipient: "0x00000000000000000000000000000000000000a1",
      chainId,
      supportedModes: ["pull"],
    },
  });
}

export function createSellerServer({
  host = SELLER_HOST,
  path = "/seller",
  method = "GET",
  challenge = tempoMppChallenge(host),
  redirectTo = null,
} = {}) {
  const state = { paymentHeaders: 0, hits: 0, challenge };
  const wwwAuth = Challenge.serialize(challenge);
  const server = http.createServer(async (req, res) => {
    const headers = countPaymentHeaders(req);
    if (headers > 0) state.paymentHeaders += headers;
    if (headers > 0) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
      return;
    }
    if (redirectTo && req.method === "GET" && req.url?.startsWith(path)) {
      state.hits += 1;
      res.writeHead(302, { location: redirectTo });
      res.end();
      return;
    }
    if (req.method === method && req.url?.startsWith(path)) {
      state.hits += 1;
      res.writeHead(402, {
        "content-type": "application/json",
        "www-authenticate": wwwAuth,
      });
      res.end(JSON.stringify({ mpp: true, host }));
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  return { server, state, host, path, method };
}

/** @typedef {'ALLOW'|'BLOCK'|'WARN'|'UNLISTED'} Vet402Mode */

export function createVet402Server(modeByHost) {
  const state = { hits: 0, asked: [] };
  const server = http.createServer(async (req, res) => {
    state.hits += 1;
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const json = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const lookupUrl =
      url.searchParams.get("q") ?? url.searchParams.get("url") ?? "";
    const host = hostFromLookupUrl(lookupUrl);

    const mode =
      typeof modeByHost === "string"
        ? modeByHost
        : (modeByHost[host] ?? modeByHost.default ?? "ALLOW");

    if (mode === "HANG") return; // 答えも切断もしない
    if (mode === "LIMIT") {
      json(429, { error: "rate_limited" });
      return;
    }
    if (url.pathname === "/api/v1/resolve") {
      state.asked.push([lookupUrl, url.searchParams.get("method"), url.searchParams.get("network")]);
      if (mode === "UNLISTED") {
        json(200, { resource: {} });
        return;
      }
      json(200, { resource: { resource_id: RESOURCE_ID } });
      return;
    }
    const decisionMatch = url.pathname.match(
      /^\/api\/v1\/resources\/([0-9a-f]{64})\/decision$/,
    );
    if (decisionMatch) {
      if (mode === "BLOCK") {
        json(200, {
          recommendation: "BLOCK",
          reason_codes: ["l1_paid_not_delivered"],
          degraded: false,
        });
        return;
      }
      if (mode === "WARN") {
        json(200, {
          recommendation: "WARN",
          reason_codes: ["offer_drifting"],
          degraded: false,
        });
        return;
      }
      json(200, {
        recommendation: "ALLOW",
        reason_codes: ["l1_delivered"],
        degraded: mode === "DEGRADED",
      });
      return;
    }
    json(404, { error: "not_found" });
  });
  return { server, state };
}

export function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : 0);
    });
  });
}

const HOST_PORTS = new Map();

export function registerSeller(port, host) {
  if (port === undefined) HOST_PORTS.delete(host);
  else HOST_PORTS.set(host, port);
}

export function clearSellerRoutes() {
  HOST_PORTS.clear();
}

export function routeFetch(innerFetch, vet402ApiBase) {
  return async (input, init) => {
    const original =
      typeof input === "string"
        ? input
        : input instanceof Request
          ? input.url
          : String(input);
    const url = new URL(original);
    if (url.hostname === "127.0.0.1") {
      return innerFetch(input, init);
    }
    if (url.hostname === "vet402.com") {
      if (!vet402ApiBase || !url.pathname.startsWith("/api/v1")) {
        throw new Error(`offline test refused ${url.href}`);
      }
      const mock = new URL(vet402ApiBase);
      return innerFetch(`${mock.origin}${url.pathname}${url.search}`, init);
    }
    const port = HOST_PORTS.get(url.hostname);
    if (port === undefined) {
      throw new Error(`offline test has no local seller for ${url.hostname}`);
    }
    const target = `http://127.0.0.1:${port}${url.pathname}${url.search}`;
    const routedInput =
      input instanceof Request
        ? new Request(target, {
            method: input.method,
            headers: input.headers,
            body:
              input.method === "GET" || input.method === "HEAD"
                ? undefined
                : input.body,
            redirect: "manual",
            duplex: "half",
          })
        : target;
    const redirect = init?.redirect ?? (input instanceof Request ? input.redirect : undefined) ?? "follow";
    const firstInit =
      input instanceof Request
        ? undefined
        : { ...init, redirect: "manual" };
    let res = await innerFetch(routedInput, firstInit);
    let effectiveUrl = original;
    let hops = 0;
    while (
      redirect !== "manual" &&
      res.status >= 300 &&
      res.status < 400 &&
      res.headers.get("location") &&
      hops < 5
    ) {
      effectiveUrl = new URL(res.headers.get("location"), effectiveUrl).href;
      const nextHost = new URL(effectiveUrl).hostname;
      const nextPort = HOST_PORTS.get(nextHost);
      if (nextPort === undefined) {
        throw new Error(`offline test refused redirect to ${effectiveUrl}`);
      }
      const nextTarget = `http://127.0.0.1:${nextPort}${new URL(effectiveUrl).pathname}${new URL(effectiveUrl).search}`;
      await res.body?.cancel();
      res = await innerFetch(nextTarget, { method: init?.method ?? "GET", redirect: "manual" });
      hops += 1;
    }
    const body = await res.arrayBuffer();
    const out = new Response(body, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
    Object.defineProperty(out, "url", { value: effectiveUrl, configurable: true });
    Object.defineProperty(out, "redirected", { value: hops > 0, configurable: true });
    return out;
  };
}

/** @deprecated fixture name; sellers use MPP tempo charge. */
export const PAYMENT_REQUIRED_FIXTURE = PAYMENT_REQUIRED;