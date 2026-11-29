import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { DECISIONS_OG_DESCRIPTION, DECISIONS_OG_TITLE } from "@/lib/og/decisions-copy";

const og = buildStaticRouteOg(DECISIONS_OG_TITLE, DECISIONS_OG_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;