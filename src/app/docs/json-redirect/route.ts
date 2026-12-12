import { docsJsonRedirect } from "@/lib/docs/docs-index";

export const dynamic = "force-dynamic";

/** Non-HTML clients of /docs are rewritten here. The body is the destination path. */
export function GET() {
  return docsJsonRedirect();
}

export function HEAD() {
  return docsJsonRedirect();
}
