/** Minimal Workers globals for typecheck without @cloudflare/workers-types. */
declare const caches: { default: CacheStorage };

interface CacheStorage {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface Env {
  VET402_ORIGIN: string;
}

export interface WorkerDeps {
  fetch: typeof fetch;
  cache: CacheStorage;
}

const UA = "vet402-cloudflare-worker-example/0.1";
const MAX_URL_LEN = 2048;
const MAX_PRESIGN_BODY = 64 * 1024;

const PASSTHROUGH_RESPONSE_HEADERS = [
  "content-type",
  "retry-after",
  "cache-control",
  "vet402-signature",
  "server-timing",
] as const;

function jsonError(status: number, message: string): Response {
  return withCors(
    new Response(JSON.stringify({ error: message }), {
      status,
      headers: { "content-type": "application/json" },
    }),
    [],
  );
}

function isHttpsOrigin(origin: string): boolean {
  try {
    return new URL(origin).protocol === "https:";
  } catch {
    return false;
  }
}

function vet402Origin(env: Env): string | null {
  const raw = (env.VET402_ORIGIN ?? "https://vet402.com").trim().replace(/\/$/, "");
  if (!isHttpsOrigin(raw)) {
    return null;
  }
  return raw;
}

export function validateCheckUrl(raw: string | null): { ok: true; url: string } | { ok: false; reason: string } {
  if (raw === null || raw === "") {
    return { ok: false, reason: "missing url query parameter" };
  }
  if (raw.length > MAX_URL_LEN) {
    return { ok: false, reason: "url exceeds maximum length" };
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: "url must be an absolute http or https URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "url must be an absolute http or https URL" };
  }
  return { ok: true, url: raw };
}

function parsePath(url: URL): string {
  const path = url.pathname.replace(/\/$/, "") || "/";
  return path;
}

function allowMethodsForPath(path: string): string[] {
  if (path === "/check") {
    return ["GET", "HEAD", "OPTIONS"];
  }
  if (path === "/check/presign") {
    return ["POST", "OPTIONS"];
  }
  return [];
}

export function cacheMaxAgeSeconds(cacheControl: string | null): number | null {
  if (!cacheControl) {
    return null;
  }
  const parts = cacheControl.split(",").map((p) => p.trim().toLowerCase());
  // A response the origin marks private or no-store is never kept in the shared Worker cache.
  if (parts.some((p) => p === "private" || p === "no-store" || p.startsWith("private="))) {
    return null;
  }
  let maxAge: number | null = null;
  let sMaxAge: number | null = null;
  for (const part of parts) {
    const sm = part.match(/^s-maxage=(\d+)$/);
    if (sm) {
      sMaxAge = Number(sm[1]);
      continue;
    }
    const ma = part.match(/^max-age=(\d+)$/);
    if (ma) {
      maxAge = Number(ma[1]);
    }
  }
  if (sMaxAge !== null) {
    return sMaxAge;
  }
  if (maxAge !== null) {
    return maxAge;
  }
  return null;
}

function collectPassthroughHeaders(headers: Headers): string[] {
  const names: string[] = [];
  headers.forEach((_value, key) => {
    const lower = key.toLowerCase();
    if (PASSTHROUGH_RESPONSE_HEADERS.includes(lower as (typeof PASSTHROUGH_RESPONSE_HEADERS)[number])) {
      names.push(key);
      return;
    }
    if (lower.startsWith("x-vet402-")) {
      names.push(key);
    }
  });
  return names;
}

function withCors(response: Response, exposeNames: string[]): Response {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  if (exposeNames.length > 0) {
    headers.set("Access-Control-Expose-Headers", [...new Set(exposeNames)].join(", "));
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function upstreamHeaders(client: Request, method: string, contentType?: string): Headers {
  const out = new Headers();
  const accept = client.headers.get("accept");
  if (accept) {
    out.set("accept", accept);
  }
  if (contentType) {
    out.set("content-type", contentType);
  }
  out.set("user-agent", UA);
  return out;
}

/** The vet402 path and query the Worker fetched. Vet402-Signature signs this path, not the Worker's own path. */
export const SIGNED_PATH_HEADER = "Vet402-Signed-Path";

function buildProxyResponse(upstream: Response, signedPath: string): Response {
  const expose = [...collectPassthroughHeaders(upstream.headers), SIGNED_PATH_HEADER];
  const headers = new Headers();
  for (const name of expose) {
    const v = upstream.headers.get(name);
    if (v !== null) {
      headers.set(name, v);
    }
  }
  headers.set(SIGNED_PATH_HEADER, signedPath);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Expose-Headers", expose.join(", "));
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

async function proxyGetCheck(
  request: Request,
  env: Env,
  deps: WorkerDeps,
  method: "GET" | "HEAD",
): Promise<Response> {
  const origin = vet402Origin(env);
  if (!origin) {
    return jsonError(500, "VET402_ORIGIN must be https");
  }

  const incoming = new URL(request.url);
  const urls = incoming.searchParams.getAll("url");
  if (urls.length === 0) {
    return jsonError(400, "missing url query parameter");
  }
  if (urls.length > 1) {
    return jsonError(400, "only one url query parameter is allowed");
  }
  const validated = validateCheckUrl(urls[0] ?? null);
  if (!validated.ok) {
    return jsonError(400, validated.reason);
  }

  const signedPath = `/api/v1/check?url=${encodeURIComponent(validated.url)}`;
  const upstreamUrl = `${origin}${signedPath}`;
  const cacheKey = new Request(upstreamUrl, { method: "GET" });

  if (method === "GET") {
    const cached = await deps.cache.match(cacheKey);
    if (cached) {
      return buildProxyResponse(cached, signedPath);
    }
  }

  const upstream = await deps.fetch(upstreamUrl, {
    method,
    headers: upstreamHeaders(request, method),
    redirect: "follow",
  });

  const proxied = buildProxyResponse(upstream, signedPath);

  if (method === "GET" && upstream.status === 200) {
    const ttl = cacheMaxAgeSeconds(upstream.headers.get("cache-control"));
    if (ttl !== null && ttl > 0) {
      const toStore = proxied.clone();
      const h = new Headers(toStore.headers);
      h.set("Cache-Control", `max-age=${ttl}`);
      const storable = new Response(toStore.body, { status: toStore.status, headers: h });
      await deps.cache.put(cacheKey, storable);
    }
  }

  return proxied;
}

async function proxyPresign(request: Request, env: Env, deps: WorkerDeps): Promise<Response> {
  const origin = vet402Origin(env);
  if (!origin) {
    return jsonError(500, "VET402_ORIGIN must be https");
  }

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return jsonError(415, "content-type must be application/json");
  }

  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_PRESIGN_BODY) {
    return jsonError(413, "request body exceeds 64KB limit");
  }

  const signedPath = "/api/v1/check/presign";
  const upstreamUrl = `${origin}${signedPath}`;
  const upstream = await deps.fetch(upstreamUrl, {
    method: "POST",
    headers: upstreamHeaders(request, "POST", "application/json"),
    body,
    redirect: "follow",
  });

  return buildProxyResponse(upstream, signedPath);
}

function optionsResponse(path: string): Response {
  const allow = allowMethodsForPath(path);
  const headers = new Headers({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": allow.filter((m) => m !== "OPTIONS").join(", "),
    "Access-Control-Allow-Headers": "content-type, accept",
    "Access-Control-Max-Age": "86400",
  });
  return new Response(null, { status: 204, headers });
}

function methodNotAllowed(path: string): Response {
  const allow = allowMethodsForPath(path);
  return withCors(
    new Response(JSON.stringify({ error: "method not allowed" }), {
      status: 405,
      headers: {
        "content-type": "application/json",
        Allow: allow.join(", "),
      },
    }),
    [],
  );
}

export async function handle(request: Request, env: Env, deps: WorkerDeps): Promise<Response> {
  const url = new URL(request.url);
  const path = parsePath(url);
  const method = request.method.toUpperCase();

  if (method === "OPTIONS") {
    if (path === "/check" || path === "/check/presign") {
      return optionsResponse(path);
    }
    return jsonError(404, "not found");
  }

  if (path === "/check") {
    if (method === "GET" || method === "HEAD") {
      return proxyGetCheck(request, env, deps, method);
    }
    return methodNotAllowed(path);
  }

  if (path === "/check/presign") {
    if (method === "POST") {
      return proxyPresign(request, env, deps);
    }
    return methodNotAllowed(path);
  }

  return jsonError(404, "not found");
}

export default {
  fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    return handle(request, env, { fetch: globalThis.fetch.bind(globalThis), cache: caches.default });
  },
};