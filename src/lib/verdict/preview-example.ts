import { unstable_cache } from "next/cache";
import { getHomeExampleCached } from "@/lib/observatory/home-example";
import { fetchCheckJson } from "@/lib/verdict/fetch-check";
import { SITE_URL } from "@/lib/site-url";
import { verdictCheckOrigin } from "@/lib/verdict/request-origin";

async function pickFromDeliveryFeed(origin: string): Promise<string | null> {
  try {
    const res = await fetch(`${origin}/api/v1/delivery/sellers.json?min_delivered=1`, {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { rows?: { url?: string; delivered_30d?: number }[] };
    const row = (body.rows ?? []).find((r) => typeof r.url === "string" && (r.delivered_30d ?? 0) > 0);
    return row?.url ?? null;
  } catch {
    return null;
  }
}

async function readPreviewExampleUrl(): Promise<string | null> {
  const origin = await verdictCheckOrigin().catch(() => SITE_URL);
  const home = await getHomeExampleCached().catch(() => null);
  if (home?.receipt.url) {
    const check = await fetchCheckJson(home.receipt.url, origin);
    if (check?.recommendation === "ALLOW") return home.receipt.url;
  }
  const fromFeed = await pickFromDeliveryFeed(origin);
  if (fromFeed) {
    const check = await fetchCheckJson(fromFeed, origin);
    if (check?.recommendation === "ALLOW") return fromFeed;
  }
  return null;
}

const cached = unstable_cache(readPreviewExampleUrl, ["preview:check-example:v1"], {
  revalidate: 3600,
});

export function getPreviewCheckExampleUrl(): Promise<string | null> {
  return cached();
}