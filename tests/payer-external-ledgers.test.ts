// Run: npx tsx --test tests/payer-external-ledgers.test.ts
// 払い手ごとに「照らす台帳」を持つ照合（2026-12-07・run 20 の未記録 199 件の再発防止）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runPayerReconcile, reconcilePayerTransfers, type LoadExternalLedger } from "@/lib/settlements/payer-reconcile";
import {
  EXTERNAL_LEDGER_DAY_MARGIN,
  PAYER_EXTERNAL_LEDGERS,
  REMEASURE_FILE_KIND,
  VET402_DELIVERY_REMEASURE_BASE_URL,
  VET402_DELIVERY_REMEASURE_LEDGER,
  externalLedgerDays,
  externalLedgerFor,
  loadExternalLedgerTxHashes,
  type ExternalLedgerFetch,
} from "@/lib/settlements/payer-external-ledgers";
import { payerOutgoingOk } from "@/lib/settlements/payer-outgoing-readers";
import type { OwnWalletContext } from "@/lib/settlements/own-wallets";
import { SOLANA_MAINNET_CAIP2 } from "@/lib/observatory/sol402-payer";
import { ROBINHOOD_CAIP2 } from "@/lib/observatory/evm-lane-ingest";
import { VET402_ROBINHOOD_L1_PAYER } from "@/lib/kpi/own-payers";

const emptyReconcileHistory = async () => ({ ok: true as const, items: [] });

const SOL = SOLANA_MAINNET_CAIP2;
// 本番は SOLANA_RPC_URL があり Solana を照合する（無いと not_configured）。読み手は偽物なので値は使わない。
process.env.SOLANA_RPC_URL ||= "https://solana-rpc.test.invalid";
const RUNNER = "9VaAPD1CPE4i8pquaRwE7LvZXMmvGdgffD4Q8xJgaQRu";
const VOUCH = "34CMQ3PayerExampleVouchL1Runner11111111111";
const own: OwnWalletContext = { byNetwork: new Map([[SOL, new Set([RUNNER, VOUCH])]]) };
const NOW = new Date("2026-12-06T14:30:50.409Z");
const RECOVER = new Date("2026-12-05T15:05:50.409Z");
const DEADLINE = () => Date.now() + 25_000;

// Solana の署名は大小文字を区別する（小文字に寄せると一致しない）。
const TX_IN_RECORDS = "3sHZ6rLBFAZH1dQgKnzzwdGtrXeZGAwTqmxqFT59cpcx4dRFVtWdx4D83GNKShmjFbiQZQaGontF3qppvL8u4nFq";
const TX_SELLER_500 = "5SellerReturned500ButSettledXyZ";
const TX_IN_DB = "4IngestedFromLedgerAlreadyInDb";
const TX_NOWHERE = "2NotInAnyLedgerAbC";

function sol(tx: string, from = RUNNER) {
  return { txHash: tx, from, to: "SellerPayTo1", value: "1000", blockTime: "2026-12-04T10:00:00.000Z" };
}

function remeasureDay(date: string, txs: (string | null)[], payer = RUNNER) {
  return {
    kind: REMEASURE_FILE_KIND,
    version: 1,
    chain: "solana",
    date,
    payer,
    note: "Repeat test purchase by vet402 from a seller it paid before. Not organic demand.",
    runs: [],
    rows: txs.map((tx, i) => ({ url: `https://seller.example/${i}`, outcome: tx ? "sent" : "refused", tx })),
  };
}

function fakeFetch(files: Record<string, unknown>, status: Record<string, number> = {}): {
  fetchImpl: ExternalLedgerFetch;
  urls: string[];
} {
  const urls: string[] = [];
  return {
    urls,
    fetchImpl: async (url) => {
      urls.push(url);
      const name = url.slice(url.lastIndexOf("/") + 1);
      if (status[name]) return { status: status[name]!, json: async () => ({}) };
      if (!(name in files)) return { status: 404, json: async () => ({}) };
      return { status: 200, json: async () => files[name] };
    },
  };
}

