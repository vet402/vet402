// ============================================================
// 公開の購入の財布の一覧（2026-11-30 A-W4・/wallets と /api/v1/wallets）。
//
// 手書きの一覧にしない。export.csv と同じ行（x402_l1_purchases を x402_endpoints と結び、vet402 側の都合の
// status を外した行）を network と payer で数えるだけ。payer はその行に vet402 が署名した財布で、
// /api/v1/observatory/delivery.csv の payer 列と方法論の「どちらの側か」(c) で既に公開している値。
// 残高は出さない（一覧は「どの財布で払ったか」を確かめるためのもので、残高はエクスプローラーで誰でも読める）。
// 数えた件数は呼び出しの時点の台帳の値で、手で直さない。
// A-L5 の盲検購入（隠し財布）はまだ始まっていない。始めるときは、引退前の隠し財布をここで外し、引退後に載せる（正典 A-W4）。
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { notDeliveryLedgerPurchaseSql } from "@/lib/observatory/l1-public-aggregate";
import { explorerAddressUrl, isWalletAddressFor, paymentChainLabel, toCaip2 } from "@/lib/observatory/chains";
import { rowsOf } from "@/lib/settlements/upsert";

type AppDb = NonNullable<ReturnType<typeof getDb>>;

/** export.csv（ledger-export.ts）が外す status と同じ並び。tests/public-wallets.test.ts が export の SQL と突き合わせる。 */
export const WALLETS_EXCLUDED_STATUSES = ["budget_denied", "halted", "request_error", "in_flight"] as const;
const EXCLUDED_SQL = WALLETS_EXCLUDED_STATUSES.map((s) => `'${s}'`).join(", ");

export const WALLETS_PATH = "/wallets";
export const WALLETS_API_PATH = "/api/v1/wallets";
export const WALLETS_LICENSE = "CC-BY-4.0";
export const WALLETS_TITLE = "Wallets vet402 pays from";
export const WALLETS_DESCRIPTION =
  "The wallets that signed purchases in the vet402 ledger, by chain, with first and last use and a block explorer link. Counted from the same rows as the ledger export.";

/** DB で network と payer ごとに数えた 1 行。 */
export type WalletGroupRow = {
  network: string | null;
  payer: string | null;
  first_at: string | null;
  last_at: string | null;
  rows: number | string;
  settled_rows: number | string;
  settled_txs: number | string;
};

export type PublicWallet = {
  network: string;
  chain: string;
  address: string;
  first_used_at: string;
  last_used_at: string;
  /** export.csv の行のうち、この財布が署名した行。 */
  rows: number;
  /** そのうち status が settled の行（チェーン上で送金を確かめた行）。 */
  settled_rows: number;
  /** settled の行の tx_hash の数（重複なし）。Gateway のまとめ払いの行は tx を持たないので settled_rows より少ないことがある。 */
  settled_transactions: number;
  explorer_url: string | null;
};

export type PublicWalletsBody = {
  as_of: string;
  source: string;
  wallets: PublicWallet[];
  totals: {
    rows: number;
    rows_with_wallet: number;
    rows_without_wallet: number;
    settled_transactions: number;
    settled_transactions_without_wallet: number;
  };
  notes: string[];
  license: string;
};

export const WALLETS_SOURCE =
  "Rows of /api/v1/observatory/export.csv, counted by network and the wallet vet402 signed with (the payer column of /api/v1/observatory/delivery.csv).";

export const WALLETS_NOTES: readonly string[] = [
  "A wallet is listed when at least one exported purchase row was signed by it. The list is computed from the ledger on each read, not written by hand.",
  "settled_transactions counts distinct tx_hash values on settled rows. Each tx_hash is in export.csv and can be opened in the block explorer.",
  "rows_without_wallet counts rows with no network or no wallet address recorded on the row, such as a listing that returned no 402.",
  "Balances are not shown here. Each listed address can be read in its block explorer.",
  "Counts cover every exported row since the ledger began on 2026-08-14. export.csv returns at most the last 366 days.",
];

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/** EVM の payer は大文字小文字を同じ財布と見る（台帳は小文字で書くが、古い行に混ざっても 1 つに寄せる）。 */
export function walletKey(network: string, payer: string): string {
  const caip = toCaip2(network) ?? network;
  return `${caip}|${caip.startsWith("eip155:") ? payer.toLowerCase() : payer}`;
}

