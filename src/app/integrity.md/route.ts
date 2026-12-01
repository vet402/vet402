import { renderIntegrityMarkdown } from "@/lib/markdown/public-pages";
import { markdownResponse } from "@/lib/markdown/response";

export const dynamic = "force-dynamic";

export function GET() {
  return markdownResponse(renderIntegrityMarkdown(new Date()), undefined, "/integrity");
}