/** 本物の設定（PAYER_EXTERNAL_LEDGERS）と本物の読み手を、偽の fetch で通す。 */
function loaderWith(fetchImpl: ExternalLedgerFetch): LoadExternalLedger {
  return async (network, payer, window, deadlineAt) => {
    const ledger = externalLedgerFor(network, payer);
    if (!ledger) return null;
    return loadExternalLedgerTxHashes(ledger, window, { deadlineAt, fetchImpl });
  };
}

const FILES = {
  "solana-2026-12-04.json": remeasureDay("2026-12-04", [TX_IN_RECORDS, null, TX_IN_DB]),
  "solana-2026-12-05.json": remeasureDay("2026-12-05", [TX_SELLER_500]),
};

test("設定: vet402-solana と Robinhood レーンが別の台帳を持ち、34CM…（vouch）は持たない", () => {
  assert.equal(PAYER_EXTERNAL_LEDGERS.length, 2);
  const l = externalLedgerFor(SOL, RUNNER);
  assert.ok(l);
  assert.equal(l.ledger, VET402_DELIVERY_REMEASURE_LEDGER);
  assert.equal(l.baseUrl, VET402_DELIVERY_REMEASURE_BASE_URL);
  assert.match(l.baseUrl, /^https:\/\/raw\.githubusercontent\.com\/vet402\/vet402-delivery\/main\/data\/remeasure$/);
  assert.equal(externalLedgerFor(SOL, "34CMQ3gG2Tg7Ugmh4cqk6EXSKKhnGfS3YnmtQTLN5ZBi"), null);
  assert.equal(externalLedgerFor("eip155:8453", RUNNER), null);
});

test("externalLedgerDays: UTC の窓に前後 1 日を足す", () => {
  assert.equal(EXTERNAL_LEDGER_DAY_MARGIN, 1);
  assert.deepEqual(
    externalLedgerDays(new Date("2026-12-03T14:30:50.409Z"), new Date("2026-12-05T14:30:50.409Z")),
    ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"],
  );
});

test("9VaAP… の送金で vet402-solana の台帳にあるものは未記録にならない（records 由来・売り手 500 とも）", async () => {
  const { fetchImpl, urls } = fakeFetch(FILES);
  const result = await runPayerReconcile({
    loadHistory: emptyReconcileHistory,

    now: NOW,
    loadRecoverLateLastSuccess: async () => RECOVER,
    persistRun: async () => {},
    deadlineAt: DEADLINE(),
    ownWallets: own,
    loadNetworks: async () => [{ network: SOL, payer: RUNNER }],
    loadTxHashes: async () => new Set([TX_IN_DB]),
    readOutgoing: async () => payerOutgoingOk([sol(TX_IN_RECORDS), sol(TX_SELLER_500), sol(TX_IN_DB)]),
    loadExternalLedger: loaderWith(fetchImpl),
    onUnrecorded: () => assert.fail("must not alert"),
  });
  const c = result.chains[0]!;
  assert.equal(c.status, "ok");
  if (c.status !== "ok") return;
  assert.equal(c.read, 3);
  assert.equal(c.matched, 1);
  assert.equal(c.matchedExternal, 2);
  assert.equal(c.unrecorded, 0);
  assert.equal(c.externalLedger, VET402_DELIVERY_REMEASURE_LEDGER);
  assert.equal(result.totalUnrecorded, 0);
  assert.equal(result.ok, true);
  assert.ok(urls.every((u) => u.startsWith(`${VET402_DELIVERY_REMEASURE_BASE_URL}/solana-`)));
});

test("9VaAP… の送金でどちらの台帳にも無いものは未記録になる", async () => {
  const alerts: string[] = [];
  const { fetchImpl } = fakeFetch(FILES);
  const result = await runPayerReconcile({
    loadHistory: emptyReconcileHistory,

    now: NOW,
    loadRecoverLateLastSuccess: async () => RECOVER,
    persistRun: async () => {},
    deadlineAt: DEADLINE(),
    ownWallets: own,
    loadNetworks: async () => [{ network: SOL, payer: RUNNER }],
    loadTxHashes: async () => new Set([TX_IN_DB]),
    readOutgoing: async () => payerOutgoingOk([sol(TX_IN_RECORDS), sol(TX_NOWHERE), sol(TX_NOWHERE.toLowerCase())]),
    loadExternalLedger: loaderWith(fetchImpl),
    onUnrecorded: (d) => alerts.push(d),
  });
  const c = result.chains[0]!;
  assert.equal(c.status, "ok");
  if (c.status !== "ok") return;
  assert.equal(c.matchedExternal, 1);
  assert.equal(c.unrecorded, 2);
  assert.deepEqual(c.unrecordedTxs, [TX_NOWHERE, TX_NOWHERE.toLowerCase()].sort());
  assert.equal(result.ok, false);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0]!, new RegExp(TX_NOWHERE));
});

