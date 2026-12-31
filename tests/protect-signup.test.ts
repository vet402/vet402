// env -u DATABASE_URL — S13 Protect seller signup (off by default).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import sitemap from "@/app/sitemap";
import { SITE_URL } from "@/lib/site-url";
import { protectSellerSignupEnabled, PROTECT_SIGNUP_PATH } from "@/lib/protect-signup/config";
import {
  PROTECT_SIGNUP_ERR_KEYS,
  PROTECT_SIGNUP_GENERIC_ERROR,
  PROTECT_SIGNUP_NOT_ON_REGISTRY,
  PROTECT_SIGNUP_NOT_OPEN,
  PROTECT_SIGNUP_OPEN_GUIDE,
  PROTECT_SIGNUP_UPSTREAM_QUERY_LINE,
} from "@/lib/protect-signup/copy";
import { buildProtectOpenCommand } from "@/lib/protect-signup/command";
import { buildProtectShopFileObject, buildProtectShopFileJson } from "@/lib/protect-signup/shop-json";
import { assertProtectShopFileJson } from "@/lib/protect-signup/shop-file";
import {
  parseProtectShopPath,
  parseProtectShopRoute,
  parseProtectShopRoutes,
  parseProtectShopUpstreamUrl,
  PROTECT_SHOP_MAX_ROUTES,
  suggestedProtectShopPath,
} from "@/lib/protect-signup/shop-route";
import { handleProtectSignupRead402 } from "@/lib/protect-signup/read-402";
import { readProtectRegistration } from "@/lib/protect-signup/snapshot";
import type { IpRateLimitResult } from "@/lib/api/ip-rate-limit";
import type { SellerHostLimit } from "@/lib/diagnose/host-limit";

const always = async () => rl({ allowed: true });

const saved: Record<string, string | undefined> = {};

function rl(partial: { allowed: boolean; retryAfter?: number; unavailable?: true }): IpRateLimitResult {
  return {
    allowed: partial.allowed,
    limit: 6,
    remaining: partial.allowed ? 1 : 0,
    resetAt: Math.floor(Date.now() / 1000) + 60,
    ...(partial.retryAfter !== undefined ? { retryAfter: partial.retryAfter } : {}),
    ...(partial.unavailable ? { unavailable: true } : {}),
  };
}

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

type SellerRow = {
  origin: string;
  deliveryKey: string;
  declarationCount: number;
  declarations?: { declarationHash: string; supersededAt?: number | null }[];
};

function createMockSnapshotServer() {
  const sellers = new Map<string, SellerRow>();

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const path = req.url ?? "/";
    const write = (status: number, obj: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    if (req.method === "GET" && path === "/api/v1/protect/registry/snapshot") {
      const items = [...sellers.values()].map((s) => ({
        origin: s.origin,
        deliveryKey: s.deliveryKey,
        declarations: s.declarations ?? Array.from({ length: s.declarationCount }, (_, i) => ({ declarationHash: `0x${i}` })),
      }));
      write(200, { type: "registry_snapshot.v1", items });
      return;
    }
    write(404, { code: "E_NOT_FOUND", message: "missing" });
  });

  return {
    start: () =>
      new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          const port = (server.address() as AddressInfo).port;
          resolve(`http://127.0.0.1:${port}`);
        });
      }),
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
    sellers,
  };
}

function protectFetch(base: string): typeof fetch {
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(base)) return fetch(url, init);
    throw new Error(`unexpected fetch ${url}`);
  };
}

function snapshotDeps(base: string) {
  return {
    snapshotUrl: `${base}/api/v1/protect/registry/snapshot`,
    snapshotFetch: protectFetch(base),
  };
}

test("PROTECT_SELLER_SIGNUP_ENABLED is off by default", () => {
  setEnv("PROTECT_SELLER_SIGNUP_ENABLED", undefined);
  assert.equal(protectSellerSignupEnabled(), false);
});

test("flag off: page and read-402 API return 404", async () => {
  setEnv("PROTECT_SELLER_SIGNUP_ENABLED", undefined);
  const { default: Page } = await import("@/app/sellers/protect/page");
  await assert.rejects(Page({ searchParams: Promise.resolve({}) }), (e: unknown) =>
    String((e as { digest?: string }).digest ?? e).includes("NEXT_HTTP_ERROR_FALLBACK;404"),
  );
  const { POST: read402 } = await import("@/app/api/v1/sellers/protect/read-402/route");
  assert.equal((await read402(new NextRequest("http://localhost/api/v1/sellers/protect/read-402", { method: "POST", body: "{}" }))).status, 404);
});

