import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { SELLERS_INDEX_OG_DESCRIPTION, SELLERS_INDEX_OG_TITLE } from "@/lib/og/scored-route-og";

const og = buildStaticRouteOg(SELLERS_INDEX_OG_TITLE, SELLERS_INDEX_OG_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;
