// 本番の読み手。チェーンは payment-proof の読み手（新しい RPC の契約はしない）、掲載は resolve / endpointsByPayee、
// 届いたかは delivery 欄（sellers.json と同じスナップショット）。DB が無ければ null（route は 503）。
import { getDb } from "@/lib/db/client";
import { readBazaarDeliveryByResourceUrl } from "@/lib/delivery/bazaar-read";
import { canonicalUrl } from "@/lib/ids/canonical";
import { readPaymentProof } from "@/lib/payment-proof/handle";
import { endpointsByPayee, resolve, type EndpointRef } from "@/lib/resolve/lookup";
import type { AfterPayDeps } from "./check";

const PAYEE_LISTINGS_MAX = 50;

async function listingByUrl(url: string, method: string | null): Promise<EndpointRef | null> {
  const c = canonicalUrl(url);
  if (!c) return null;
  for (const m of method ? [method] : ["GET", "POST"]) {
    const r = await resolve(url, { method: m });
    if (r.resource) return r.resource;
    const hit = (r.endpoints ?? []).find((e) => e.canonical_url === c.url && e.method.toUpperCase() === m);
    if (hit) return hit;
  }
  return null;
}

async function listingByTx(tx: string): Promise<EndpointRef | null> {
  const r = await resolve(tx);
  return r.settlement && r.resource ? r.resource : null;
}

export function productionAfterPayDeps(): AfterPayDeps | null {
  const db = getDb();
  if (!db) return null;
  return {
    proof: (input) => readPaymentProof(input),
    listingByUrl,
    listingByTx,
    listingsByPayee: (payeeId) => endpointsByPayee(payeeId, PAYEE_LISTINGS_MAX),
    delivery: async (url, method) => (await readBazaarDeliveryByResourceUrl(db, url, method))?.delivery ?? null,
  };
}
