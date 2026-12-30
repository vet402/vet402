import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { DOCS_GET_FOUND_DESCRIPTION, DOCS_GET_FOUND_TITLE } from "@/lib/docs/get-found-text";

const og = buildStaticRouteOg(DOCS_GET_FOUND_TITLE, DOCS_GET_FOUND_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;
