import { test } from "node:test";
import assert from "node:assert/strict";
import { cacheMaxAgeSeconds, handle, validateCheckUrl, type Env, type WorkerDeps } from "../src/index.ts";

const ORIGIN = "https://vet402.test";
const SELLER = "https://api.example.com/x402/resource";

type FetchRecorder = {
  calls: { url: string; method: string; headers: Headers; body?: string }[];
  responder: (url: string, method: string) => Response;
};

function mockCache() {
  const store = new Map<string, Response>();
  return {
    storage: store,
    cache: {
      async match(req: Request) {
        return store.get(req.url);
      },
      async put(req: Request, res: Response) {
        store.set(req.url, res.clone());
      },
    } satisfies WorkerDeps["cache"],
  };
}

function depsFrom(rec: FetchRecorder, cache: WorkerDeps["cache"]): WorkerDeps {
  return {
    cache,
    fetch: async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      rec.calls.push({
        url,
        method,
        headers,
        body: init?.body
          ? init.body instanceof ArrayBuffer
            ? new TextDecoder().decode(init.body)
            : String(init.body)
          : undefined,
      });
      return rec.responder(url, method);
    },
  };
}

const env: Env = { VET402_ORIGIN: ORIGIN };

test("GET /check forwards url and drops other query params", async () => {
  const { cache, storage } = mockCache();
  const rec: FetchRecorder = {
    calls: [],
    responder: () =>
      new Response('{"recommendation":"ALLOW"}', {
        status: 200,
        headers: {
          "content-type": "application/json",
          "Vet402-Signature": "sig1",
          "x-vet402-check-id": "abc",
        },
      }),
  };
  const req = new Request(
    `https://worker.example/check?url=${encodeURIComponent(SELLER)}&method=POST&foo=bar`,
    {
      headers: {
        Authorization: "Bearer secret",
        Cookie: "session=1",
        accept: "application/json",
      },
    },
  );
  const res = await handle(req, env, depsFrom(rec, cache));
  assert.equal(res.status, 200);
  assert.equal(rec.calls.length, 1);
  assert.equal(rec.calls[0]!.url, `${ORIGIN}/api/v1/check?url=${encodeURIComponent(SELLER)}`);
  assert.equal(rec.calls[0]!.headers.get("authorization"), null);
  assert.equal(rec.calls[0]!.headers.get("cookie"), null);
  assert.equal(rec.calls[0]!.headers.get("user-agent"), "vet402-cloudflare-worker-example/0.1");
  assert.equal(res.headers.get("Vet402-Signature"), "sig1");
  assert.equal(res.headers.get("x-vet402-check-id"), "abc");
  assert.equal(res.headers.get("content-type"), "application/json", "the JSON content type reaches the caller");
  assert.equal(
    res.headers.get("Vet402-Signed-Path"),
    `/api/v1/check?url=${encodeURIComponent(SELLER)}`,
    "the path vet402 signed, for signature verification behind the Worker",
  );
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
  const expose = res.headers.get("Access-Control-Expose-Headers") ?? "";
  assert.match(expose, /vet402-signature/i);
  assert.match(expose, /x-vet402-check-id/i);
  assert.equal(storage.size, 0);
});

test("url validation errors", () => {
  assert.equal(validateCheckUrl(null).ok, false);
  assert.equal(validateCheckUrl("ftp://example.com/x").ok, false);
  assert.equal(validateCheckUrl("not-a-url").ok, false);
  assert.equal(validateCheckUrl("https://" + "a".repeat(2040)).ok, true);
  assert.equal(validateCheckUrl("https://" + "a".repeat(2041)).ok, false);
});

test("GET /check rejects missing, duplicate, and bad urls", async () => {
  const { cache } = mockCache();
  const rec: FetchRecorder = { calls: [], responder: () => new Response("ok") };
  const d = depsFrom(rec, cache);

  let res = await handle(new Request("https://worker.example/check"), env, d);
  assert.equal(res.status, 400);

  res = await handle(
    new Request(`https://worker.example/check?url=${encodeURIComponent(SELLER)}&url=other`),
    env,
    d,
  );
  assert.equal(res.status, 400);

  res = await handle(new Request("https://worker.example/check?url=ftp://x"), env, d);
  assert.equal(res.status, 400);
  assert.equal(rec.calls.length, 0);
});

test("POST /check/presign forwards JSON body", async () => {
  const { cache } = mockCache();
  const body = JSON.stringify({ x402Version: 2, accepts: [] });
  const rec: FetchRecorder = {
    calls: [],
    responder: () =>
      new Response(body, {
        status: 200,
        headers: { "content-type": "application/json", "Vet402-Signature": "psign" },
      }),
  };
  const res = await handle(
    new Request("https://worker.example/check/presign", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body,
    }),
    env,
    depsFrom(rec, cache),
  );
  assert.equal(res.status, 200);
  assert.equal(rec.calls.length, 1);
  assert.equal(rec.calls[0]!.url, `${ORIGIN}/api/v1/check/presign`);
  assert.equal(rec.calls[0]!.body, body);
  assert.equal(rec.calls[0]!.headers.get("content-type"), "application/json");
});

