import { renderOgImage, ogRouteExports, type OgCardInput } from "@/lib/og/og-card";

/** Shared opengraph-image default export for static pages (title/description from page copy module). */
export function createStaticOgImage(copy: OgCardInput) {
  const { alt, size, contentType } = ogRouteExports(copy.alt);
  async function Image() {
    return renderOgImage(copy);
  }
  return { Image, alt, size, contentType };
}