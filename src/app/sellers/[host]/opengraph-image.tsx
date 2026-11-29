import { ogRouteExports, renderOgImage } from "@/lib/og/og-card";
import {
  buildSellerOgCopy,
  formatOgDeliveryDate,
  SELLER_OG_GENERIC_DESCRIPTION,
  SELLER_OG_GENERIC_TITLE,
  sellerLatestCountedDelivered,
} from "@/lib/og/seller-og";
import { getSellerDetailCached } from "@/lib/sellers/cached";
import { parseSellerHostParam } from "@/lib/sellers/host";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ host: string }> };

async function sellerOgCard(host: string) {
  let latestDelivered = false;
  let lastDate: string | null = null;
  try {
    const detail = await getSellerDetailCached(host);
    if (!detail) {
      latestDelivered = false;
    } else {
      const latest = sellerLatestCountedDelivered(detail);
      latestDelivered = latest.delivered;
      lastDate = formatOgDeliveryDate(latest.at);
    }
  } catch {
    latestDelivered = false;
  }
  return buildSellerOgCopy({
    host,
    latestCountedDelivered: latestDelivered,
    lastDeliveredDate: lastDate,
  });
}

export default async function Image({ params }: Props) {
  const { host: raw } = await params;
  const host = parseSellerHostParam(raw);
  if (!host) {
    const alt = `${SELLER_OG_GENERIC_TITLE}. ${SELLER_OG_GENERIC_DESCRIPTION}`;
    return renderOgImage({ title: SELLER_OG_GENERIC_TITLE, description: SELLER_OG_GENERIC_DESCRIPTION, alt });
  }
  const copy = await sellerOgCard(host);
  return renderOgImage({ title: copy.title, description: copy.description, alt: copy.alt });
}

export async function generateImageMetadata({ params }: Props) {
  const { host: raw } = await params;
  const host = parseSellerHostParam(raw);
  const copy = host
    ? await sellerOgCard(host)
  : { alt: `${SELLER_OG_GENERIC_TITLE}. ${SELLER_OG_GENERIC_DESCRIPTION}` };
  const meta = ogRouteExports(copy.alt);
  return [{ id: host ?? "invalid", alt: meta.alt, size: meta.size, contentType: meta.contentType }];
}