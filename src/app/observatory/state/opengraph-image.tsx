import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { OBSERVATORY_STATE_OG_DESCRIPTION, OBSERVATORY_STATE_OG_TITLE } from "@/lib/og/observatory-copy";

const og = buildStaticRouteOg(OBSERVATORY_STATE_OG_TITLE, OBSERVATORY_STATE_OG_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;