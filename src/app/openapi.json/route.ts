import { servedOpenApi } from "@/lib/docs/served-openapi";

/**
 * JSON twin of /openapi.yaml for OpenAPI Generator and other tools that
 * default to .json. Canonical source remains docs/openapi.yaml.
 */
export const dynamic = "force-static";

export function GET() {
  return Response.json(servedOpenApi(), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}
