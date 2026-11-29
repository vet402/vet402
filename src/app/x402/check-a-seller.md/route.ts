import { renderCheckASellerMarkdown } from "@/lib/markdown/public-pages";
import { markdownResponse } from "@/lib/markdown/response";

export const dynamic = "force-static";

export function GET() {
  return markdownResponse(renderCheckASellerMarkdown(), undefined, "/x402/check-a-seller");
}