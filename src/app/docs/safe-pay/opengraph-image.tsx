import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { DOCS_SAFE_PAY_DESCRIPTION, DOCS_SAFE_PAY_TITLE } from "@/lib/docs/safe-pay-page-text";

const og = buildStaticRouteOg(DOCS_SAFE_PAY_TITLE, DOCS_SAFE_PAY_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;
