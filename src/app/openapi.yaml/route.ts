import { servedOpenApiText } from "@/lib/docs/served-openapi";

/**
 * Serve the machine-readable API contract at https://vet402.com/openapi.yaml.
 *
 * 2026-08-13 UX監査L3: 404 JSON も docs も「schema at docs/openapi.yaml」と案内するのに、実装者がまず叩く
 * この URL が 404 だった。正典は docs/openapi.yaml のまま、ビルド時に一度読んで配る。
 * 2026-12-28: 社内向けの注釈行と、旗が下りていて呼べない口は配らない（src/lib/docs/served-openapi.ts）。
 */
export const dynamic = "force-static";

export function GET() {
  return new Response(servedOpenApiText(), {
    headers: {
      "content-type": "application/yaml; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}
