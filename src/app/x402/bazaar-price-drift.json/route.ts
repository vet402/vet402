import { readBazaarPriceDriftFromEnv } from "@/lib/observatory/bazaar-price-drift";
import {
  DRIFT_MEASUREMENT_TECHNIQUE,
  DRIFT_PAGE_DESCRIPTION,
  DRIFT_PAGE_TITLE,
  DRIFT_PATH,
} from "@/lib/observatory/bazaar-price-drift-copy";
import { DATA_LICENSE_URL } from "@/lib/seo";
import { SITE_URL } from "@/lib/site-url";
import { logServerErrorSafe } from "@/lib/util/log-safe";

// /x402/bazaar-price-drift の数字の JSON（Dataset の distribution・2026-12-06）。
// retrievedAt は DB を読んだ時刻。cached-reads は使わない（応答の時刻と数字の時刻を食い違わせない・cached-reads.ts の冒頭）。
// CDN の窓は他の公開の読み取りと同じ 300 秒。

export const revalidate = 300;

export async function GET() {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=300",
    "Access-Control-Allow-Origin": "*",
    Link: `<${SITE_URL}${DRIFT_PATH}>; rel="describedby"`,
  };
  try {
    const retrievedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const drift = await readBazaarPriceDriftFromEnv();
    if (!drift) {
      return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers });
    }
    const body = {
      name: DRIFT_PAGE_TITLE,
      description: DRIFT_PAGE_DESCRIPTION,
      measurementTechnique: DRIFT_MEASUREMENT_TECHNIQUE,
      html: `${SITE_URL}${DRIFT_PATH}`,
      license: DATA_LICENSE_URL,
      retrievedAt,
      ...drift,
    };
    return new Response(JSON.stringify(body, null, 2) + "\n", { headers });
  } catch (error) {
    logServerErrorSafe("x402.bazaar-price-drift.json", error);
    return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers });
  }
}
