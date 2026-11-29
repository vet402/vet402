import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { DOCS_MCP_OG_DESCRIPTION, DOCS_MCP_OG_TITLE } from "@/lib/og/docs-copy";

const og = buildStaticRouteOg(DOCS_MCP_OG_TITLE, DOCS_MCP_OG_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;