import { renderMethodologyMarkdown } from "@/lib/markdown/public-pages";
import { markdownResponse } from "@/lib/markdown/response";

export const dynamic = "force-static";

export function GET() {
  return markdownResponse(renderMethodologyMarkdown(), undefined, "/observatory/methodology");
}