import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { IMPACT_OG_DESCRIPTION, IMPACT_OG_TITLE } from "@/lib/og/impact-copy";

const og = buildStaticRouteOg(IMPACT_OG_TITLE, IMPACT_OG_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;