// ============================================================
// vet402 が掲載（listing）を読む出どころと同期時刻の正典（2026-10-21）。
//
// なぜ在るか: 2026-10-21 に x402 の売り手（CedarProof）が、/api/v1/resolve の
// `not_found.reason = "not_in_catalog"` を受け取り、vet402 がどこから掲載を読むのか、
// どうすれば載るのかがどこにも書かれていない、とメールしてきた。答えはコードの中にしか
// 無かった（catalog-source.ts の CATALOG_URL・vercel.json の cron・mpp-directory.ts）。
//
// ここが正典:
//   - resolver の not_found.listing_sources（src/lib/resolve/lookup.ts）
//   - /faq の「Why is my endpoint not listed?」の本文（src/components/site/faq-data.ts）
// の両方がこの定数から作る。同期時刻は vercel.json の crons と
// tests/listing-sources.test.ts が一致を固定する（片方だけ変えると落ちる）。
//
// 依存は軽く保つ: faq-data.ts（LP と /faq が読む）から import されるので、DB や
// 支払いのモジュールを引かない。CATALOG_URL は catalog-source.ts（軽い）から取り、
// MPP の URL はここが持って mpp-directory.ts が読む。MPP_DIRECTORY_SOURCE は
// mpp-payer.ts（viem を引く）にあるので文字列で持ち、テストで一致を確かめる。
// Circle の URL もここが持つ。circle-discovery.ts が読む（逆にすると faq が
// 同期モジュールを引き、DB が LP に入る）。
// ============================================================
import { CATALOG_SOURCE, CATALOG_URL } from "./catalog-source";

/** Tempo の MPP directory（mpp-directory.ts の既定の取得先）。 */
export const MPP_DIRECTORY_PUBLIC_URL = "https://mpp.dev/api/services";

/** Circle の x402 discovery。x402_endpoints.source に入る値。 */
export const CIRCLE_DISCOVERY_SOURCE = "circle_discovery";

/** PayAI facilitator discovery（索引の受取人と snapshot の件数写し）。 */
export const PAYAI_DISCOVERY_PUBLIC_URL = "https://facilitator.payai.network/discovery/resources";

/** Rail402 discovery（Stellar mainnet 行）。x402_endpoints.source に入る値と URL。 */
export const RAIL402_DISCOVERY_SOURCE = "rail402_discovery";
export const RAIL402_DISCOVERY_URL = "https://mainnet.rail402.dev/discovery/resources";
/** Rail402 の試験網行（同一フィード内の stellar:testnet 等）。件数の写しだけ。 */
export const RAIL402_TESTNET_DISCOVERY_SOURCE = "rail402_testnet_discovery";

/** Incentiv facilitator discovery（eip155:24101・2026-12-18）。 */
export const INCENTIV_DISCOVERY_SOURCE = "incentiv_discovery";
export const INCENTIV_DISCOVERY_URL = "https://x402.incentiv.io/discovery/resources";

/** Celo x402 facilitator discovery（2026-12-09）。x402_endpoints.source に入る値と URL。 */
export const CELO_DISCOVERY_SOURCE = "celo_discovery";
export const CELO_DISCOVERY_URL = "https://api.x402.celo.org/discovery/resources";
export const SELLER_WELL_KNOWN_SOURCE = "seller_well_known";

/** ホストごとに1つの manifest 道（2026-12-27）。同じ中身の別名は試さない。 */
export const SELLER_WELL_KNOWN_MANIFEST_PATH_BY_HOST: Readonly<Record<string, string>> = {
  "agents.aigora.org": "/.well-known/x402",
  "apix402data.com": "/.well-known/x402",
  "aemb.pro": "/.well-known/x402.json",
  "priorseal.xyz": "/.well-known/x402",
};

/** /.well-known を読む売り手のホスト。売り手の申し出か、こちらで見つけたものを手で足す。 */
export const SELLER_WELL_KNOWN_HOSTS: readonly string[] = [
  "agents.aigora.org",
  "apix402data.com",
  "aemb.pro",
  "priorseal.xyz",
];

/** 売り手ホストの manifest URL。公開文はここから並べ、件数は書かない。 */
export function sellerWellKnownManifestPath(host: string): string {
  return SELLER_WELL_KNOWN_MANIFEST_PATH_BY_HOST[host] ?? "/.well-known/x402";
}

export function sellerWellKnownPublicUrl(host: string): string {
  return `https://${host}${sellerWellKnownManifestPath(host)}`;
}

