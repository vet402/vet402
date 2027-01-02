// ============================================================
// Bazaar delivery API の読み（F10）。sellers.json と同じスナップショット行を写す。
// ============================================================

import type { getDb } from "@/lib/db/client";
import { canonicalUrl } from "@/lib/ids/canonical";
import { toCaip2 } from "@/lib/observatory/chains";
import { getDeliveryFeedSnapshotWaiting } from "./sellers-feed-cache";
import type { DeliveryFeedRow, DeliveryFeedSnapshot } from "./sellers-feed";
import { compareFeedRows } from "./sellers-feed-query";
import {
  bazaarCatalogProbeMethod,
  bazaarDeliveryFieldFromFeedRow,
  bazaarItemAcceptNetwork,
  bazaarItemDeclaredMethod,
  bazaarItemMethod,
  bazaarItemResourceUrl,
  type BazaarDeliveryField,
} from "./bazaar-field";

export type Db = NonNullable<ReturnType<typeof getDb>>;

function rowLookupKey(url: string, method: string): string | null {
  const c = canonicalUrl(url);
  if (!c) return null;
  return `${c.url}\0${bazaarCatalogProbeMethod(method)}`;
}

export function buildBazaarFeedRowIndex(rows: readonly DeliveryFeedRow[]): Map<string, DeliveryFeedRow[]> {
  const index = new Map<string, DeliveryFeedRow[]>();
  for (const row of rows) {
    const key = rowLookupKey(row.url, row.method);
    if (!key) continue;
    const list = index.get(key) ?? [];
    list.push(row);
    index.set(key, list);
  }
  return index;
}

function networkMatches(rowNetwork: string | null, hint: string): boolean {
  const rowCaip = rowNetwork === null ? null : (toCaip2(rowNetwork) ?? rowNetwork);
  const hintCaip = toCaip2(hint) ?? hint;
  if (rowCaip !== null && rowCaip.toLowerCase() === hintCaip.toLowerCase()) return true;
  return (rowNetwork ?? "").toLowerCase() === hint.toLowerCase();
}

function pickFeedRow(candidates: readonly DeliveryFeedRow[], networkHint: string | null): DeliveryFeedRow | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!;
  if (networkHint) {
    const match = candidates.find((r) => networkMatches(r.network, networkHint));
    if (match) return match;
  }
  const listing = candidates[0]!.listing_network;
  if (listing) {
    const catalogRow = candidates.find((r) => networkMatches(r.network, listing));
    if (catalogRow) return catalogRow;
  }
  return [...candidates].sort((a, b) => {
    const at = a.last_attempt_at_30d ?? "";
    const bt = b.last_attempt_at_30d ?? "";
    const t = bt.localeCompare(at);
    if (t !== 0) return t;
    return compareFeedRows(a, b);
  })[0]!;
}

/** By-resource の `network` クエリ: 網が一致する行だけ。掲載網や最新試行への逃げはしない。 */
export function pickFeedRowStrictNetwork(
  candidates: readonly DeliveryFeedRow[],
  networkHint: string,
): DeliveryFeedRow | null {
  if (candidates.length === 0) return null;
  return candidates.find((r) => networkMatches(r.network, networkHint)) ?? null;
}

function lookupInIndex(
  index: Map<string, DeliveryFeedRow[]>,
  rawUrl: string,
  method: string,
  networkHint: string | null,
): DeliveryFeedRow | null {
  const c = canonicalUrl(rawUrl);
  if (!c) return null;
  const key = `${c.url}\0${bazaarCatalogProbeMethod(method)}`;
  return pickFeedRow(index.get(key) ?? [], networkHint);
}

function lookupInIndexStrictNetwork(
  index: Map<string, DeliveryFeedRow[]>,
  rawUrl: string,
  method: string,
  networkCaip2: string,
): DeliveryFeedRow | null {
  const c = canonicalUrl(rawUrl);
  if (!c) return null;
  const key = `${c.url}\0${bazaarCatalogProbeMethod(method)}`;
  return pickFeedRowStrictNetwork(index.get(key) ?? [], networkCaip2);
}

