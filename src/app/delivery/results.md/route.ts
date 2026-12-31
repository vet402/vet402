import { getDeliveryResultsCached } from "@/lib/observatory/cached-reads";
import { renderDeliveryResultsMarkdown } from "@/lib/delivery/delivery-results";
import { DELIVERY_RESULTS_PATH } from "@/lib/delivery/delivery-results-copy";
import { markdownResponse } from "@/lib/markdown/response";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return markdownResponse(renderDeliveryResultsMarkdown(await getDeliveryResultsCached()), 300, DELIVERY_RESULTS_PATH);
  } catch (error) {
    logServerErrorSafe("delivery_results_md", error);
    const res = markdownResponse(renderDeliveryResultsMarkdown(null), 0, DELIVERY_RESULTS_PATH);
    res.headers.set("Cache-Control", "no-store");
    return new Response(res.body, { status: 503, headers: res.headers });
  }
}