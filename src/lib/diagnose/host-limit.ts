// 支払いなしで売り手の URL を読みに行く口の、売り手のホストごとの上限（2026-12-28）。
// GET /api/v1/diagnose と after-pay の「今の 402」が同じ桶を使う。IP ごとの上限だけでは、多くの IP から 1 つの売り手へ行ける。
import { consumeIpRateLimit, type IpRateLimitResult } from "@/lib/api/ip-rate-limit";

export const SELLER_HOST_LIMIT = 6;
export const SELLER_HOST_WINDOW_MS = 60_000;

export type SellerHostLimit = (hostname: string) => Promise<IpRateLimitResult>;

export const sellerHostRateLimit: SellerHostLimit = (hostname) =>
  consumeIpRateLimit(`seller-host-read:${hostname.toLowerCase().replace(/\.$/, "")}`, SELLER_HOST_LIMIT, SELLER_HOST_WINDOW_MS);
