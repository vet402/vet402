import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { SITE_URL } from "@/lib/site-url";

export type CheckJson = CheckSellerOutput;

export function checkApiUrl(origin: string, httpsUrl: string): string {
  return `${origin}/api/v1/check?url=${encodeURIComponent(httpsUrl)}`;
}

export async function fetchCheckJson(
  httpsUrl: string,
  origin: string = SITE_URL,
): Promise<CheckJson | null> {
  const target = checkApiUrl(origin, httpsUrl);
  try {
    const res = await fetch(target, {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as CheckJson;
  } catch {
    return null;
  }
}