test("34CM…（vouch の払い手）の照合は今までどおり: 別の台帳を読まず、DB に無ければ未記録", async () => {
  const { fetchImpl, urls } = fakeFetch(FILES);
  const result = await runPayerReconcile({
    loadHistory: emptyReconcileHistory,

    now: NOW,
    loadRecoverLateLastSuccess: async () => RECOVER,
    persistRun: async () => {},
    deadlineAt: DEADLINE(),
    ownWallets: own,
    loadNetworks: async () => [{ network: SOL, payer: VOUCH }],
    loadTxHashes: async () => new Set([TX_IN_DB]),
    // TX_IN_RECORDS は vet402-solana の台帳にあるが、34CM… からの送金なら照らさない。
    readOutgoing: async () => payerOutgoingOk([sol(TX_IN_DB, VOUCH), sol(TX_IN_RECORDS, VOUCH)]),
    loadExternalLedger: loaderWith(fetchImpl),
    onUnrecorded: () => {},
  });
  assert.equal(urls.length, 0);
  const c = result.chains[0]!;
  assert.equal(c.status, "ok");
  if (c.status !== "ok") return;
  assert.equal(c.matched, 1);
  assert.equal(c.unrecorded, 1);
  assert.deepEqual(c.unrecordedTxs, [TX_IN_RECORDS]);
  assert.equal("matchedExternal" in c, false);
  assert.equal("externalLedger" in c, false);
  assert.equal(result.ok, false);
});

