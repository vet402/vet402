import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { FOR_TYPE_PAGES } from "@/lib/for-types/content";

const page = FOR_TYPE_PAGES["agent-developers"];
const og = buildStaticRouteOg(page.title, page.description);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;