export function lookupBazaarDeliveryInSnapshot(
  snapshot: DeliveryFeedSnapshot,
  rawUrl: string,
  method: string,
  networkHint?: string | null,
): { canonicalUrl: string; delivery: BazaarDeliveryField | null } | null {
  const c = canonicalUrl(rawUrl);
  if (!c) return null;
  const index = buildBazaarFeedRowIndex(snapshot.rows);
  const row = lookupInIndex(index, rawUrl, method, networkHint ?? null);
  return {
    canonicalUrl: c.url,
    delivery: row ? bazaarDeliveryFieldFromFeedRow(row) : null,
  };
}

export async function readBazaarDeliveryByResourceUrl(
  db: Db,
  rawUrl: string,
  methodHint?: string | null,
  networkCaip2?: string | null,
): Promise<{ snapshot: DeliveryFeedSnapshot; canonicalUrl: string; delivery: BazaarDeliveryField | null } | null> {
  const snapshot = await getDeliveryFeedSnapshotWaiting(db);
  const index = buildBazaarFeedRowIndex(snapshot.rows);
  const methods =
    methodHint != null && methodHint !== ""
      ? [bazaarCatalogProbeMethod(methodHint)]
      : (["GET", "POST"] as const);
  const strictNetwork = networkCaip2 != null && networkCaip2 !== "" ? networkCaip2 : null;

  for (const method of methods) {
    const c = canonicalUrl(rawUrl);
    if (!c) return null;
    const row = strictNetwork
      ? lookupInIndexStrictNetwork(index, rawUrl, method, strictNetwork)
      : lookupInIndex(index, rawUrl, method, null);
    if (row) {
      return { snapshot, canonicalUrl: c.url, delivery: bazaarDeliveryFieldFromFeedRow(row) };
    }
  }
  const c = canonicalUrl(rawUrl);
  if (!c) return null;
  return { snapshot, canonicalUrl: c.url, delivery: null };
}

/** method_undeclared: item に method が無い。by-resource と同じく GET、POST の順に探す。 */
export type BazaarAnnotateKey = { index: number; canonical: string; method: string; network: string | null; method_undeclared?: true };

export function bazaarAnnotateKeys(items: unknown[]): BazaarAnnotateKey[] {
  const out: BazaarAnnotateKey[] = [];
  for (let index = 0; index < items.length; index++) {
    const url = bazaarItemResourceUrl(items[index]);
    if (!url) continue;
    const method = bazaarItemMethod(items[index]);
    const c = canonicalUrl(url);
    if (!c) continue;
    out.push({
      index,
      canonical: c.url,
      method,
      network: bazaarItemAcceptNetwork(items[index]),
      ...(bazaarItemDeclaredMethod(items[index]) === null ? { method_undeclared: true as const } : {}),
    });
  }
  return out;
}

export async function readBazaarDeliveryAnnotateBatch(
  db: Db,
  keys: BazaarAnnotateKey[],
): Promise<{ snapshot: DeliveryFeedSnapshot; byIndex: Map<number, BazaarDeliveryField | null>; reasonByIndex: Map<number, string> }> {
  const snapshot = await getDeliveryFeedSnapshotWaiting(db);
  const index = buildBazaarFeedRowIndex(snapshot.rows);
  const byIndex = new Map<number, BazaarDeliveryField | null>();
  const reasonByIndex = new Map<number, string>();
  for (const k of keys) {
    const methods = k.method_undeclared ? ["GET", "POST"] : [k.method];
    let row: DeliveryFeedRow | null = null;
    for (const method of methods) row ??= lookupInIndex(index, k.canonical, method, k.network);
    byIndex.set(k.index, row ? bazaarDeliveryFieldFromFeedRow(row) : null);
    if (!row) reasonByIndex.set(k.index, `no_record_for_method_${methods.join("_or_")}`);
  }
  return { snapshot, byIndex, reasonByIndex };
}