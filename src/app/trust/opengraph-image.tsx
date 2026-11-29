import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { TRUST_METADATA_DESCRIPTION, TRUST_METADATA_TITLE } from "@/lib/trust/trust-page-copy";

const og = buildStaticRouteOg(TRUST_METADATA_TITLE, TRUST_METADATA_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;
