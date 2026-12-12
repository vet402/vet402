import { docsJsonRedirect } from "@/lib/docs/docs-index";

export const dynamic = "force-dynamic";

/** JSON clients of /docs are rewritten here. The body is the production 308 document. */
export function GET() {
  return docsJsonRedirect();
}

export function HEAD() {
  return docsJsonRedirect();
}
