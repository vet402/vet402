import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { ABOUT_OG_DESCRIPTION, ABOUT_OG_TITLE } from "@/lib/og/about-copy";

const og = buildStaticRouteOg(ABOUT_OG_TITLE, ABOUT_OG_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;