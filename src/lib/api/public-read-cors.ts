// D3: key-less public GET reads that browsers may call cross-origin (no cookies).
// Same posture as MCP (2026-11-22): allow-origin * without credentials.

export const PUBLIC_READ_CORS_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, accept",
  "Access-Control-Expose-Headers":
    "retry-after, ratelimit-limit, ratelimit-remaining, ratelimit-reset, vet402-signature, x-vet402-key",
  "Access-Control-Max-Age": "86400",
};

export function mergePublicReadCorsHeaders(headers: Record<string, string>): Record<string, string> {
  const out = { ...headers, ...PUBLIC_READ_CORS_HEADERS };
  delete out["access-control-allow-credentials"];
  delete out["Access-Control-Allow-Credentials"];
  return out;
}

export function applyPublicReadCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(PUBLIC_READ_CORS_HEADERS)) headers.set(k, v);
  headers.delete("access-control-allow-credentials");
  return new Response(response.body, { status: response.status, headers });
}

export function publicReadOptionsResponse(): Response {
  return new Response(null, { status: 204, headers: { ...PUBLIC_READ_CORS_HEADERS } });
}