import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { PRICING_OG_DESCRIPTION, PRICING_OG_TITLE } from "@/lib/og/pricing-copy";

const og = buildStaticRouteOg(PRICING_OG_TITLE, PRICING_OG_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;