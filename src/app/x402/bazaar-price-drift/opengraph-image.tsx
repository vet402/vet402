import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { DRIFT_PAGE_DESCRIPTION, DRIFT_PAGE_TITLE } from "@/lib/observatory/bazaar-price-drift-copy";

const og = buildStaticRouteOg(DRIFT_PAGE_TITLE, DRIFT_PAGE_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;