test("flag off: read-402 mouth is 404 for all verbs", async () => {
  setEnv("PROTECT_SELLER_SIGNUP_ENABLED", undefined);
  const mod = await import("@/app/api/v1/sellers/protect/read-402/route");
  for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
    const init = method === "POST" ? { method, body: "{}" } : { method };
    const handler = mod[method as keyof typeof mod];
    assert.equal(typeof handler, "function", method);
    const res = await (handler as (req: NextRequest) => Promise<Response>)(new NextRequest("http://localhost/api", init));
    assert.equal(res.status, 404, method);
  }
});

test("flag off: not listed in sitemap, llms.txt, openapi, docs menu paths, or api cards", async () => {
  setEnv("PROTECT_SELLER_SIGNUP_ENABLED", undefined);
  const urls = (await sitemap()).map((e) => e.url);
  assert.equal(urls.some((u) => u.endsWith(PROTECT_SIGNUP_PATH)), false);
  const llms = readFileSync("public/llms.txt", "utf8");
  assert.equal(llms.includes(`${SITE_URL}${PROTECT_SIGNUP_PATH}`), false);
  const openapi = readFileSync("docs/openapi.yaml", "utf8");
  assert.equal(openapi.includes("/api/v1/sellers/protect/read-402"), false);
  const paths = readFileSync("src/lib/front-door/paths.ts", "utf8");
  assert.equal(paths.includes("/sellers/protect"), true);
  const docs = readFileSync("src/lib/docs/api-endpoints-data.tsx", "utf8");
  assert.equal(docs.includes("/api/v1/sellers/protect/"), false);
});

