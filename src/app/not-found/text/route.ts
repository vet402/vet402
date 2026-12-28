import { NOT_FOUND_TEXT } from "@/lib/front-door/not-found-text";

export const dynamic = "force-dynamic";

/** 無い道の答え（Accept に text/html が無い相手）。どのメソッドでも 404。next.config の fallback から来る。 */
function notFoundText() {
  return new Response(NOT_FOUND_TEXT, {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", Vary: "Accept" },
  });
}
export const GET = notFoundText;
export const POST = notFoundText;
export const PUT = notFoundText;
export const PATCH = notFoundText;
export const DELETE = notFoundText;
export const OPTIONS = notFoundText;
export function HEAD() {
  const res = notFoundText();
  return new Response(null, { status: res.status, headers: res.headers });
}
