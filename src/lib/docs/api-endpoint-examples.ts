import type { ApiDocEndpoint } from "@/lib/docs/api-endpoints-data";
import { QUICKSTART_TYPESCRIPT } from "@/lib/docs/quickstart-snippets";
import { SITE_URL } from "@/lib/site-url";

/** Paths with a documented TypeScript snippet (vet402 SDK or package export only). */
const TYPESCRIPT_BY_ROUTE: Partial<Record<string, string>> = {
  "GET /api/v1/check": QUICKSTART_TYPESCRIPT,
};

const SAMPLE_PATH = (() => {
  const replacers: Array<[RegExp, string]> = [
    [/:agentId/g, "42"],
    [/:address/g, "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"],
    [/:id(?!\.svg)/g, "521e929e-5f89-4603-a964-d1812caf118f"],
    [/:resourceId/g, "baad6a17bfaf57b11c0c1d8cfb0b38d3d01f09736b7d8af2f92f0313ddef8bdb"],
    [/:endpointId/g, "521e929e-5f89-4603-a964-d1812caf118f"],
    [/:month/g, "2026-10"],
    [/:file/g, "latest"],
    [/:trustEventId/g, "00000000-0000-0000-0000-000000000001"],
    [/:host/g, "api.example.com"],
    [/:slug/g, "base"],
    [/:wallet/g, "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"],
  ];
  return (path: string) => {
    let p = path;
    for (const [re, sample] of replacers) p = p.replace(re, sample);
    return p;
  };
})();

/**
 * Doc curl examples that need `Authorization: Bearer $VET402_API_KEY`.
 * Derived from `src/app/api/.../route.ts` handlers that call `authenticateApiRequest`
 * or `authorizeApiRequest` in `src/lib/api/guard.ts` (the latter wraps the former).
 * Omitted: routes that answer without a key when Authorization is absent (for example
 * `GET /api/v1/resources/:resourceId/decision` in admit() of
 * `src/app/api/v1/resources/[resourceId]/decision/route.ts`).
 */
const API_DOC_API_KEY_ROUTES: ReadonlySet<string> = new Set([
  "DELETE /api/v1/observatory/watch",
  "DELETE /api/v1/watchlist/:id",
  "DELETE /api/v1/webhooks/:id",
  "GET /api/v1/agents/:agentId/history",
  "GET /api/v1/agents/:agentId/score",
  "GET /api/v1/graph/payto/:address",
  "GET /api/v1/guarantee/quote",
  "GET /api/v1/observatory/watch",
  "GET /api/v1/payees/:address/history-flags",
  "GET /api/v1/payees/:address/score",
  "GET /api/v1/payees/:address/verdict-fast",
  "GET /api/v1/wallets/:address/score",
  "GET /api/v1/watchlist",
  "GET /api/v1/webhooks",
  "POST /api/v1/events/:trustEventId/outcome",
  "POST /api/v1/observatory/watch",
  "POST /api/v1/payments/x402",
  "POST /api/v1/scores/batch",
  "POST /api/v1/watchlist",
  "POST /api/v1/webhooks",
]);

const CURL_AUTH_HEADER = `Authorization: Bearer $VET402_API_KEY`;

export function apiDocRouteRequiresApiKey(ep: Pick<ApiDocEndpoint, "method" | "path">): boolean {
  return API_DOC_API_KEY_ROUTES.has(routeKey(ep));
}

/** @internal Tests compare this table with route.ts scans. */
export const API_DOC_API_KEY_ROUTES_FOR_TEST = API_DOC_API_KEY_ROUTES;

const CURL_QUERY: Partial<Record<string, string>> = {
  "GET /api/v1/check": `?url=${encodeURIComponent("https://api.exa.ai/search")}`,
  "GET /api/v1/decision": `?url=${encodeURIComponent("https://api.example.com/x402")}`,
  "GET /api/v1/find": `?url=${encodeURIComponent("https://api.example.com/v1/weather")}`,
  "GET /api/v1/diagnose": `?url=${encodeURIComponent("https://seller.example/paid")}`,
  "GET /api/v1/resolve": `?q=${encodeURIComponent("https://api.exa.ai/search")}`,
  "GET /api/v1/payees/verify": `?wallet=0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045&name=Acme%20API`,
  "GET /api/v1/agents/verify": `?agentId=42&name=Acme%20Agent`,
  "GET /api/v1/census/summary": `?chain=eip155:8453&window=30d`,
  "GET /api/v1/resources/:resourceId/decision": `?role=payer`,
};

function routeKey(ep: Pick<ApiDocEndpoint, "method" | "path">): string {
  return `${ep.method} ${ep.path.split("?", 1)[0]}`;
}

/** True when the right-hand example column should render (copyable request and/or response). */
export function endpointHasExamples(ep: ApiDocEndpoint): boolean {
  if (ep.curl) return true;
  if (ep.request) return true;
  return hasStructuredResponse(ep.response);
}

function hasStructuredResponse(response: string): boolean {
  const t = response.trim();
  if (t.startsWith("Same as ")) return false;
  if (t === "image/svg+xml" || t.startsWith("text/csv")) return false;
  if (/^HTTP \d/.test(t) && !t.includes("{")) return false;
  if (t.startsWith("{") || t.startsWith("[") || t.startsWith("//") || t.startsWith("#")) return true;
  if (t.includes("{") || (t.includes(",") && t.includes("\n"))) return true;
  return false;
}

export function apiDocTypescript(ep: Pick<ApiDocEndpoint, "method" | "path">): string | undefined {
  return TYPESCRIPT_BY_ROUTE[routeKey(ep)];
}

export function apiDocCurl(ep: ApiDocEndpoint): string {
  if (ep.curl) return ep.curl;
  const base = routeKey(ep);
  const needsAuth = apiDocRouteRequiresApiKey(ep);
  const pathPart = SAMPLE_PATH(ep.path.split("?", 1)[0]!);
  const query =
    ep.path.includes("?") ? `?${ep.path.split("?", 2)[1]}` : (CURL_QUERY[base] ?? CURL_QUERY[`${ep.method} ${ep.path}`] ?? "");
  const url = `${SITE_URL}${pathPart}${query}`;
  const authGet = needsAuth ? ` -H "${CURL_AUTH_HEADER}"` : "";
  const authLine = needsAuth ? ` \\\n  -H "${CURL_AUTH_HEADER}"` : "";
  if (ep.method === "GET") return `curl -sL${authGet} "${url}"`;
  if (ep.method === "DELETE") return `curl -sL -X DELETE "${url}"${authLine}`;
  if (ep.method === "POST" && ep.request) {
    const body = ep.request.trim().replace(/\n/g, " ");
    return `curl -sL -X POST "${url}"${authLine} \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`;
  }
  if (ep.method === "POST") {
    return `curl -sL -X POST "${url}"${authLine} \\\n  -H "Content-Type: application/json"`;
  }
  return `curl -sL${authGet} "${url}"`;
}

export function apiDocResponseCode(ep: ApiDocEndpoint): string {
  return ep.response.trim();
}