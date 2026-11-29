import { headers } from "next/headers";
import { SITE_URL } from "@/lib/site-url";
import { previewCheckApiOrigin } from "@/lib/verdict/preview-api-origin";

/** Same-origin base for server-side fetches to /api/v1/check (sellers pages must not import checkSeller). */
export async function requestOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (!host) return SITE_URL;
  const proto = h.get("x-forwarded-proto") ?? (host.includes("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

/** Request origin, or VET402_PREVIEW_API_ORIGIN on non-production preview routes when set to https. */
export async function verdictCheckOrigin(): Promise<string> {
  return previewCheckApiOrigin(await requestOrigin());
}