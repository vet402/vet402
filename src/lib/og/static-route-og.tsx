import { normalizeOgTitle, ogRouteExports, renderOgImage } from "@/lib/og/og-card";

export function buildStaticRouteOg(title: string, description: string) {
  const displayTitle = normalizeOgTitle(title);
  const alt = `${displayTitle}. ${description}`;
  const { size, contentType } = ogRouteExports(alt);
  async function Image() {
    return renderOgImage({ title: displayTitle, description, alt });
  }
  return { Image, alt, size, contentType };
}