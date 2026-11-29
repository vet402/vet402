"use server";

import { checkApiUrl, type CheckJson } from "@/lib/verdict/fetch-check";
import { verdictCheckOrigin } from "@/lib/verdict/request-origin";
import { previewRouteBlockedInProduction } from "@/lib/verdict/preview-gate";

export type PreviewCheckResult =
  | { ok: true; body: CheckJson; checkApiUrl: string; checkedUrl: string }
  | { ok: false; error: "blocked" | "invalid_url" | "rate_limit" | "unavailable" };

export async function previewCheckHttpsUrl(raw: string): Promise<PreviewCheckResult> {
  if (previewRouteBlockedInProduction()) return { ok: false, error: "blocked" };
  let httpsUrl: string;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:") return { ok: false, error: "invalid_url" };
    httpsUrl = u.href;
  } catch {
    return { ok: false, error: "invalid_url" };
  }
  const origin = await verdictCheckOrigin();
  const target = checkApiUrl(origin, httpsUrl);
  try {
    const res = await fetch(target, { headers: { accept: "application/json" }, cache: "no-store" });
    if (res.status === 429) return { ok: false, error: "rate_limit" };
    if (!res.ok) return { ok: false, error: "unavailable" };
    const body = (await res.json()) as CheckJson;
    return { ok: true, body, checkApiUrl: target, checkedUrl: httpsUrl };
  } catch {
    return { ok: false, error: "unavailable" };
  }
}