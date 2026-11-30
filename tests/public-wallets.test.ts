// ============================================================
// /wallets と /api/v1/wallets（2026-11-30 A-W4）。
// 一覧は export.csv と同じ行から数える。ここでは母集団の規則（status の除外と JOIN）が export と同じであること、
// 集計の純関数が「財布ごとの tx の集合 ＝ その財布が署名した settled の行の tx」を守ることを固定する。
// SQL そのものの一致は tests/public-wallets.pg.test.ts、本番の一致は scripts/wallets-export-reconcile.ts。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { explorerAddressUrl, isWalletAddressFor } from "@/lib/observatory/chains";
import {
  publicWalletsFromGroups,
  WALLETS_EXCLUDED_STATUSES,
  WALLETS_NOTES,
  type WalletGroupRow,
} from "@/lib/wallets/public-wallets";

const exportLib = readFileSync("src/lib/observatory/ledger-export.ts", "utf8");
const walletsLib = readFileSync("src/lib/wallets/public-wallets.ts", "utf8");

test("the wallet list leaves out the same statuses as export.csv", () => {
  const listed = exportLib.match(/pu\.status NOT IN \(([^)]+)\)/);
  assert.ok(listed, "ledger-export.ts names the excluded statuses");
  assert.equal(listed[1], WALLETS_EXCLUDED_STATUSES.map((s) => `'${s}'`).join(", "));
});

test("the wallet list reads the same join as export.csv", () => {
  const join = "JOIN x402_endpoints e ON e.id = pu.endpoint_id";
  assert.ok(exportLib.includes(`FROM x402_l1_purchases pu\n    ${join}`));
  assert.ok(walletsLib.includes(`FROM x402_l1_purchases pu\n    ${join}`));
});