test("read-402: uses diagnoseLive and host limit blocks before seller fetch on 7th call", async () => {
  setEnv("PROTECT_SELLER_SIGNUP_ENABLED", "true");
  const mock = createMockSnapshotServer();
  const api = await mock.start();
  setEnv("PROTECT_REGISTRY_SNAPSHOT_URL", `${api}/api/v1/protect/registry/snapshot`);
  const sellerUrl = "https://shop-protect-signup.vet402-unit.test/path";
  const resolveHost = async () => [{ address: "93.184.216.34", family: 4 as const }];
  let sellerFetches = 0;
  let hostCalls = 0;
  const hostLimit: SellerHostLimit = async () => {
    hostCalls += 1;
    if (hostCalls >= 7) return rl({ allowed: false, retryAfter: 30 });
    return rl({ allowed: true });
  };
  const fetchImpl: NonNullable<Parameters<typeof handleProtectSignupRead402>[3]>["fetchImpl"] = async (url, init) => {
    if (String(url).startsWith(api)) return protectFetch(api)(url, init);
    sellerFetches += 1;
    return new Response(JSON.stringify({ accepts: [] }), { status: 402, headers: { "content-type": "application/json" } });
  };
  const snap = snapshotDeps(api);
  for (let i = 0; i < 6; i++) {
    const out = await handleProtectSignupRead402(sellerUrl, "203.0.113.10", "GET", {
      fetchImpl,
      hostLimit,
      ipLimit: always,
      resolve: resolveHost,
      catalogLookup: async () => "absent",
      dbPresent: false,
      ...snap,
    });
    assert.equal(out.ok, true);
  }
  assert.equal(sellerFetches, 6);
  const blocked = await handleProtectSignupRead402(sellerUrl, "203.0.113.10", "GET", {
    fetchImpl,
    hostLimit,
    ipLimit: always,
    resolve: resolveHost,
    catalogLookup: async () => "absent",
    dbPresent: false,
    ...snap,
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.equal(blocked.error, "rate_limited");
  assert.equal(sellerFetches, 6);
  await mock.stop();
});

test("read-402: method must be GET or POST", async () => {
  const out = await handleProtectSignupRead402("https://shop.example/a", "203.0.113.1", "PUT", {
    ipLimit: always,
    catalogLookup: async () => "absent",
    dbPresent: false,
    snapshotUrl: "https://protect.example/snap",
    snapshotFetch: async () => new Response("{}", { status: 200 }),
  });
  assert.equal(out.ok, false);
  if (!out.ok) assert.match(out.message, /GET or POST/);
});

test("read-402: invalid seller URL messages distinguish IP, userinfo, and https", async () => {
  const deps = {
    ipLimit: always,
    catalogLookup: async () => "absent" as const,
    dbPresent: false,
    snapshotUrl: "https://protect.example/snap",
    snapshotFetch: async () => new Response("{}", { status: 200 }),
  };
  const ipOut = await handleProtectSignupRead402("https://93.184.216.34/x", "203.0.113.2", "GET", deps);
  assert.equal(ipOut.ok, false);
  if (!ipOut.ok) assert.match(ipOut.message, /hostname/);
  const userOut = await handleProtectSignupRead402("https://user:pass@shop-protect-signup.vet402-unit.test/x", "203.0.113.3", "GET", deps);
  assert.equal(userOut.ok, false);
  if (!userOut.ok) assert.match(userOut.message, /username or password/);
  const httpOut = await handleProtectSignupRead402("http://shop.example/x", "203.0.113.4", "GET", deps);
  assert.equal(httpOut.ok, false);
  if (!httpOut.ok) assert.equal(httpOut.message, "url must be https.");
});

test("read-402 route: invalid JSON body is reported separately from URL validation", async () => {
  setEnv("PROTECT_SELLER_SIGNUP_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/sellers/protect/read-402/route");
  const badJson = await POST(new NextRequest("http://localhost/api/v1/sellers/protect/read-402", { method: "POST", body: "{" }));
  assert.equal(badJson.status, 400);
  const badJsonBody = (await badJson.json()) as { message?: string };
  assert.equal(badJsonBody.message, "Invalid JSON.");
  const badUrl = await POST(
    new NextRequest("http://localhost/api/v1/sellers/protect/read-402", {
      method: "POST",
      body: JSON.stringify({ url: "https://93.184.216.34/x", method: "GET" }),
    }),
  );
  assert.equal(badUrl.status, 400);
  const badUrlBody = (await badUrl.json()) as { message?: string };
  assert.match(badUrlBody.message ?? "", /hostname/);
});

test("invalid key names are rejected when building shop.json", () => {
  const routes = parseProtectShopRoutes(
    [{ method: "GET", path: "/a", keys: ["a".repeat(41)], priceUsd: "0.75", upstreamUrl: "http://127.0.0.1:9/a" }],
    "https://keys-bad.example",
  );
  assert.equal(routes.ok, false);
  if (!routes.ok) assert.equal(routes.error, "keys");
});

test("signup page source has no secret key or api key fields", () => {
  const page = readFileSync("src/app/sellers/protect/page.tsx", "utf8");
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  const src = `${page}\n${flow}`;
  assert.doesNotMatch(src, /api[_-]?key|private[_-]?key|secret/i);
  assert.doesNotMatch(src, /name="(privateKey|apiKey|secret)"/i);
  assert.doesNotMatch(flow, /dangerouslySetInnerHTML|<a\s+href=\{/);
});

test("signup flow calls buttonClass() and not a broken template literal", () => {
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  assert.doesNotMatch(flow, /\$\{buttonClass\}/);
  assert.match(flow, /buttonClass\(\{/);
  assert.doesNotMatch(flow, /function\s+buttonClass/);
});

test("read-402: valid URL without 402 returns 200 with read_402 false", async () => {
  const mock = createMockSnapshotServer();
  const api = await mock.start();
  const fetchImpl: NonNullable<Parameters<typeof handleProtectSignupRead402>[3]>["fetchImpl"] = async () =>
    new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  const out = await handleProtectSignupRead402("https://shop-no402.vet402-unit.test/x", "203.0.113.10", "GET", {
    fetchImpl,
    ipLimit: always,
    resolve: async () => [{ address: "93.184.216.34", family: 4 as const }],
    catalogLookup: async () => "absent",
    dbPresent: false,
    ...snapshotDeps(api),
  });
  assert.equal(out.ok, true);
  if (out.ok) {
    assert.equal(out.read_402, false);
    assert.equal(out.origin, "https://shop-no402.vet402-unit.test");
  }
  await mock.stop();
});

test("read-402 IP limit blocks the second call before seller fetch", async () => {
  let hits = 0;
  let fetches = 0;
  const ipLimit = async () => {
    hits += 1;
    return hits <= 1 ? rl({ allowed: true }) : rl({ allowed: false, retryAfter: 30 });
  };
  const deps = {
    ipLimit,
    hostLimit: async () => rl({ allowed: true }),
    fetchImpl: async () => {
      fetches += 1;
      return new Response("{}", { status: 402, headers: { "content-type": "application/json" } });
    },
    resolve: async () => [{ address: "93.184.216.34", family: 4 as const }],
    catalogLookup: async () => "absent" as const,
    dbPresent: false,
    snapshotUrl: "https://protect.example/snap",
    snapshotFetch: async () => new Response(JSON.stringify({ items: [] }), { status: 200 }),
  };
  const url = "https://ip-read.example/a";
  assert.equal((await handleProtectSignupRead402(url, "203.0.113.60", "GET", deps)).ok, true);
  const denied = await handleProtectSignupRead402("https://ip-read-b.example/a", "203.0.113.60", "GET", deps);
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.equal(denied.error, "rate_limited");
  assert.equal(fetches, 1);
});

test("resolved private addresses are not fetched", async () => {
  const addresses = [
    "127.0.0.1",
    "10.1.2.3",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.0.1",
    "0.0.0.0",
    "::1",
    "fd00::1",
    "::ffff:169.254.169.254",
  ];
  for (const address of addresses) {
    let fetches = 0;
    const out = await handleProtectSignupRead402("https://shop-protect-signup.vet402-unit.test/x", "203.0.113.61", "GET", {
      ipLimit: always,
      hostLimit: async () => rl({ allowed: true }),
      fetchImpl: async () => {
        fetches += 1;
        return new Response("{}", { status: 402 });
      },
      resolve: async () => [{ address, family: address.includes(":") ? (6 as const) : (4 as const) }],
      catalogLookup: async () => "absent",
      dbPresent: false,
      snapshotUrl: "https://protect.example/snap",
      snapshotFetch: async () => new Response("{}", { status: 200 }),
    });
    assert.equal(fetches, 0, address);
    assert.equal(out.ok, false, address);
  }
});

test("routes reject 21 and accept 20", () => {
  const one = (i: number) => ({
    method: "GET" as const,
    path: `/a${i}`,
    keys: ["price"],
    priceUsd: "0.75",
    upstreamUrl: `http://127.0.0.1:9/${i}`,
  });
  const tooMany = parseProtectShopRoutes(Array.from({ length: 21 }, (_, i) => one(i)), "https://decls.example");
  assert.equal(tooMany.ok, false);
  const ok = parseProtectShopRoutes(Array.from({ length: PROTECT_SHOP_MAX_ROUTES }, (_, i) => one(i)), "https://decls.example");
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.value.length, 20);
});

test("open command quotes shop.json as one shell command", () => {
  const built = buildProtectOpenCommand({ shopPath: "$(id)", packageVersion: "1.2.3" });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const probe = built.line.replace(/^npx\b/, "printf '%s\\n'");
  const child = spawnSync("sh", ["-c", probe], { encoding: "utf8" });
  assert.equal(child.status, 0);
  const args = child.stdout.split("\n").filter((s) => s.length > 0);
  assert.equal(args[0], "@vet402/protect-seller@1.2.3");
  assert.equal(args[args.indexOf("open") + 1], "$(id)");
  assert.equal(args.some((a) => a.startsWith("uid=")), false);
});

test("hostile shop path stays one argv in open command", () => {
  const pieces = ["<img onerror>", "'", "$(id)", "a'b", ";rm"];
  for (const piece of pieces) {
    const built = buildProtectOpenCommand({ shopPath: piece, packageVersion: "1.2.3" });
    assert.equal(built.ok, true, JSON.stringify(piece));
    if (!built.ok) continue;
    const probe = built.line.replace(/^npx\b/, "printf '%s\\0'");
    const child = spawnSync("sh", ["-c", probe], { encoding: "utf8" });
    assert.equal(child.status, 0);
    const args = child.stdout.split("\0").filter((s) => s.length > 0);
    assert.equal(args[args.indexOf("open") + 1], piece);
    assert.equal(args.some((a) => a.startsWith("uid=")), false);
  }
});

test("snapshot failure is not an empty registration", async () => {
  const out = await handleProtectSignupRead402("https://shop-protect-signup.vet402-unit.test/x", "203.0.113.63", "GET", {
    ipLimit: always,
    hostLimit: async () => rl({ allowed: true }),
    fetchImpl: async () => new Response("{}", { status: 402, headers: { "content-type": "application/json" } }),
    resolve: async () => [{ address: "93.184.216.34", family: 4 as const }],
    catalogLookup: async () => "absent",
    dbPresent: false,
    snapshotUrl: "https://protect.example/snap",
    snapshotFetch: async () => new Response("nope", { status: 500 }),
  });
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.message, PROTECT_SIGNUP_GENERIC_ERROR);
});

test("unconfigured registry snapshot returns not open", async () => {
  setEnv("PROTECT_REGISTRY_SNAPSHOT_URL", undefined);
  setEnv("PROTECT_REGISTRY_SNAPSHOT_JSON", undefined);
  const out = await handleProtectSignupRead402("https://shop-protect-signup.vet402-unit.test/x", "203.0.113.64", "GET", {
    ipLimit: always,
    hostLimit: async () => rl({ allowed: true }),
    fetchImpl: async () => new Response("{}", { status: 402, headers: { "content-type": "application/json" } }),
    resolve: async () => [{ address: "93.184.216.34", family: 4 as const }],
    catalogLookup: async () => "absent",
    dbPresent: false,
  });
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.message, PROTECT_SIGNUP_NOT_OPEN);
});

test("registered origin shows declaration count from snapshot", async () => {
  const mock = createMockSnapshotServer();
  const api = await mock.start();
  const origin = "https://listed.example";
  mock.sellers.set(origin, { origin, deliveryKey: "0x" + "aa".repeat(20), declarationCount: 3 });
  const out = await handleProtectSignupRead402(`${origin}/x`, "203.0.113.65", "GET", {
    ipLimit: always,
    hostLimit: async () => rl({ allowed: true }),
    fetchImpl: async () => new Response("{}", { status: 402, headers: { "content-type": "application/json" } }),
    resolve: async () => [{ address: "93.184.216.34", family: 4 as const }],
    catalogLookup: async () => "absent",
    dbPresent: false,
    ...snapshotDeps(api),
  });
  assert.equal(out.ok, true);
  if (out.ok) {
    assert.equal(out.registration.registered, true);
    assert.equal(out.registration.declarationCount, 3);
  }
  await mock.stop();
});

test("check registration uses PROTECT_SIGNUP_SUCCESS_REGISTERED when registered", () => {
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  assert.match(flow, /PROTECT_SIGNUP_SUCCESS_REGISTERED/);
});

test("signup flow tracks row touch by id and copy errors stay under copy buttons", () => {
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  assert.match(flow, /touchedRef/);
  assert.match(flow, /copyJsonError/);
  assert.match(flow, /copyCmdError/);
  assert.doesNotMatch(flow, /setCheckError\("Copy failed/);
  assert.match(flow, /PROTECT_SIGNUP_NOT_ON_REGISTRY/);
  assert.match(flow, /buildProtectOpenCommand/);
});

const SAMPLE_PAY = "0x" + "ab".repeat(20);

function sampleShopRoutes(over: { require?: string[] } = {}) {
  return [
    {
      method: "GET" as const,
      path: "/report",
      keys: ["city"],
      priceUsd: "0.75",
      upstreamUrl: "http://127.0.0.1:9000/report",
      ...(over.require ? { require: over.require } : {}),
    },
  ];
}

test("shop.json passes open-shop-file rules for one and twenty routes", () => {
  const origin = "https://shop-file.vet402-unit.test";
  const one = buildProtectShopFileJson({ origin, payTo: SAMPLE_PAY, routes: sampleShopRoutes({ require: ["city"] }) });
  assert.doesNotThrow(() => assertProtectShopFileJson(one));
  const many = buildProtectShopFileJson({
    origin,
    payTo: SAMPLE_PAY,
    routes: Array.from({ length: 20 }, (_, i) => ({
      method: "GET" as const,
      path: `/r${i}`,
      keys: ["k"],
      priceUsd: "0.50",
      upstreamUrl: `http://127.0.0.1:9/${i}`,
    })),
  });
  assert.doesNotThrow(() => assertProtectShopFileJson(many));
  const noRequire = buildProtectShopFileJson({ origin, payTo: SAMPLE_PAY, routes: sampleShopRoutes() });
  assert.doesNotThrow(() => assertProtectShopFileJson(noRequire));
});

test("shop.json with an extra top-level key is rejected", () => {
  const origin = "https://shop-file.vet402-unit.test";
  const json = buildProtectShopFileJson({ origin, payTo: SAMPLE_PAY, routes: sampleShopRoutes() });
  const obj = JSON.parse(json) as Record<string, unknown>;
  obj.extra = "nope";
  assert.throws(() => assertProtectShopFileJson(JSON.stringify(obj)), /unknown key/);
});

test("snapshot: items not array is failed not empty registration", async () => {
  const out = await readProtectRegistration("https://listed.example", {
    snapshotUrl: "https://protect.example/snap",
    fetch: async () => new Response(JSON.stringify({ items: {} }), { status: 200 }),
  });
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.reason, "failed");
});

test("snapshot: superseded declarations are not counted", async () => {
  const origin = "https://super.vet402-unit.test";
  const body = {
    items: [
      {
        origin,
        deliveryKey: SAMPLE_PAY,
        declarations: [
          { declarationHash: "0x01" },
          { declarationHash: "0x02", supersededAt: 1 },
          { declarationHash: "0x03", supersededAt: null },
        ],
      },
    ],
  };
  const out = await readProtectRegistration(origin, {
    snapshotUrl: "https://protect.example/snap",
    fetch: async () => new Response(JSON.stringify(body), { status: 200 }),
  });
  assert.equal(out.ok, true);
  if (out.ok) {
    assert.equal(out.view.registered, true);
    assert.equal(out.view.declarationCount, 2);
  }
});

test("flow shows not-on-registry copy constant", () => {
  assert.equal(PROTECT_SIGNUP_NOT_ON_REGISTRY, "Not on the registry now.");
});

test("parseProtectShopRoute rejects empty keys array", () => {
  const origin = "https://shop.example";
  const out = parseProtectShopRoute(
    { method: "GET", path: "/a", keys: [], priceUsd: "0.75", upstreamUrl: "http://127.0.0.1:9/a" },
    origin,
  );
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.error, "keys");
  const json = buildProtectShopFileJson({
    origin,
    payTo: SAMPLE_PAY,
    routes: [{ method: "GET", path: "/a", keys: [], priceUsd: "0.75", upstreamUrl: "http://127.0.0.1:9/a" }],
  });
  assert.throws(() => assertProtectShopFileJson(json), /keys must be a non-empty array/);
});

test("shop.json route key order puts require before upstream", () => {
  const obj = buildProtectShopFileObject({
    origin: "https://shop-file.vet402-unit.test",
    payTo: SAMPLE_PAY,
    routes: sampleShopRoutes({ require: ["city"] }),
  });
  const keys = Object.keys((obj.routes as Record<string, unknown>[])[0]!);
  assert.deepEqual(keys, ["method", "path", "priceUsd", "keys", "require", "upstream"]);
  const noReq = buildProtectShopFileObject({
    origin: "https://shop-file.vet402-unit.test",
    payTo: SAMPLE_PAY,
    routes: sampleShopRoutes(),
  });
  const keys2 = Object.keys((noReq.routes as Record<string, unknown>[])[0]!);
  assert.deepEqual(keys2, ["method", "path", "priceUsd", "keys", "upstream"]);
});

test("signup flow resets origin state when apiUrl changes", () => {
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  assert.doesNotMatch(flow, /const effectiveOrigin = origin \|\| originFromUrl/);
  assert.match(flow, /const effectiveOrigin = originFromUrl \|\| ""/);
  assert.match(flow, /useEffect\(\(\) => \{[\s\S]*\}, \[apiUrl\]\)/);
  assert.match(flow, /setOrigin\(""\)[\s\S]*setRegistration\(null\)[\s\S]*setReadStatus\(""\)/);
});

test("signup flow posts read-402 for invalid URLs instead of local https guard", () => {
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  assert.doesNotMatch(flow, /if \(!originFromUrl\) \{[\s\S]*url must be https\./);
  assert.match(flow, /\/api\/v1\/sellers\/protect\/read-402/);
});

test("signup copy has no semicolons in guide backup line or read status", () => {
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  const copy = readFileSync("src/lib/protect-signup/copy.ts", "utf8");
  const handoff = readFileSync("docs/handoffs/changes/2026-12-31-s13-signup.md", "utf8");
  assert.match(flow, /No 402 was read\. Continue with step 2\./);
  assert.doesNotMatch(flow, /No 402 was read; continue/);
  assert.equal(
    copy.includes(
      "Do not delete the vet402-seller folder. Back it up. It holds the delivery key and order records. If you lose the key you cannot replace it from this page.",
    ),
    true,
  );
  assert.doesNotMatch(copy, /vet402-seller folder; back it up/);
  assert.doesNotMatch(handoff, /r5: step 3 is `open shop\.json`/);
  assert.match(handoff, /step 3 builds shop\.json and an open command/);
  for (const chunk of [copy, flow, handoff]) assert.doesNotMatch(chunk, /; back it up/);
});

test("open guide says JSON above and pre precedes guide list", () => {
  assert.equal(PROTECT_SIGNUP_OPEN_GUIDE[0], "Save the JSON above as shop.json on the machine that will run the seller.");
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  const preAt = flow.indexOf("<pre");
  const guideAt = flow.indexOf("PROTECT_SIGNUP_OPEN_GUIDE.map");
  assert.ok(preAt > 0 && guideAt > preAt);
});

test("signup flow surfaces duplicate routes and shopHiddenReason", () => {
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  assert.match(flow, /const duplicateSig = useMemo/);
  assert.match(flow, /const shopHiddenReason =/);
  assert.match(flow, /Two rows use \$\{duplicateSig\}/);
  assert.match(flow, /\{shopHiddenReason\}/);
  assert.doesNotMatch(flow, /Complete step 2 with a valid HTTPS API URL and payTo to see shop\.json/);
});

test("upstream URL rejects query fragment and same host http", () => {
  const origin = "https://shop.example";
  assert.equal(parseProtectShopUpstreamUrl("http://127.0.0.1:9000/report?", origin), false);
  assert.equal(parseProtectShopUpstreamUrl("http://127.0.0.1:9000/report#x", origin), false);
  assert.equal(parseProtectShopUpstreamUrl("http://shop.example/x", origin), false);
  assert.equal(parseProtectShopUpstreamUrl("http://shop.example:8080/x", origin), true);
  const json = buildProtectShopFileJson({
    origin,
    payTo: SAMPLE_PAY,
    routes: [{ method: "GET", path: "/a", keys: ["k"], priceUsd: "0.75", upstreamUrl: "http://shop.example/y" }],
  });
  assert.throws(() => assertProtectShopFileJson(json), /must not match shop host/);
});

test("duplicate keys in one route are rejected", () => {
  const origin = "https://shop.example";
  const out = parseProtectShopRoute(
    { method: "GET", path: "/a", keys: ["city", "city"], priceUsd: "0.75", upstreamUrl: "http://127.0.0.1:9/a" },
    origin,
  );
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.error, "duplicate_keys");
  const dupReq = parseProtectShopRoute(
    { method: "GET", path: "/a", keys: ["city"], priceUsd: "0.75", upstreamUrl: "http://127.0.0.1:9/a", require: ["city", "city"] },
    origin,
  );
  assert.equal(dupReq.ok, true);
});

test("shop paths must match canonical spelling", () => {
  assert.equal(parseProtectShopPath("/天気"), false);
  assert.equal(suggestedProtectShopPath("/天気"), "/%E5%A4%A9%E6%B0%97");
  assert.equal(parseProtectShopPath("/%E5%A4%A9%E6%B0%97"), true);
  assert.equal(parseProtectShopPath("/a/{id}"), false);
  assert.equal(parseProtectShopPath("/a/../b"), false);
  assert.equal(parseProtectShopPath("/healthz"), false);
  assert.equal(parseProtectShopPath("/.well-known/vet402-protect.json"), false);
  assert.equal(parseProtectShopPath("/report"), true);
  assert.equal(parseProtectShopPath("/report/"), true);
  assert.equal(parseProtectShopPath("/%2F"), true);
});

test("upstream query line is on the signup page", () => {
  assert.equal(PROTECT_SIGNUP_UPSTREAM_QUERY_LINE, "A buyer's GET query reaches this URL as sent.");
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  assert.match(flow, /PROTECT_SIGNUP_UPSTREAM_QUERY_LINE/);
});

test("signup upstream row alert covers query fragment credentials and same host", () => {
  const origin = "https://shop.example";
  const base = {
    method: "GET" as const,
    path: "/report",
    keys: ["city"],
    priceUsd: "0.75",
  };
  for (const upstreamUrl of [
    "http://127.0.0.1:9000/report?",
    "http://127.0.0.1:9000/report#x",
    "http://user:pass@127.0.0.1:9000/a",
    "http://shop.example/x",
  ]) {
    const parsed = parseProtectShopRoute({ ...base, upstreamUrl }, origin);
    assert.equal(parsed.ok, false);
    if (parsed.ok) continue;
    assert.equal(parsed.error, "upstream");
  }
  const okPort = parseProtectShopRoute(
    { ...base, upstreamUrl: "http://shop.example:8080/x" },
    origin,
  );
  assert.equal(okPort.ok, true);
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  assert.match(
    flow,
    /Use an http or https upstream URL on a different host from the public shop\. No query, fragment, username or password\./,
  );
  assert.doesNotMatch(flow, /must not match your public shop origin/);
});

test("signup duplicate keys row alert is separate from key format hint", () => {
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  assert.match(flow, /parsed\.error === "duplicate_keys"/);
  assert.match(flow, /This row repeats a key\. Remove the repeated key\./);
  const origin = "https://shop.example";
  const emptyKeys = parseProtectShopRoute(
    { method: "GET", path: "/report", keys: [], priceUsd: "0.75", upstreamUrl: "http://127.0.0.1:9/a" },
    origin,
  );
  assert.equal(emptyKeys.ok, false);
  if (!emptyKeys.ok) assert.equal(emptyKeys.error, "keys");
});

test("signup read-402 handlers ignore stale responses after apiUrl changes", () => {
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  assert.match(flow, /const apiUrlRef = useRef\(apiUrl\)/);
  assert.match(flow, /apiUrlRef\.current = apiUrl[\s\S]*\[apiUrl\]/);
  const guard = /if \(apiUrlRef\.current !== sentUrl\) return;/g;
  const hits = flow.match(guard);
  assert.equal(hits?.length, 2);
  assert.match(flow, /const sentUrl = apiUrl;[\s\S]*await postJson[\s\S]*if \(apiUrlRef\.current !== sentUrl\) return;/);
});

test("shop file mirror rejects more than twenty routes", () => {
  const origin = "https://shop-file.vet402-unit.test";
  const routes = Array.from({ length: 21 }, (_, i) => ({
    method: "GET",
    path: `/r${i}`,
    priceUsd: "0.50",
    keys: ["k"],
    upstream: { url: `http://127.0.0.1:9/${i}` },
  }));
  const json = JSON.stringify({ origin, payTo: SAMPLE_PAY, rpcUrlEnv: "BASE_RPC_URL", routes });
  assert.throws(() => assertProtectShopFileJson(json), /routes max 20/);
});

test("read-402 route: oversized JSON body answers like invalid JSON", async () => {
  setEnv("PROTECT_SELLER_SIGNUP_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/sellers/protect/read-402/route");
  const big = `{"url":"https://shop.example/x","pad":"${"a".repeat(70_000)}"}`;
  const res = await POST(
    new NextRequest("http://localhost/api/v1/sellers/protect/read-402", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(big, "utf8")) },
      body: big,
    }),
  );
  assert.equal(res.status, 400);
  const body = (await res.json()) as { message?: string };
  assert.equal(body.message, "Invalid JSON.");
});

