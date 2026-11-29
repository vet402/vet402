import { buildStaticRouteOg } from "@/lib/og/static-route-og";
import { GLOSSARY_OG_DESCRIPTION, GLOSSARY_OG_TITLE } from "@/lib/og/glossary-copy";

const og = buildStaticRouteOg(GLOSSARY_OG_TITLE, GLOSSARY_OG_DESCRIPTION);
export const alt = og.alt;
export const size = og.size;
export const contentType = og.contentType;
export default og.Image;