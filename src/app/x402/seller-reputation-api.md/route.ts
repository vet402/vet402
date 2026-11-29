import { renderSellerReputationApiMarkdown } from "@/lib/markdown/public-pages";
import { markdownResponse } from "@/lib/markdown/response";

export const dynamic = "force-static";

export function GET() {
  return markdownResponse(renderSellerReputationApiMarkdown(), undefined, "/x402/seller-reputation-api");
}