test("relay readCappedText rejects bodies larger than the cap", async () => {
  const { readCappedText, PROTECT_SIGNUP_RELAY_MAX_BODY } = await import("@/lib/protect-signup/relay");
  const big = "x".repeat(PROTECT_SIGNUP_RELAY_MAX_BODY + 1);
  const res = new Response(big, { headers: { "content-length": String(big.length) } });
  assert.equal(await readCappedText(res, PROTECT_SIGNUP_RELAY_MAX_BODY), null);
});

test("read-402 route: empty body answers invalid JSON", async () => {
  setEnv("PROTECT_SELLER_SIGNUP_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/sellers/protect/read-402/route");
  const res = await POST(
    new NextRequest("http://localhost/api/v1/sellers/protect/read-402", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "0" },
      body: "",
    }),
  );
  assert.equal(res.status, 400);
  const body = (await res.json()) as { message?: string };
  assert.equal(body.message, "Invalid JSON.");
});

test("signup flow: oversized API JSON becomes the generic error", async () => {
  const { parseProtectSignupApiResponse } = await import("@/lib/protect-signup/api-response");
  const { PROTECT_SIGNUP_GENERIC_ERROR } = await import("@/lib/protect-signup/copy");
  const { PROTECT_SIGNUP_READ402_MAX_BODY_BYTES } = await import("@/lib/protect-signup/request-body");
  const marker = "UPSTREAM_SECRET_MARKER";
  const big = JSON.stringify({ message: marker, pad: "a".repeat(PROTECT_SIGNUP_READ402_MAX_BODY_BYTES) });
  assert.ok(Buffer.byteLength(big) > PROTECT_SIGNUP_READ402_MAX_BODY_BYTES);
  const res = new Response(big, {
    status: 200,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(big)) },
  });
  const out = await parseProtectSignupApiResponse(res);
  assert.equal(out.ok, false);
  assert.equal(out.data.message, PROTECT_SIGNUP_GENERIC_ERROR);
  assert.equal(JSON.stringify(out).includes(marker), false);
});

