// ============================================================
// Shared response headers for public page Markdown mirrors.
// 入口: markdownResponse。
// ============================================================
import { SITE_URL } from "@/lib/site-url";

/**
 * Shared response headers for public page Markdown mirrors.
 *
 * 2026-11-29 SEO: each mirror repeats the text of an HTML page, so it names that page as canonical in a
 * Link header (a Markdown file has no <head>). Search engines then fold the .md URL into the HTML page
 * instead of treating the two as duplicates. Readers and agents still get the Markdown body unchanged.
 */
export function markdownResponse(body: string, revalidateSeconds = 3600, canonicalPath?: string): Response {
  const headers: Record<string, string> = {
    "Content-Type": "text/markdown; charset=utf-8",
    "Cache-Control": `public, max-age=${revalidateSeconds}`,
  };
  if (canonicalPath) headers.Link = `<${SITE_URL}${canonicalPath}>; rel="canonical"`;
  return new Response(body.trimEnd() + "\n", { headers });
}