/** FAQ と listing_sources が同じホスト一覧を出す。件数は書かない。 */
export function sellerWellKnownPublicUrlsText(): string {
  const urls = SELLER_WELL_KNOWN_HOSTS.map(sellerWellKnownPublicUrl);
  if (urls.length <= 1) return urls[0] ?? "";
  return `${urls.slice(0, -1).join(", ")} and ${urls[urls.length - 1]}`;
}

/** 402 Index の公開 API（2026-12-16）。x402_endpoints.source に入る値とベース URL。 */
export const INDEX402_DISCOVERY_SOURCE = "402index";
export const INDEX402_DISCOVERY_URL = "https://402index.io/api/v1/services";

/** Usebuy gateway の公開 catalog（2026-12-19）。x402_endpoints.source に入る値と URL。 */
export const USEBUY_CATALOG_SOURCE = "usebuy_catalog";
export const USEBUY_CATALOG_PUBLIC_URL = "https://gateway.usebuy.ai/v1/catalog";

/** Celo ERC-8004 登録から手で確かめた x402 URL（2026-12-24）。登録そのものを推薦しない。 */
export const CELO_8004_REGISTRATION_SOURCE = "celo_8004_registration";
/** EIP-8004 の説明ページ。同期の取得先ではない（一覧はコード内の手書き URL）。 */
export const CELO_8004_REGISTRATION_PUBLIC_URL = "https://eips.ethereum.org/EIPS/eip-8004";

/** Blocky402 discovery（Hedera の facilitator・2026-11-27）。x402_endpoints.source に入る値と URL。 */
export const BLOCKY402_DISCOVERY_SOURCE = "blocky402_discovery";
export const BLOCKY402_DISCOVERY_URL = "https://api.blocky402.com/discovery/resources";
/** Blocky402 の試験網（hedera:testnet）。件数の写しだけ。 */
export const BLOCKY402_TESTNET_DISCOVERY_SOURCE = "blocky402_testnet_discovery";
export const BLOCKY402_TESTNET_DISCOVERY_URL = "https://api.testnet.blocky402.com/discovery/resources";

/** 件数の写しだけ。x402_endpoints には入れない・L0/L1 の対象ではない。 */
export const SNAPSHOT_ONLY_SOURCES = [
  { source: "payai_discovery", name: "PayAI facilitator discovery", url: PAYAI_DISCOVERY_PUBLIC_URL },
  { source: BLOCKY402_TESTNET_DISCOVERY_SOURCE, name: "Blocky402 discovery (Hedera testnet)", url: BLOCKY402_TESTNET_DISCOVERY_URL },
  { source: RAIL402_TESTNET_DISCOVERY_SOURCE, name: "Rail402 discovery (Stellar testnet rows)", url: RAIL402_DISCOVERY_URL },
] as const;

export const CATALOG_SOURCES_NOT_READ = [
  {
    source: "x402scan_resources",
    name: "x402scan resources",
    url: "https://www.x402scan.com/api/x402/resources",
    reason: "paid_read",
    note: "Each read of this list costs USD 0.01 over x402. vet402 does not pay for catalog reads.",
  },
] as const;

/** Circle の公開目録。limit の上限は 200（circle-discovery.ts）。 */
export const CIRCLE_DISCOVERY_URL = "https://api.circle.com/v2/x402/discovery/resources";

export type ListingSource = {
  /** x402_endpoints.source に入る値。 */
  source: string;
  name: string;
  url: string;
  protocol: "x402" | "mpp";
  /** 取り込みの cron が始まる時刻（UTC・HH:MM）。vercel.json と一致する。途中で止まった回は読めたページだけ入れる（Bazaar は次の回がその続きから読む・catalog-cursor.ts）。 */
  sync_times_utc: string[];
};

