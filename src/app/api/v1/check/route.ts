import { NextRequest } from "next/server";
export { handleCheck } from "@/lib/api/check-handler";
import { handleKeylessCheckRoute } from "@/lib/api/keyless-check-route";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { withReadBatching } from "@/lib/db/read-batch";
import { PUBLIC_READ_CORS_HEADERS } from "@/lib/api/public-read-cors";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  const answer = () => handleKeylessCheckRoute(request, "rest:check");
  // A request that carries a payment is read one statement at a time, as before.
  const carriesPayment = request.headers.has("payment-signature") || request.headers.has("x-payment");
  return carriesPayment ? answer() : withReadBatching(answer);
}
export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      ...PUBLIC_READ_CORS_HEADERS,
      "Access-Control-Allow-Headers": "payment-signature, authorization, content-type, accept, access-control-expose-headers",
    },
  });
}
const __disallowed = exportDisallowedMethodHandlers(["GET", "OPTIONS"]);
export const { POST, PUT, PATCH, DELETE } = __disallowed;
export const HEAD = headFromGet(GET);