test("signup flow: a small API answer keeps its message, a non-JSON answer becomes the generic error", async () => {
  const { parseProtectSignupApiResponse } = await import("@/lib/protect-signup/api-response");
  const { PROTECT_SIGNUP_GENERIC_ERROR } = await import("@/lib/protect-signup/copy");
  const fine = await parseProtectSignupApiResponse(new Response('{"message":"fine"}', { status: 200 }));
  assert.equal(fine.ok, true);
  assert.equal(fine.data.message, "fine");
  const refused = await parseProtectSignupApiResponse(new Response('{"message":"no"}', { status: 400 }));
  assert.equal(refused.ok, false);
  assert.equal(refused.data.message, "no");
  const broken = await parseProtectSignupApiResponse(new Response("not-json", { status: 200 }));
  assert.equal(broken.ok, false);
  assert.equal(broken.data.message, PROTECT_SIGNUP_GENERIC_ERROR);
});

test("read-402 route: a body larger than its declared length is still capped", async () => {
  setEnv("PROTECT_SELLER_SIGNUP_ENABLED", "true");
  const { POST } = await import("@/app/api/v1/sellers/protect/read-402/route");
  const marker = "BODY_SECRET_MARKER";
  const res = await POST(
    new NextRequest("http://localhost/api/v1/sellers/protect/read-402", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "100" },
      body: JSON.stringify({ url: marker, pad: "a".repeat(70_000) }),
    }),
  );
  assert.equal(res.status, 400);
  const text = await res.text();
  assert.equal((JSON.parse(text) as { message?: string }).message, "Invalid JSON.");
  assert.equal(text.includes(marker), false);
});

