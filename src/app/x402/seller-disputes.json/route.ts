import { readSellerDisputesFromEnv } from "@/lib/observatory/seller-disputes-public";
import {
  DISPUTES_MEASUREMENT_TECHNIQUE,
  DISPUTES_PAGE_DESCRIPTION,
  DISPUTES_PAGE_TITLE,
  DISPUTES_PATH,
} from "@/lib/observatory/seller-disputes";
import { DATA_LICENSE_URL } from "@/lib/seo";
import { SITE_URL } from "@/lib/site-url";
import { logServerErrorSafe } from "@/lib/util/log-safe";

// /x402/seller-disputes の JSON（Dataset の distribution・2026-12-06）。
// retrievedAt は DB を読んだ時刻。cached-reads は使わない（bazaar-price-drift.json と同じ）。CDN の窓は 300 秒。
// 出すのは正典（seller-disputes.ts）の項目と今の数だけ。売り手の文面・メールアドレス・人名は正典に無い。

export const revalidate = 300;

export async function GET() {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=300",
    "Access-Control-Allow-Origin": "*",
    Link: `<${SITE_URL}${DISPUTES_PATH}>; rel="describedby"`,
  };
  try {
    const read = await readSellerDisputesFromEnv();
    if (!read) {
      return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers });
    }
    const body = {
      name: DISPUTES_PAGE_TITLE,
      description: DISPUTES_PAGE_DESCRIPTION,
      measurementTechnique: DISPUTES_MEASUREMENT_TECHNIQUE,
      html: `${SITE_URL}${DISPUTES_PATH}`,
      license: DATA_LICENSE_URL,
      retrievedAt: read.readAt,
      disputes: read.disputes.map((d) => ({
        ...d,
        decisionUrl: `${SITE_URL}${d.decisionHref}`,
      })),
    };
    return new Response(JSON.stringify(body, null, 2) + "\n", { headers });
  } catch (error) {
    logServerErrorSafe("x402.seller-disputes.json", error);
    return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers });
  }
}
