// ============================================================
// /.well-known/api-catalog (RFC 9727, 2026-11-27 SEO/AEO/LLMO).
// Static linkset: public API, OpenAPI, human docs, MCP and key read routes.
// ============================================================
import { SITE_URL } from "@/lib/site-url";

export const dynamic = "force-static";

export function GET() {
  const body = {
    linkset: [
      // RFC 9727 section 4.1: the catalog itself lists each API with the "item" relation.
      {
        anchor: `${SITE_URL}/.well-known/api-catalog`,
        item: [
          { href: `${SITE_URL}/api/v1` },
          { href: `${SITE_URL}/api/v1/check` },
          { href: `${SITE_URL}/api/v1/observatory/state` },
          { href: `${SITE_URL}/mcp` },
        ],
      },
      {
        anchor: `${SITE_URL}/api/v1`,
        "service-desc": [
          { href: `${SITE_URL}/openapi.json`, type: "application/json" },
          { href: `${SITE_URL}/openapi.yaml`, type: "application/yaml" },
        ],
        "service-doc": [{ href: `${SITE_URL}/docs/api`, type: "text/html" }],
        status: [{ href: `${SITE_URL}/api/v1/health`, type: "application/json" }],
      },
      {
        anchor: `${SITE_URL}/api/v1/check`,
        "service-desc": [
          { href: `${SITE_URL}/openapi.json`, type: "application/json" },
        ],
        "service-doc": [
          { href: `${SITE_URL}/docs/api`, type: "text/html" },
          { href: `${SITE_URL}/x402/check-a-seller.md`, type: "text/markdown" },
        ],
      },
      {
        anchor: `${SITE_URL}/api/v1/observatory/state`,
        "service-desc": [
          { href: `${SITE_URL}/openapi.json`, type: "application/json" },
        ],
        "service-doc": [
          { href: `${SITE_URL}/observatory/state`, type: "text/html" },
          { href: `${SITE_URL}/x402/statistics.md`, type: "text/markdown" },
        ],
      },
      {
        anchor: `${SITE_URL}/mcp`,
        "service-desc": [{ href: `${SITE_URL}/mcp/server-card`, type: "application/mcp-server-card+json" }],
        "service-doc": [{ href: `${SITE_URL}/docs/mcp`, type: "text/html" }],
      },
    ],
  };
  return new Response(JSON.stringify(body, null, 2) + "\n", {
    headers: {
      "Content-Type": 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
      "Cache-Control": "public, max-age=86400",
    },
  });
}