test("address shapes and explorer links per chain", () => {
  const evm = "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670";
  assert.equal(explorerAddressUrl("eip155:8453", evm), `https://basescan.org/address/${evm}`);
  assert.equal(explorerAddressUrl("eip155:42220", evm), `https://celoscan.io/address/${evm}`);
  assert.equal(explorerAddressUrl("eip155:4663", evm), null, "no explorer for this chain here");
  assert.equal(explorerAddressUrl("eip155:84532", evm), null, "testnet gets no link");
  assert.equal(
    explorerAddressUrl("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "34CMQ3HB3aDWPxwAbLSbQPrBtrFhi354zAsfbb3z5v2z"),
    "https://solscan.io/account/34CMQ3HB3aDWPxwAbLSbQPrBtrFhi354zAsfbb3z5v2z",
  );
  assert.equal(explorerAddressUrl("xrpl:0", "r4w68TArDZjivtcFMNL7PvKf7uPg14Vev8"), "https://livenet.xrpl.org/accounts/r4w68TArDZjivtcFMNL7PvKf7uPg14Vev8");
  assert.equal(
    explorerAddressUrl("stellar:pubnet", "GCEOU7BSH7RIVZXYQJUYBS76YCTNVB63XWZGT5ZNPWMJW6MUQKN2KX7C"),
    "https://stellar.expert/explorer/public/account/GCEOU7BSH7RIVZXYQJUYBS76YCTNVB63XWZGT5ZNPWMJW6MUQKN2KX7C",
  );
  assert.equal(explorerAddressUrl("hedera:mainnet", "0.0.10968738"), "https://hashscan.io/mainnet/account/0.0.10968738");
  for (const marker of ["solana_key_missing", "xrpl_key_missing", "stellar_key_missing", "hedera_key_missing", ""]) {
    assert.equal(isWalletAddressFor("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", marker), false, marker);
  }
  assert.equal(isWalletAddressFor("eip155:8453", "0x1234"), false);
  assert.equal(isWalletAddressFor("", evm), false);
});

// 決まった種の乱数（試験を毎回同じにする）。
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

type Row = { network: string; payer: string | null; attempted_at: string; status: string; tx_hash: string | null };

/** SQL（readWalletGroups）と同じ規則で、行を network と payer で数える参照の実装。 */
function groupLikeSql(rows: readonly Row[]): WalletGroupRow[] {
  const m = new Map<string, { network: string; payer: string | null; first: string; last: string; rows: number; settled: number; tx: Set<string> }>();
  for (const r of rows) {
    if ((WALLETS_EXCLUDED_STATUSES as readonly string[]).includes(r.status)) continue;
    const payer = r.payer && /^0x[0-9a-fA-F]{40}$/.test(r.payer) ? r.payer.toLowerCase() : r.payer;
    const k = `${r.network}|${payer}`;
    const g = m.get(k) ?? { network: r.network, payer, first: r.attempted_at, last: r.attempted_at, rows: 0, settled: 0, tx: new Set<string>() };
    g.rows++;
    if (r.attempted_at < g.first) g.first = r.attempted_at;
    if (r.attempted_at > g.last) g.last = r.attempted_at;
    if (r.status === "settled") {
      g.settled++;
      if (r.tx_hash) g.tx.add(r.tx_hash.toLowerCase());
    }
    m.set(k, g);
  }
  return [...m.values()].map((g) => ({
    network: g.network,
    payer: g.payer,
    first_at: g.first,
    last_at: g.last,
    rows: g.rows,
    settled_rows: g.settled,
    settled_txs: g.tx.size,
  }));
}

const samePayer = (network: string, payer: string | null, address: string) =>
  !!payer && (network.startsWith("eip155:") ? payer.toLowerCase() === address.toLowerCase() : payer === address);

const WALLETS: readonly [string, string][] = [
  ["eip155:8453", "0x6777e11fb0a7917b8110b7dab9188aa3f6d23986"],
  ["eip155:8453", "0xC9C7B38C0942914FC8EA12063BC92DCD3B581670"],
  ["eip155:42220", "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670"],
  ["solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "34CMQ3HB3aDWPxwAbLSbQPrBtrFhi354zAsfbb3z5v2z"],
  ["xrpl:0", "r4w68TArDZjivtcFMNL7PvKf7uPg14Vev8"],
];
const STATUSES = ["settled", "settled", "settled", "settle_failed", "delivered_no_receipt", "no_402", "budget_denied", "in_flight"];

test("property: each listed wallet's settled transactions are exactly the export rows it signed", () => {
  for (let seed = 1; seed <= 200; seed++) {
    const r = rng(seed);
    const rows: Row[] = [];
    const count = 1 + Math.floor(r() * 60);
    for (let i = 0; i < count; i++) {
      const status = STATUSES[Math.floor(r() * STATUSES.length)];
      const unsigned = status === "no_402";
      const [network, payer] = WALLETS[Math.floor(r() * WALLETS.length)];
      rows.push({
        network: unsigned ? "" : network,
        payer: unsigned ? null : r() < 0.05 ? "solana_key_missing" : r() < 0.5 || !payer.startsWith("0x") ? payer : payer.toLowerCase(),
        attempted_at: new Date(Date.UTC(2026, 7, 14) + Math.floor(r() * 100) * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
        status,
        tx_hash: status === "settled" && r() < 0.9 ? `0x${seed.toString(16)}${i.toString(16).padStart(62, "0")}` : null,
      });
    }
    const body = publicWalletsFromGroups(groupLikeSql(rows), new Date("2026-11-30T00:00:00Z"));
    const exportRows = rows.filter((x) => !(WALLETS_EXCLUDED_STATUSES as readonly string[]).includes(x.status));

    // 財布ごとの tx 数 ＝ その財布が署名した settled の行の tx（重複なし）
    for (const w of body.wallets) {
      const mine = exportRows.filter(
        (x) => x.network === w.network && x.status === "settled" && x.tx_hash && samePayer(x.network, x.payer, w.address),
      );
      assert.equal(w.settled_transactions, new Set(mine.map((x) => x.tx_hash!.toLowerCase())).size, `seed ${seed} ${w.network} ${w.address}`);
      assert.equal(w.rows, exportRows.filter((x) => x.network === w.network && samePayer(x.network, x.payer, w.address)).length);
    }
    // export の settled の tx は、署名した財布が形の正しい住所なら必ず一覧にあり、和が合う
    const settledTx = exportRows.filter((x) => x.status === "settled" && x.tx_hash);
    const attributable = settledTx.filter((x) => isWalletAddressFor(x.network, x.payer));
    for (const x of attributable) {
      assert.ok(body.wallets.some((w) => w.network === x.network && samePayer(x.network, x.payer, w.address)), `seed ${seed} tx ${x.tx_hash}`);
    }
    assert.equal(body.totals.settled_transactions, new Set(settledTx.map((x) => x.tx_hash!.toLowerCase())).size);
    assert.equal(body.totals.settled_transactions - body.totals.settled_transactions_without_wallet, new Set(attributable.map((x) => x.tx_hash!.toLowerCase())).size);
    assert.equal(body.totals.rows, exportRows.length);
    // EVM の大文字小文字は 1 つの財布
    const keys = body.wallets.map((w) => `${w.network}|${w.address}`);
    assert.equal(new Set(keys).size, keys.length);
    for (const w of body.wallets) if (w.network.startsWith("eip155:")) assert.equal(w.address, w.address.toLowerCase());
  }
});

test("the body carries no balance and no field beyond the published ones", () => {
  const body = publicWalletsFromGroups(
    [{ network: "eip155:8453", payer: WALLETS[0][1], first_at: "2026-08-14T09:54:31Z", last_at: "2026-09-04T07:02:00Z", rows: 3, settled_rows: 2, settled_txs: 2 }],
    new Date("2026-11-30T00:00:00Z"),
  );
  assert.deepEqual(Object.keys(body.wallets[0]).sort(), [
    "address",
    "chain",
    "explorer_url",
    "first_used_at",
    "last_used_at",
    "network",
    "rows",
    "settled_rows",
    "settled_transactions",
  ]);
  assert.equal(body.wallets[0].chain, "Base");
  assert.doesNotMatch(JSON.stringify(body), /balance"/);
  assert.ok(body.notes.length === WALLETS_NOTES.length);
});

test("public copy: no we, em dash or semicolon in the page and notes", () => {
  const page = readFileSync("src/app/wallets/page.tsx", "utf8");
  const text = [...WALLETS_NOTES, ...[...page.matchAll(/>([^<>{}]+)</g)].map((m) => m[1])].join(" ");
  assert.doesNotMatch(text, /\b(we|our|us)\b/i);
  assert.doesNotMatch(text, /—/);
  assert.doesNotMatch(text, /;/);
});