/** DB の集計行から公開の一覧を作る。純関数（試験と照合スクリプトが同じ規則を使う）。 */
export function publicWalletsFromGroups(groups: readonly WalletGroupRow[], asOf: Date): PublicWalletsBody {
  const byKey = new Map<string, PublicWallet>();
  let rowsTotal = 0;
  let rowsWithout = 0;
  let txTotal = 0;
  let txWithout = 0;
  for (const g of groups) {
    const rows = num(g.rows);
    const txs = num(g.settled_txs);
    rowsTotal += rows;
    txTotal += txs;
    const network = typeof g.network === "string" ? g.network.trim() : "";
    const payer = typeof g.payer === "string" ? g.payer.trim() : "";
    if (!network || !isWalletAddressFor(network, payer) || !g.first_at || !g.last_at) {
      rowsWithout += rows;
      txWithout += txs;
      continue;
    }
    const caip = toCaip2(network) ?? network;
    const address = caip.startsWith("eip155:") ? payer.toLowerCase() : payer;
    const key = walletKey(caip, address);
    const prev = byKey.get(key);
    if (prev) {
      prev.rows += rows;
      prev.settled_rows += num(g.settled_rows);
      prev.settled_transactions += txs;
      if (g.first_at < prev.first_used_at) prev.first_used_at = g.first_at;
      if (g.last_at > prev.last_used_at) prev.last_used_at = g.last_at;
      continue;
    }
    byKey.set(key, {
      network: caip,
      chain: paymentChainLabel(caip),
      address,
      first_used_at: g.first_at,
      last_used_at: g.last_at,
      rows,
      settled_rows: num(g.settled_rows),
      settled_transactions: txs,
      explorer_url: explorerAddressUrl(caip, address),
    });
  }
  const wallets = [...byKey.values()].sort(
    (a, b) => a.chain.localeCompare(b.chain) || a.first_used_at.localeCompare(b.first_used_at) || a.address.localeCompare(b.address),
  );
  return {
    as_of: asOf.toISOString().replace(/\.\d{3}Z$/, "Z"),
    source: WALLETS_SOURCE,
    wallets,
    totals: {
      rows: rowsTotal,
      rows_with_wallet: rowsTotal - rowsWithout,
      rows_without_wallet: rowsWithout,
      settled_transactions: txTotal,
      settled_transactions_without_wallet: txWithout,
    },
    notes: [...WALLETS_NOTES],
    license: WALLETS_LICENSE,
  };
}

/** export.csv と同じ母集団（JOIN と status の除外）を network と payer で数える。 */
export async function readWalletGroups(db: Pick<AppDb, "execute">): Promise<WalletGroupRow[]> {
  const raw = await db.execute(sql`
    SELECT pu.network,
           CASE WHEN pu.payer ~ '^0x[0-9a-fA-F]{40}$' THEN lower(pu.payer) ELSE pu.payer END AS payer,
           to_char(min(pu.attempted_at) AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS first_at,
           to_char(max(pu.attempted_at) AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_at,
           count(*)::int AS rows,
           (count(*) FILTER (WHERE pu.status = 'settled'))::int AS settled_rows,
           (count(DISTINCT lower(pu.tx_hash)) FILTER (WHERE pu.status = 'settled' AND coalesce(pu.tx_hash, '') <> ''))::int AS settled_txs
    FROM x402_l1_purchases pu
    JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE pu.status NOT IN (${sql.raw(EXCLUDED_SQL)})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
      AND ${sql.raw(notDeliveryLedgerPurchaseSql("pu"))}
    GROUP BY 1, 2
  `);
  return rowsOf<WalletGroupRow>(raw);
}

export async function readPublicWallets(db: Pick<AppDb, "execute">, now: Date = new Date()): Promise<PublicWalletsBody> {
  return publicWalletsFromGroups(await readWalletGroups(db), now);
}
