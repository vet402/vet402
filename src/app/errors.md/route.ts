import { markdownResponse } from "@/lib/markdown/response";
import { X402_ERRORS_PATH } from "@/lib/x402-errors/catalog";
import { renderX402ErrorsMarkdown } from "@/lib/x402-errors/markdown";

export const revalidate = 3600;

export function GET() {
  return markdownResponse(renderX402ErrorsMarkdown(), undefined, X402_ERRORS_PATH);
}