test("POST /check/presign rejects oversized body and wrong content-type", async () => {
  const { cache } = mockCache();
  const rec: FetchRecorder = { calls: [], responder: () => new Response("ok") };
  const d = depsFrom(rec, cache);
  const big = "x".repeat(64 * 1024 + 1);

  let res = await handle(
    new Request("https://worker.example/check/presign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: big,
    }),
    env,
    d,
  );
  assert.equal(res.status, 413);

  res = await handle(
    new Request("https://worker.example/check/presign", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "{}",
    }),
    env,
    d,
  );
  assert.equal(res.status, 415);
  assert.equal(rec.calls.length, 0);
});

test("404 and 405 with Allow", async () => {
  const { cache } = mockCache();
  const rec: FetchRecorder = { calls: [], responder: () => new Response("ok") };
  const d = depsFrom(rec, cache);

  let res = await handle(new Request("https://worker.example/other"), env, d);
  assert.equal(res.status, 404);

  res = await handle(new Request("https://worker.example/check", { method: "POST" }), env, d);
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("Allow"), "GET, HEAD, OPTIONS");

  res = await handle(new Request("https://worker.example/check/presign", { method: "GET" }), env, d);
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("Allow"), "POST, OPTIONS");
});

test("OPTIONS 204 with CORS", async () => {
  const { cache } = mockCache();
  const rec: FetchRecorder = { calls: [], responder: () => new Response(null, { status: 204 }) };
  const d = depsFrom(rec, cache);

  const res = await handle(new Request("https://worker.example/check", { method: "OPTIONS" }), env, d);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
  assert.match(res.headers.get("Access-Control-Allow-Methods") ?? "", /GET/);
});

test("cacheMaxAgeSeconds prefers s-maxage", () => {
  assert.equal(cacheMaxAgeSeconds("max-age=10, s-maxage=60"), 60);
  assert.equal(cacheMaxAgeSeconds("max-age=30"), 30);
  assert.equal(cacheMaxAgeSeconds(null), null);
});

test("GET caches 200 with s-maxage and skips upstream on second call", async () => {
  const { cache, storage } = mockCache();
  let upstreamCalls = 0;
  const rec: FetchRecorder = {
    calls: [],
    responder: () => {
      upstreamCalls++;
      return new Response("{}", {
        status: 200,
        headers: { "cache-control": "s-maxage=60", "Vet402-Signature": "cached" },
      });
    },
  };
  const d = depsFrom(rec, cache);
  const url = `https://worker.example/check?url=${encodeURIComponent(SELLER)}`;

  await handle(new Request(url), env, d);
  assert.equal(upstreamCalls, 1);
  assert.equal(storage.size, 1);

  await handle(new Request(url), env, d);
  assert.equal(upstreamCalls, 1);
});

test("does not cache 429, 503, or POST presign", async () => {
  const { cache, storage } = mockCache();
  for (const status of [429, 503] as const) {
    storage.clear();
    let n = 0;
    const rec: FetchRecorder = {
      calls: [],
      responder: () => {
        n++;
        return new Response("err", { status, headers: { "cache-control": "s-maxage=60" } });
      },
    };
    const checkUrl = `https://worker.example/check?url=${encodeURIComponent(SELLER)}`;
    await handle(new Request(checkUrl), env, depsFrom(rec, cache));
    await handle(new Request(checkUrl), env, depsFrom(rec, cache));
    assert.equal(n, 2);
    assert.equal(storage.size, 0);
  }

  storage.clear();
  let presignCalls = 0;
  const presignRec: FetchRecorder = {
    calls: [],
    responder: () => {
      presignCalls++;
      return new Response("{}", { status: 200, headers: { "cache-control": "s-maxage=60" } });
    },
  };
  const body = "{}";
  const req = () =>
    new Request("https://worker.example/check/presign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
  await handle(req(), env, depsFrom(presignRec, cache));
  await handle(req(), env, depsFrom(presignRec, cache));
  assert.equal(presignCalls, 2);
});

test("non-https VET402_ORIGIN returns 500", async () => {
  const { cache } = mockCache();
  const rec: FetchRecorder = { calls: [], responder: () => new Response("ok") };
  const res = await handle(
    new Request(`https://worker.example/check?url=${encodeURIComponent(SELLER)}`),
    { VET402_ORIGIN: "http://vet402.test" },
    depsFrom(rec, cache),
  );
  assert.equal(res.status, 500);
  assert.equal(rec.calls.length, 0);
});
test("cacheMaxAgeSeconds keeps private and no-store responses out of the shared cache", () => {
  assert.equal(cacheMaxAgeSeconds("private, max-age=60"), null);
  assert.equal(cacheMaxAgeSeconds("no-store"), null);
  assert.equal(cacheMaxAgeSeconds("public, s-maxage=60, stale-while-revalidate=120"), 60);
});
