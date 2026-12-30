import { markdownResponse } from "@/lib/markdown/response";
import { renderX402PaymentTimeoutRetryMarkdown } from "@/lib/markdown/public-pages";

export async function GET() {
  return markdownResponse(renderX402PaymentTimeoutRetryMarkdown(), undefined, "/x402/x402-payment-timed-out-retry");
}