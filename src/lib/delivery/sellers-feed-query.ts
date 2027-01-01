// ============================================================
// GET /api/v1/delivery/sellers.json のクエリ（2026-10-28・点検 H4）。
// ============================================================
import { canonicalNetworkId, isKnownNetworkFilterInput, networkFilterIds } from "@/lib/observatory/chains";
import type { FeedListedIn } from "./listed-in";

export type DeliveryFeedWindowDays = 30 | 90;

export type DeliverySellersQuery = {
  /** 省略時は 30。parseDeliverySellersQuery は常に入れる。 */
  windowDays?: DeliveryFeedWindowDays;
  network: string | null;
  minDelivered: number | null;
  listedIn: FeedListedIn | null;
  cursor: string | null;
};

const LISTED_IN_VALUES = new Set<string>(["bazaar", "circle", "mpp", "operator", "pay_skills"]);

export type FeedCursor = {
  url: string;
  method: string;
  network: string | null;
  endpoint_id: string;
  /** 無いときは 30（後方互換）。 */
  window_days?: DeliveryFeedWindowDays;
};

export function compareFeedRows(
  a: Pick<FeedCursor, "url" | "method" | "network" | "endpoint_id">,
  b: Pick<FeedCursor, "url" | "method" | "network" | "endpoint_id">,
): number {
  const u = a.url.localeCompare(b.url);
  if (u !== 0) return u;
  const m = a.method.localeCompare(b.method);
  if (m !== 0) return m;
  const na = a.network ?? "";
  const nb = b.network ?? "";
  const n = na.localeCompare(nb);
  if (n !== 0) return n;
  return a.endpoint_id.localeCompare(b.endpoint_id);
}

export function encodeFeedCursor(c: FeedCursor): string {
  const body: {
    url: string;
    method: string;
    network: string | null;
    endpoint_id: string;
    window_days?: 90;
  } = {
    url: c.url,
    method: c.method,
    network: c.network,
    endpoint_id: c.endpoint_id,
  };
  if (c.window_days === 90) body.window_days = 90;
  return Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
}

export function decodeFeedCursor(raw: string): FeedCursor | "invalid" {
  try {
    const j = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
    if (typeof j !== "object" || j === null) return "invalid";
    const o = j as Record<string, unknown>;
    if (typeof o.url !== "string" || typeof o.method !== "string" || typeof o.endpoint_id !== "string") return "invalid";
    const network = o.network === null || o.network === undefined ? null : String(o.network);
    if (network !== null && network === "") return "invalid";
    const wd = o.window_days;
    const window_days = wd === 90 ? 90 : wd === 30 || wd === undefined ? 30 : ("invalid" as const);
    if (window_days === "invalid") return "invalid";
    return { url: o.url, method: o.method, network, endpoint_id: o.endpoint_id, window_days };
  } catch {
    return "invalid";
  }
}

function isKnownNetworkQuery(value: string): boolean {
  return isKnownNetworkFilterInput(value);
}

export function parseDeliverySellersQuery(params: URLSearchParams): DeliverySellersQuery | "invalid" | "invalid_network" {
  let windowDays: DeliveryFeedWindowDays = 30;
  let sawWindowDays = false;
  let network: string | null = null;
  let minDelivered: number | null = null;
  let listedIn: FeedListedIn | null = null;
  let cursor: string | null = null;
  for (const [name, value] of params.entries()) {
    if (name === "window_days") {
      if (sawWindowDays) return "invalid";
      sawWindowDays = true;
      if (value === "30") windowDays = 30;
      else if (value === "90") windowDays = 90;
      else return "invalid";
    } else if (name === "network") {
      if (network !== null) return "invalid";
      if (!isKnownNetworkQuery(value)) return "invalid_network";
      network = canonicalNetworkId(value);
    } else if (name === "min_delivered") {
      if (minDelivered !== null) return "invalid";
      if (!/^\d+$/.test(value)) return "invalid";
      const n = Number(value);
      if (n < 0 || n > 100_000) return "invalid";
      minDelivered = n;
    } else if (name === "listed_in") {
      if (listedIn !== null) return "invalid";
      if (!LISTED_IN_VALUES.has(value)) return "invalid";
      listedIn = value as FeedListedIn;
    } else if (name === "cursor") {
      if (cursor !== null) return "invalid";
      if (value === "" || decodeFeedCursor(value) === "invalid") return "invalid";
      cursor = value;
    } else {
      return "invalid";
    }
  }
  return { windowDays, network, minDelivered, listedIn, cursor };
}

/** 文書に許す network クエリの例（chains.ts の NETWORK_FILTER_SPELLINGS から代表）。 */
/** cursor の window_days がクエリの窓と合わないとき false。 */
export function feedWindowDaysOf(query: DeliverySellersQuery): DeliveryFeedWindowDays {
  return query.windowDays ?? 30;
}

export function feedCursorMatchesWindow(
  cursor: FeedCursor | "invalid",
  windowDays: DeliveryFeedWindowDays,
): boolean {
  if (cursor === "invalid") return false;
  return (cursor.window_days ?? 30) === windowDays;
}

export const DELIVERY_FEED_NETWORK_QUERY_EXAMPLES = [
  "eip155:8453",
  "eip155:5042",
  "eip155:42220",
  "solana",
  "stellar:pubnet",
] as const;
