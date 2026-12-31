// 本番の Celo 掲載読み。x402_endpoints の active 行と raw_accepts。
import { sql } from "drizzle-orm";
import { declaredFromAccept } from "@/lib/after-pay/check";
import { DECISION_LOG_CHAIN, decisionLogSellerUrl } from "@/lib/api/decision-log";
import { getDb } from "@/lib/db/client";
import { canonicalUrl, resourceId as toResourceId } from "@/lib/ids/canonical";
import { resolve } from "@/lib/resolve/lookup";
import { rowsOf } from "@/lib/settlements/upsert";
import { paidAt } from "@/lib/after-pay/deps";
import type { PaymentProofReaders } from "@/lib/payment-proof/chain";
import {
  amountFromAcceptRaw,
  celoAcceptsFromRaw,
  normalizeListingMethod,
  productionReadChain,
  type CeloListingRow,
  type DecisionLogPaymentDeps,
} from "@/lib/decision-log/payment";

type Row = {
  canonical_url: string;
  method: string;
  status: string;
  raw_accepts: unknown;
};

const SELECT = sql`
  SELECT coalesce(canonical_url, resource_url) AS canonical_url,
         coalesce(method, 'GET') AS method,
         status,
         raw_accepts
  FROM x402_endpoints`;

function rowToCeloListing(r: Row): CeloListingRow | null {
  if (r.status !== "active") return null;
  return celoAcceptsFromRaw(r.raw_accepts, r.method, r.canonical_url);
}

async function rowsByResourceIds(ids: string[]): Promise<CeloListingRow[]> {
  const db = getDb();
  if (!db || ids.length === 0) return [];
  const rows = rowsOf<Row>(
    await db.execute(sql`${SELECT}
      WHERE resource_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
      ORDER BY status = 'active' DESC, last_seen_at DESC NULLS LAST, id ASC
      LIMIT 50`),
  );
  return rows.map(rowToCeloListing).filter((x): x is CeloListingRow => x !== null);
}

export async function loadCeloListingsForSellerUrl(sellerUrl: string): Promise<CeloListingRow[]> {
  const normalized = decisionLogSellerUrl(sellerUrl);
  if (!normalized) return [];
  const methods = ["GET", "POST"];
  const exact = await rowsByResourceIds(methods.map((m) => toResourceId(m, normalized)));
  if (exact.length > 0) return exact.filter((l) => l.canonicalUrl === normalized);
  for (const m of methods) {
    const r = await resolve(normalized, { method: m });
    if (r.resource?.resource_id) {
      const rows = await rowsByResourceIds([r.resource.resource_id]);
      return rows.filter((l) => l.canonicalUrl === normalized);
    }
  }
  return [];
}

/** raw_accepts から amount を抜く（declaredFromAccept は amount を持たない）。 */
export function celoListingFromEndpointRow(row: Row): CeloListingRow | null {
  if (row.status !== "active") return null;
  const seller = decisionLogSellerUrl(row.canonical_url);
  if (!seller) return null;
  const accepts: CeloListingRow["accepts"] = [];
  if (Array.isArray(row.raw_accepts)) {
    for (const item of row.raw_accepts) {
      const d = declaredFromAccept(item);
      if (!d || d.network.toLowerCase() !== DECISION_LOG_CHAIN) continue;
      const amount = amountFromAcceptRaw(item);
      if (amount === null) continue;
      accepts.push({ payTo: d.pay_to, asset: d.asset, amount });
    }
  }
  if (accepts.length === 0) return null;
  return { method: normalizeListingMethod(row.method), canonicalUrl: seller, accepts };
}

export function productionDecisionLogPaymentDeps(readers?: PaymentProofReaders): DecisionLogPaymentDeps {
  return {
    loadCeloListings: (url) => loadCeloListingsForSellerUrl(url),
    readChain: (tx) => productionReadChain(tx, readers),
    blockTime: async (payment) => {
      const looked = await paidAt(payment);
      return looked.state === "read" ? looked.value : null;
    },
  };
}