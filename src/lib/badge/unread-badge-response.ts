import { NextResponse } from "next/server";
import {
  endpointReceiptBadgeUnread,
  RECEIPT_BADGE_UNREAD_CACHE_CONTROL,
  renderReceiptBadgeSvg,
} from "@/lib/badge/receipt-badge";

export function unreadReceiptBadgeResponse(): NextResponse {
  const svg = renderReceiptBadgeSvg(endpointReceiptBadgeUnread());
  return new NextResponse(svg, {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": RECEIPT_BADGE_UNREAD_CACHE_CONTROL,
    },
  });
}