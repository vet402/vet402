import { CHECK_SELLER } from "@/components/site/x402-answers";
import { buildStaticRouteOg } from "@/lib/og/static-route-og";

// HTML title and H1 keep the question. The PNG uses this line because og-card rejects guarantee words.
const CHECK_SELLER_OG_TITLE = "Check an x402 seller before your agent pays";

const og = buildStaticRouteOg(CHECK_SELLER_OG_TITLE, CHECK_SELLER.description);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;