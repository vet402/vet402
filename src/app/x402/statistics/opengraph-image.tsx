import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { STATISTICS_PAGE_DESCRIPTION, STATISTICS_PAGE_TITLE } from "@/lib/x402/statistics-sections";

const og = buildStaticRouteOg(STATISTICS_PAGE_TITLE, STATISTICS_PAGE_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;