test("別の台帳が読めない（HTTP 500）→ unavailable・ok false（未記録 0 で ok にしない）", async () => {
  const unavailable: string[] = [];
  const { fetchImpl } = fakeFetch(FILES, { "solana-2026-12-04.json": 500 });
  const result = await runPayerReconcile({
    loadHistory: emptyReconcileHistory,

    now: NOW,
    loadRecoverLateLastSuccess: async () => RECOVER,
    persistRun: async () => {},
    deadlineAt: DEADLINE(),
    ownWallets: own,
    loadNetworks: async () => [{ network: SOL, payer: RUNNER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([sol(TX_IN_RECORDS)]),
    loadExternalLedger: loaderWith(fetchImpl),
    onUnavailable: (d) => unavailable.push(d),
  });
  const c = result.chains[0]!;
  assert.equal(c.status, "unavailable");
  if (c.status !== "unavailable") return;
  assert.equal(c.reason, "external_ledger_unavailable");
  assert.match(c.detail ?? "", /2026-12-04: HTTP 500/);
  assert.equal(result.ok, false);
  assert.equal(result.anyUnavailable, true);
  assert.equal(unavailable.length, 1);
});

test("別の台帳の形が違う（払い手が違う）→ ok: false", async () => {
  const ledger = externalLedgerFor(SOL, RUNNER)!;
  const { fetchImpl } = fakeFetch({ "solana-2026-12-04.json": remeasureDay("2026-12-04", [TX_IN_RECORDS], "SomeoneElse") });
  const out = await loadExternalLedgerTxHashes(
    ledger,
    { from: new Date("2026-12-04T01:00:00Z"), to: new Date("2026-12-04T02:00:00Z") },
    { deadlineAt: DEADLINE(), fetchImpl },
  );
  assert.equal(out.ok, false);
  if (!out.ok) assert.match(out.detail, /payer is "SomeoneElse"/);
});

test("404 の日は空として扱い、missingDays に出す", async () => {
  const ledger = externalLedgerFor(SOL, RUNNER)!;
  const { fetchImpl } = fakeFetch(FILES);
  const out = await loadExternalLedgerTxHashes(
    ledger,
    { from: new Date("2026-12-04T01:00:00Z"), to: new Date("2026-12-05T02:00:00Z") },
    { deadlineAt: DEADLINE(), fetchImpl },
  );
  assert.equal(out.ok, true);
  if (!out.ok) return;
  assert.deepEqual(out.days, ["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
  assert.deepEqual(out.missingDays, ["2026-12-03", "2026-12-06"]);
  assert.deepEqual([...out.txHashes].sort(), [TX_IN_DB, TX_IN_RECORDS, TX_SELLER_500].sort());
});

const ROBINHOOD_EIGHT = [
  "0x57500ec8fd86daaa5b96ea83f71a2f56643dd3be9ca9aad279dc13becf9a32c7",
  "0x1c3a7fb9ba50603a0aa379fc3f1da3bb41e3f83e84bd379c1a1addebe561bdbd",
  "0x003aaf5097f46430b1db458e427dfed538fb82212be7e2e8daf76fab5dc79949",
  "0xb80ac2ed05804a10ad0bf88469f08a9fc229f34428237aeeb73e9536529e7933",
  "0xec750aafc03b0cfb3d86fdbc4d7c178b285cc024d972f1b04f91d6b931a0fdee",
  "0x05d5f69ad3c002159632e9a51599ae70eb7fe584e1320a0008fb01b2def90d79",
  "0x68052a3e88d6787f828a4025660e4f6f32ed636eb265848aea9a56e465183bf1",
  "0x741dd6501223dbd9a3b90df389daa4c8fffdf36a08a0989c6958a99aaf077d14",
];

test("eip155:4663 の Robinhood レーン 8 件は本体の未記録に数えない", async () => {
  const ledger = externalLedgerFor(ROBINHOOD_CAIP2, VET402_ROBINHOOD_L1_PAYER.toLowerCase());
  assert.ok(ledger, "ingest で本体の払い元になった財布は、別レーンの台帳として照らす");
  assert.equal(ledger.ledger, "vet402_delivery_robinhood");
  const body = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/evm-lane/robinhood-roots.json"), "utf8"));
  const loaded = await loadExternalLedgerTxHashes(
    ledger,
    { from: new Date("2026-09-30T00:00:00Z"), to: new Date("2026-10-02T00:00:00Z") },
    {
      deadlineAt: DEADLINE(),
      fetchImpl: async (url) => {
        assert.equal(url, ledger.baseUrl);
        return { status: 200, json: async () => body };
      },
    },
  );
  assert.equal(loaded.ok, true);
  if (!loaded.ok) return;
  for (const tx of ROBINHOOD_EIGHT) assert.equal(loaded.txHashes.has(tx), true, tx);
  const nowhere = `0x${"ab".repeat(32)}`;
  const rec = reconcilePayerTransfers({
    network: ROBINHOOD_CAIP2,
    payer: VET402_ROBINHOOD_L1_PAYER,
    transfers: [...ROBINHOOD_EIGHT, nowhere].map((txHash) => ({
      txHash,
      from: VET402_ROBINHOOD_L1_PAYER,
      to: "0x0cCd097f92475d3EAf88e3b73e38a4DD4CB08667",
      value: "1000",
      blockTime: "2026-09-30T12:32:00.779Z",
    })),
    purchaseTxHashes: new Set(),
    externalTxHashes: loaded.txHashes,
    ownWallets: { byNetwork: new Map() },
  });
  assert.equal(rec.matchedExternal, 8);
  assert.equal(rec.unrecorded, 1);
  assert.deepEqual(rec.unrecordedTxs, [nowhere]);
});

test("時間切れは ok: false（読めた分だけで照らさない）", async () => {
  const ledger = externalLedgerFor(SOL, RUNNER)!;
  const { fetchImpl } = fakeFetch(FILES);
  const out = await loadExternalLedgerTxHashes(
    ledger,
    { from: new Date("2026-12-04T01:00:00Z"), to: new Date("2026-12-05T02:00:00Z") },
    { deadlineAt: Date.now() - 1, fetchImpl },
  );
  assert.equal(out.ok, false);
  if (!out.ok) assert.match(out.detail, /^budget/);
});