export const LISTING_SOURCES: readonly ListingSource[] = [
  {
    source: CATALOG_SOURCE,
    name: "CDP Bazaar discovery catalog",
    url: CATALOG_URL,
    protocol: "x402",
    // 約 2 時間おき（2026-10-30 設計 v5 の 3）。1 回の呼び出しは前の回の続きから読む（catalog-cursor.ts）。
    sync_times_utc: ["00:05", "02:05", "04:05", "06:05", "08:05", "10:05", "12:05", "14:05", "16:05", "18:05", "20:05", "22:05"],
  },
  {
    source: "mpp_directory",
    name: "MPP directory (Tempo)",
    url: MPP_DIRECTORY_PUBLIC_URL,
    protocol: "mpp",
    sync_times_utc: ["01:30"],
  },
  {
    source: CIRCLE_DISCOVERY_SOURCE,
    name: "Circle x402 discovery",
    url: CIRCLE_DISCOVERY_URL,
    protocol: "x402",
    // 新しい cron は足さない。既存の aux（01:30 UTC）の中で MPP の後に取る。
    sync_times_utc: ["01:30"],
  },
  {
    source: BLOCKY402_DISCOVERY_SOURCE,
    name: "Blocky402 discovery (Hedera)",
    url: BLOCKY402_DISCOVERY_URL,
    protocol: "x402",
    // 新しい cron は足さない。既存の aux（01:30 UTC）の中で Circle の後に取る（2026-11-27）。
    sync_times_utc: ["01:30"],
  },
  {
    source: CELO_DISCOVERY_SOURCE,
    name: "Celo facilitator (api.x402.celo.org)",
    url: CELO_DISCOVERY_URL,
    protocol: "x402",
    // 新しい cron は足さない。既存の aux（01:30 UTC）の中で Blocky402 の後に取る（2026-12-09）。
    sync_times_utc: ["01:30"],
  },
  {
    source: SELLER_WELL_KNOWN_SOURCE,
    name: "Sellers' own /.well-known/x402",
    url: "https://agents.aigora.org/.well-known/x402",
    protocol: "x402",
    // 新しい cron は足さない。既存の aux（01:30 UTC）の中で Celo の後に取る（2026-12-10）。
    sync_times_utc: ["01:30"],
  },
  {
    source: INDEX402_DISCOVERY_SOURCE,
    name: "402 Index x402 catalog",
    url: INDEX402_DISCOVERY_URL,
    protocol: "x402",
    sync_times_utc: ["01:30"],
  },
  {
    source: USEBUY_CATALOG_SOURCE,
    name: "Usebuy gateway catalog",
    url: USEBUY_CATALOG_PUBLIC_URL,
    protocol: "x402",
    sync_times_utc: ["01:30"],
  },
  {
    source: INCENTIV_DISCOVERY_SOURCE,
    name: "Incentiv facilitator discovery",
    url: INCENTIV_DISCOVERY_URL,
    protocol: "x402",
    sync_times_utc: ["01:30"],
  },
  {
    source: RAIL402_DISCOVERY_SOURCE,
    name: "Rail402 discovery (Stellar)",
    url: RAIL402_DISCOVERY_URL,
    protocol: "x402",
    sync_times_utc: ["01:30"],
  },
  {
    source: CELO_8004_REGISTRATION_SOURCE,
    name: "Celo ERC-8004 registration (manual)",
    url: CELO_8004_REGISTRATION_PUBLIC_URL,
    protocol: "x402",
    sync_times_utc: ["01:30"],
  },
];

/** 取り込みの cron の経路。テストが vercel.json と突き合わせる。 */
export const LISTING_SYNC_CRON_PATHS: Record<string, string> = {
  cdp_bazaar: "/api/cron/catalog-sync",
  mpp_directory: "/api/cron/catalog-sync-aux",
  circle_discovery: "/api/cron/catalog-sync-aux",
  blocky402_discovery: "/api/cron/catalog-sync-aux",
  celo_discovery: "/api/cron/catalog-sync-aux",
  seller_well_known: "/api/cron/catalog-sync-aux",
  [INDEX402_DISCOVERY_SOURCE]: "/api/cron/catalog-sync-aux",
  [USEBUY_CATALOG_SOURCE]: "/api/cron/catalog-sync-aux",
  [INCENTIV_DISCOVERY_SOURCE]: "/api/cron/catalog-sync-aux",
  [RAIL402_DISCOVERY_SOURCE]: "/api/cron/catalog-sync-aux",
  [CELO_8004_REGISTRATION_SOURCE]: "/api/cron/catalog-sync-aux",
};

/** /faq の節の id。resolver の documentation はここを指す。 */
export const NOT_LISTED_FAQ_ID = "not-listed";
export const NOT_LISTED_DOC_URL = `https://vet402.com/faq#${NOT_LISTED_FAQ_ID}`;

/** CDP の「Get discovered」（Bazaar に載る条件の一次資料）。 */
export const CDP_GET_DISCOVERED_URL = "https://docs.cdp.coinbase.com/x402/seller/get-discovered";

export function listingSource(source: string): ListingSource {
  const found = LISTING_SOURCES.find((s) => s.source === source);
  if (!found) throw new Error(`unknown listing source: ${source}`);
  return found;
}

/** ["01:00", "13:00"] → "01:00 and 13:00 UTC" */
export function syncTimesText(times: readonly string[]): string {
  const list = times.length <= 1 ? times.join("") : `${times.slice(0, -1).join(", ")} and ${times[times.length - 1]}`;
  return `${list} UTC`;
}
