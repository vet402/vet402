import { coreOpenApi } from "@/lib/docs/openapi-core";
import { servedOpenApi } from "@/lib/docs/served-openapi";

/** 6 口だけの短い openapi（2026-12-28）。AI が 1 回で読める大きさにする。 */
export const dynamic = "force-static";

export function GET() {
  return Response.json(coreOpenApi(servedOpenApi()), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}
