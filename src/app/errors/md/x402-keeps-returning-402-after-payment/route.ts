// /errors/x402-keeps-returning-402-after-payment.md の実体（next.config.ts の rewrites）。頁と同じ正典から出す。
import { markdownResponse } from "@/lib/markdown/response";
import { PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";
import { readDecoration } from "@/lib/public/records-read";
import { getX402ErrorCountsCached } from "@/lib/x402-errors/counts";
import { renderStill402Markdown, STILL_402_PATH } from "@/lib/x402-errors/still-402";

export const dynamic = "force-dynamic";

export async function GET() {
  const counts = await readDecoration(() => getX402ErrorCountsCached(), null);
  return markdownResponse(renderStill402Markdown(counts), PUBLIC_READ_REVALIDATE, STILL_402_PATH);
}
