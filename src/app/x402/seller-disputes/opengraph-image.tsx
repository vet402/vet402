import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { DISPUTES_PAGE_DESCRIPTION, DISPUTES_PAGE_TITLE } from "@/lib/observatory/seller-disputes";

const og = buildStaticRouteOg(DISPUTES_PAGE_TITLE, DISPUTES_PAGE_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;
