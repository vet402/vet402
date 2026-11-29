import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { OBSERVATORY_OG_DESCRIPTION, OBSERVATORY_OG_TITLE } from "@/lib/og/observatory-copy";

const og = buildStaticRouteOg(OBSERVATORY_OG_TITLE, OBSERVATORY_OG_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;