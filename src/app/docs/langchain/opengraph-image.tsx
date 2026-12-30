import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { DOCS_LANGCHAIN_DESCRIPTION, DOCS_LANGCHAIN_TITLE } from "@/lib/docs/langchain-page-text";

const og = buildStaticRouteOg(DOCS_LANGCHAIN_TITLE, DOCS_LANGCHAIN_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;
