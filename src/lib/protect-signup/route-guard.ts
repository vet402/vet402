import { protectSellerSignupEnabled } from "@/lib/protect-signup/config";

export function protectSignupDisabledResponse(): Response {
  return new Response(null, { status: 404 });
}

export function assertProtectSignupEnabled(): Response | null {
  if (!protectSellerSignupEnabled()) return protectSignupDisabledResponse();
  return null;
}

export function protectSignupMethodNotAllowed(): Response {
  const off = assertProtectSignupEnabled();
  if (off) return off;
  return new Response(null, {
    status: 405,
    headers: { Allow: "POST", "Cache-Control": "no-store" },
  });
}