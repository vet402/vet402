import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { HOME_OG_DESCRIPTION, HOME_OG_IMAGE_ALT, HOME_OG_TITLE } from "@/lib/og/home-copy";

const og = buildStaticRouteOg(HOME_OG_TITLE, HOME_OG_DESCRIPTION);
export const alt = HOME_OG_IMAGE_ALT;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;