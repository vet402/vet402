import { normalizeOgTitle, ogRouteExports, renderOgImage } from "@/lib/og/og-card";
import { HOME_OG_TITLE } from "@/lib/og/home-copy";
import { homeDescription } from "@/lib/observatory/public-settled-count";

export const dynamic = "force-dynamic";

async function homeOgCard() {
  const title = normalizeOgTitle(HOME_OG_TITLE);
  const description = await homeDescription();
  return { title, description, alt: `${title}. ${description}` };
}

export default async function Image() {
  const copy = await homeOgCard();
  return renderOgImage(copy);
}

export async function generateImageMetadata() {
  const copy = await homeOgCard();
  const meta = ogRouteExports(copy.alt);
  return [{ id: "home", alt: meta.alt, size: meta.size, contentType: meta.contentType }];
}
