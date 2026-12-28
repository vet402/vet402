// /errors/<slug>.md の実体（next.config.ts の rewrites）。[slug] の頁と同じ正典から出す。
import { markdownResponse } from "@/lib/markdown/response";
import { readDecoration } from "@/lib/public/records-read";
import { PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";
import { x402ErrorBySlug, x402ErrorPath } from "@/lib/x402-errors/catalog";
import { getX402ErrorCountsCached } from "@/lib/x402-errors/counts";
import { renderX402ErrorMarkdown } from "@/lib/x402-errors/markdown";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const error = x402ErrorBySlug((await params).slug);
  if (!error) return new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const counts = await readDecoration(() => getX402ErrorCountsCached(), null);
  return markdownResponse(renderX402ErrorMarkdown(error, counts), PUBLIC_READ_REVALIDATE, x402ErrorPath(error.slug));
}
