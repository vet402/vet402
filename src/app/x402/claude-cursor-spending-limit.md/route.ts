import { markdownResponse } from "@/lib/markdown/response";
import { renderClaudeCursorSpendingLimitMarkdown } from "@/lib/markdown/public-pages";

export async function GET() {
  return markdownResponse(renderClaudeCursorSpendingLimitMarkdown(), undefined, "/x402/claude-cursor-spending-limit");
}