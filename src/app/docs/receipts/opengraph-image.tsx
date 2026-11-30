import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { DOCS_RECEIPTS_DESCRIPTION, DOCS_RECEIPTS_TITLE } from "@/lib/docs/receipts-page-text";

const og = buildStaticRouteOg(DOCS_RECEIPTS_TITLE, DOCS_RECEIPTS_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;
