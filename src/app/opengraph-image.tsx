import { normalizeOgTitle, ogRouteExports, renderOgImage } from "@/lib/og/og-card";
import { HOME_OG_TITLE, homeBodyForSettledCount } from "@/lib/og/home-copy";
import { homeDescription } from "@/lib/observatory/public-settled-count";

export const dynamic = "force-dynamic";

const title = normalizeOgTitle(HOME_OG_TITLE);

export default async function Image() {
  const description = await homeDescription();
  return renderOgImage({ title, description, alt: `${title}. ${description}` });
}

// Next runs this for every page that inherits the root share image, so it reads nothing.
// The alt text is the sentence without the count, which is true at any count.
export async function generateImageMetadata() {
  const meta = ogRouteExports(`${title}. ${homeBodyForSettledCount(null)}`);
  return [{ id: "home", alt: meta.alt, size: meta.size, contentType: meta.contentType }];
}
