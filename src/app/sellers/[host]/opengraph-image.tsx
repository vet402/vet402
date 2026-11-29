import { ogRouteExports, renderOgImage } from "@/lib/og/og-card";
import { buildSellerOgCopy, SELLER_OG_GENERIC_DESCRIPTION, SELLER_OG_GENERIC_TITLE } from "@/lib/og/seller-og";
import { loadSellerOgSignal } from "@/lib/og/seller-og-signal";
import { parseSellerHostParam } from "@/lib/sellers/host";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ host: string }> };

async function sellerOgCard(host: string) {
  const signal = await loadSellerOgSignal(host);
  return buildSellerOgCopy({
    host,
    latestCountedDelivered: signal.latestCountedDelivered,
    lastDeliveredDate: signal.lastDeliveredDate,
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