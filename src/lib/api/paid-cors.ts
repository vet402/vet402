// Cross-origin browser access for keyless paid HTTP routes (pay-browser).
// Allow-origin * without credentials; merge each route's expose list with payment headers.

import { NextRequest } from "next/server";

/** @x402/fetch up to 2.33.0 and @x402/axios up to 2.32.0 put Access-Control-Expose-Headers on the paid request itself. */
export const PAID_CORS_ALLOW_HEADERS =
  "payment-signature, authorization, content-type, accept, access-control-expose-headers";

/** Every paid route must expose these names for browser clients; routes keep their own extras. */
const PAID_CORS_ALWAYS_EXPOSE =
  "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Payment-Status, retry-after, ratelimit-limit, ratelimit-remaining, ratelimit-reset, vet402-signature, x-vet402-key";

const PAID_CORS_ON_RESPONSE: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Max-Age": "86400",
};

export function mergePaidExposeHeaders(existing: string | null | undefined): string {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    for (const part of raw.split(",")) {
      const name = part.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
  };
  if (existing) add(existing);
  add(PAID_CORS_ALWAYS_EXPOSE);
  return out.join(", ");
}

export function applyPaidCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(PAID_CORS_ON_RESPONSE)) headers.set(k, v);
  headers.set("Access-Control-Expose-Headers", mergePaidExposeHeaders(headers.get("Access-Control-Expose-Headers")));
  headers.delete("access-control-allow-credentials");
  headers.delete("Access-Control-Allow-Credentials");
  return new Response(response.body, { status: response.status, headers });
}

export function paidCorsOptionsResponse(allowMethods: string): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...PAID_CORS_ON_RESPONSE,
      "Access-Control-Allow-Methods": allowMethods,
      "Access-Control-Allow-Headers": PAID_CORS_ALLOW_HEADERS,
      "Access-Control-Expose-Headers": mergePaidExposeHeaders(null),
    },
  });
}

/** Wrap a route handler so every answer (including errors) carries paid CORS. */
export async function withPaidCors(
  request: NextRequest,
  handler: (request: NextRequest) => Promise<Response> | Response,
): Promise<Response> {
  return applyPaidCors(await handler(request));
}
