import { NextRequest } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { errorBody } from "@/lib/api/error-body";
import { apiMethodNotAllowed } from "@/lib/api/method-not-allowed";
import { readProtectSignupRequestBody } from "@/lib/protect-signup/request-body";
import { sellerSetupEnabled } from "@/lib/seller-setup/config";
import { handleSellerSetupPost } from "@/lib/seller-setup/handle-route";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const off = () => (sellerSetupEnabled() ? null : new Response(null, { status: 404 }));
const disallowed = () => off() ?? apiMethodNotAllowed(["POST"]);

export const GET = disallowed;
export const HEAD = disallowed;
export const PUT = disallowed;
export const PATCH = disallowed;
export const DELETE = disallowed;
export const OPTIONS = disallowed;

export async function POST(request: NextRequest) {
  const closed = off();
  if (closed) return closed;
  let body: unknown;
  try {
    body = JSON.parse((await readProtectSignupRequestBody(request)) ?? "");
  } catch {
    return Response.json(errorBody({ error: "invalid_body", message: "The body must be JSON with url, for example {\"url\":\"https://api.example.com/v1/quote\",\"method\":\"POST\"}." }), { status: 400, headers: NO_STORE });
  }
  const out = await handleSellerSetupPost(body, getClientIp(request) ?? "unknown");
  if (out.ok) return Response.json(out.body, { headers: NO_STORE });
  return Response.json(errorBody({ error: out.error, message: out.message }), {
    status: out.status,
    headers: { ...NO_STORE, ...(out.retryAfter === undefined ? {} : { "Retry-After": String(out.retryAfter) }) },
  });
}
