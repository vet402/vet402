import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { SIGNUP_OG_DESCRIPTION, SIGNUP_OG_TITLE } from "@/lib/og/scored-route-og";

const og = buildStaticRouteOg(SIGNUP_OG_TITLE, SIGNUP_OG_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;
