import { CHECK_SELLER } from "@/components/site/x402-answers";
import { buildStaticRouteOg } from "@/lib/og/static-route-og";

const og = buildStaticRouteOg(CHECK_SELLER.title, CHECK_SELLER.description);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;