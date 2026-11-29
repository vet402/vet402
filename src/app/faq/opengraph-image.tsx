import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { FAQ_OG_DESCRIPTION, FAQ_OG_TITLE } from "@/lib/og/faq-copy";

const og = buildStaticRouteOg(FAQ_OG_TITLE, FAQ_OG_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;