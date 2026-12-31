import { NextRequest } from "next/server";
import { errorBody } from "@/lib/api/error-body";
import { apiMethodNotAllowed } from "@/lib/api/method-not-allowed";
import { getClientIp } from "@/lib/api/client-ip";
import { assertProtectSignupEnabled } from "@/lib/protect-signup/route-guard";
import { handleProtectSignupRead402 } from "@/lib/protect-signup/read-402";
import { readProtectSignupRequestBody } from "@/lib/protect-signup/request-body";

export const dynamic = "force-dynamic";

function protectDisallowed(): Response {
  const off = assertProtectSignupEnabled();
  if (off) return off;
  return apiMethodNotAllowed(["POST"]);
}

export const GET = () => protectDisallowed();
export const HEAD = () => protectDisallowed();
export const PUT = () => protectDisallowed();
export const PATCH = () => protectDisallowed();
export const DELETE = () => protectDisallowed();
export const OPTIONS = () => protectDisallowed();

export async function POST(request: NextRequest) {
  const off = assertProtectSignupEnabled();
  if (off) return off;
  const raw = await readProtectSignupRequestBody(request);
  if (raw === null) {
    return Response.json({ message: "Invalid JSON." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ message: "Invalid JSON." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const o = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const url = typeof o.url === "string" ? o.url.trim() : "";
  const method = typeof o.method === "string" ? o.method : undefined;
  const ip = getClientIp(request) ?? "unknown";
  const out = await handleProtectSignupRead402(url, ip, method);
  if (!out.ok) {
    const headers: Record<string, string> = { "Cache-Control": "no-store" };
    if (out.retryAfter !== undefined) headers["Retry-After"] = String(out.retryAfter);
    return Response.json(errorBody({ error: out.error, message: out.message }), { status: out.status, headers });
  }
  return Response.json(
    {
      origin: out.origin,
      http_status: out.httpStatus,
      read_402: out.read_402,
      registration: out.registration,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}