import type { NextRequest } from "next/server";
import { renderDocsMarkdown } from "../pages";
import { RecordsUnavailable } from "../tree";
import { NOT_FOUND_TEXT } from "@/lib/front-door/not-found-text";
import { DOCS_MD_PAGES, TEXT_ONLY_PAGES, type DocsMdPage } from "@/lib/front-door/paths";
import { frontDoorMarkdown } from "@/lib/front-door/text-response";

export const dynamic = "force-dynamic";

/** /docs/<頁>.md（next.config の書き換え）と、Accept: text/markdown の /docs/<頁>（src/proxy.ts）。 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ page: string }> }) {
  const { page } = await params;
  if (!(DOCS_MD_PAGES as readonly string[]).includes(page)) {
    return new Response(NOT_FOUND_TEXT, { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  const canonical = Object.hasOwn(TEXT_ONLY_PAGES, `/docs/${page}`) ? undefined : page === "index" ? "/docs" : `/docs/${page}`;
  try {
    return frontDoorMarkdown(request, await renderDocsMarkdown(page as DocsMdPage), canonical);
  } catch (error) {
    if (!(error instanceof RecordsUnavailable)) throw error;
    return new Response("503. vet402 could not read its records just now. Try again in a minute.\n", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "60" },
    });
  }
}