test("signup copy: key changes go by email until the registry opens them, and the money lines sit by their fields", async () => {
  const c = await import("@/lib/protect-signup/copy");
  const { PROTECT_SELLER_KEY_CHANGES_OPEN } = await import("@/lib/protect-signup/config");
  assert.equal(PROTECT_SELLER_KEY_CHANGES_OPEN, false);
  assert.equal(c.protectSignupRotateRevokeLine(false), "To rotate or revoke a delivery key, email support@vet402.com.");
  assert.match(c.protectSignupRotateRevokeLine(true), /run rotate or revoke from @vet402\/protect-seller, or email support@vet402\.com\.$/);
  const flow = readFileSync("src/components/protect-signup/ProtectSignupFlow.tsx", "utf8");
  const at = (needle: string) => {
    const i = flow.lastIndexOf(needle);
    assert.ok(i > 0, needle);
    return i;
  };
  assert.ok(at("payTo (USDC on Base)") < at("{PROTECT_SIGNUP_PAY_TO_LINE}") && at("{PROTECT_SIGNUP_PAY_TO_LINE}") < at("{PROTECT_SIGNUP_PRICE_LINE}"));
  assert.ok(at("Price (USD per call)") < at("{PROTECT_SIGNUP_PRICE_LINE}") && at("{PROTECT_SIGNUP_PRICE_LINE}") < at("Inner server URL (upstream)"));
  assert.ok(flow.includes("protectSignupRotateRevokeLine(PROTECT_SELLER_KEY_CHANGES_OPEN)"));
});
