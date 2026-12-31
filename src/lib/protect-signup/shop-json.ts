import { formatProtectShopPriceUsd, parseProtectShopPriceUsd } from "@/lib/protect-signup/shop-price";
import type { ProtectShopRouteInput } from "@/lib/protect-signup/shop-route";

export function buildProtectShopFileObject(input: {
  origin: string;
  payTo: string;
  routes: ProtectShopRouteInput[];
}): Record<string, unknown> {
  return {
    origin: input.origin,
    payTo: input.payTo,
    rpcUrlEnv: "BASE_RPC_URL",
    routes: input.routes.map((r) => {
      const units = parseProtectShopPriceUsd(r.priceUsd);
      const row: Record<string, unknown> = {
        method: r.method,
        path: r.path,
        priceUsd: formatProtectShopPriceUsd(units),
        keys: r.keys,
      };
      if (r.require && r.require.length > 0) row.require = r.require;
      row.upstream = { url: r.upstreamUrl };
      return row;
    }),
  };
}

export function buildProtectShopFileJson(input: {
  origin: string;
  payTo: string;
  routes: ProtectShopRouteInput[];
}): string {
  return `${JSON.stringify(buildProtectShopFileObject(input))}\n`;
}