// ============================================================
// L1 ランナー: 買う要求と同じ要求で 402 を読む、を EVM 以外の網で（2026-12-29・tests/l1-same-request.pg.test.ts の続き）。
//
// 守ること: Solana・XRPL・Stellar・Hedera でも、宣言のクエリを付けた要求の 402 を読み、その resource.url を支払いに入れる。
//   sameTermsExceptAmount は、受取先・網・資産・支払いの口座・Gateway の別のどれが変わっても false。
//  署名は手元の試験鍵か差し替え口。店も決済も偽物で、外へは 1 本も出ない。
//
// Run: TEST_DATABASE_URL=postgres://localhost/<db> npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-same-request-lanes.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import type { ChallengeTerms } from "@/lib/observatory/l1-runner";

test("sameTermsExceptAmount: 額だけの違いは同じ、ほかの 1 つでも違えば別", async () => {
  const { sameTermsExceptAmount } = await import("@/lib/observatory/l1-runner");
  const make = (o: { payTo?: string; network?: string; asset?: string; payerChain?: string; gateway?: boolean; amount?: bigint } = {}) =>
    ({
      accept: { payTo: o.payTo ?? "0xAa" },
      isArcGateway: o.gateway ?? false,
      ledger: { amount: o.amount ?? 1n, ledgerNetwork: o.network ?? "eip155:8453", ledgerAsset: o.asset ?? "0xCc", payerChain: o.payerChain ?? "base" },
    }) as unknown as ChallengeTerms;
  assert.equal(sameTermsExceptAmount(make(), make({ amount: 9n })), true);
  assert.equal(sameTermsExceptAmount(make(), make({ asset: "0xcc" })), true);
  assert.equal(sameTermsExceptAmount(make(), make({ payTo: "0xbb" })), false);
  assert.equal(sameTermsExceptAmount(make(), make({ network: "eip155:42161" })), false);
  assert.equal(sameTermsExceptAmount(make(), make({ asset: "0xdd" })), false);
  assert.equal(sameTermsExceptAmount(make(), make({ payerChain: "arbitrum" })), false);
  assert.equal(sameTermsExceptAmount(make(), make({ gateway: true })), false);
});

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l1 same request lanes (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("L1 reads the 402 on the request it pays for, on the other chains", async (t) => {
    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BLOCKY402_DISCOVERY_SOURCE } = await import("@/lib/observatory/blocky402-discovery");
    const { STELLAR_PUBNET_CAIP2, STELLAR_USDC_SAC } = await import("@/lib/observatory/stellar402-payer");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { Keypair: SolanaKeypair } = await import("@solana/web3.js");
    const { Keypair: StellarKeypair } = await import("@stellar/stellar-sdk");
    const { Wallet } = await import("xrpl");
    const { privateKeyToAccount } = await import("viem/accounts");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;

    // 決定的な試験鍵（本物の資金とは無関係）。
    const EVM_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
    const BLIND_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
    const [solPayee, solFeePayer, solPayer] = await Promise.all([3, 4, 5].map((n) => SolanaKeypair.fromSeed(new Uint8Array(32).fill(n))));
    const stellar = (n: number) => StellarKeypair.fromRawEd25519Seed(Buffer.alloc(32, n));
    const xrpl = (n: number) => Wallet.fromEntropy(new Uint8Array(16).fill(n));
    const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
    const HEDERA_TX = "0.0.10571514@1795739901.710706809";
    const URL_ = "https://shop.example/api";

    type Lane = { name: string; accept: Record<string, unknown>; env: Record<string, string>; tx: string; source?: typeof BLOCKY402_DISCOVERY_SOURCE; payer?: string };
    const lanes: Lane[] = [
      {
        name: "Solana",
        accept: { scheme: "exact", network: SOL, amount: "4000", asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", payTo: solPayee.publicKey.toBase58(), maxTimeoutSeconds: 60, extra: { feePayer: solFeePayer.publicKey.toBase58() } },
        env: { OBSERVATORY_SOLANA_L1_ENABLED: "true", OBSERVATORY_SOLANA_SECRET_KEY: Buffer.from(solPayer.secretKey).toString("base64") },
        tx: "5".repeat(88),
      },
      {
        name: "XRPL",
        accept: { scheme: "exact", network: "xrpl:0", asset: "524C555344000000000000000000000000000000", amount: "0.01", payTo: xrpl(41).classicAddress, maxTimeoutSeconds: 300, extra: { issuer: "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De", invoiceId: "INV1", sourceTag: 804681468 } },
        env: { OBSERVATORY_XRPL_L1_ENABLED: "true", OBSERVATORY_XRPL_SEED: xrpl(9).seed!, XRPL_RPC_URL: "https://xrpl.invalid:51234/" },
        tx: "A".repeat(64),
      },
      {
        name: "Stellar",
        accept: { scheme: "exact", network: STELLAR_PUBNET_CAIP2, amount: "20000", asset: STELLAR_USDC_SAC, payTo: stellar(8).publicKey(), maxTimeoutSeconds: 300, extra: { areFeesSponsored: true } },
        env: { OBSERVATORY_STELLAR_L1_ENABLED: "true", STELLAR_PAYER_SECRET: stellar(7).secret(), STELLAR_HORIZON_URL: "http://127.0.0.1:9", STELLAR_RPC_URL: "http://127.0.0.1:9" },
        tx: "ab".repeat(32),
      },
      {
        name: "Hedera",
        accept: { scheme: "exact", network: "hedera:mainnet", asset: "0.0.0", amount: "5473255", payTo: "0.0.10963430", maxTimeoutSeconds: 120, extra: { invoiceId: "aw-test", feePayer: "0.0.10571514", facilitator: "blocky402", assetSymbol: "HBAR" } },
        env: { OBSERVATORY_HEDERA_L1_ENABLED: "true", HEDERA_PAYER_ACCOUNT_ID: "0.0.10968738", HEDERA_PAYER_PRIVATE_KEY: BLIND_KEY },
        tx: HEDERA_TX,
        source: BLOCKY402_DISCOVERY_SOURCE,
      },
      {
        // 支払いの財布と User-Agent を差し替える購入でも、読み直した後の行の財布は差し替えた方のまま。
        name: "Base, second wallet",
        accept: { scheme: "exact", network: "eip155:8453", amount: "3000", asset: BASE_USDC, payTo: `0x${"a1".repeat(20)}`, maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } },
        env: { BLIND_PURCHASES_ENABLED: "true", HIDDEN_SAMPLE_SHARE: "1", OBSERVATORY_BLIND_WALLET_PRIVATE_KEY: BLIND_KEY },
        tx: `0x${"c".repeat(64)}`,
        payer: privateKeyToAccount(BLIND_KEY).address.toLowerCase(),
      },
    ];
    const common: Record<string, string> = { OBSERVATORY_L1_ENABLED: "true", OBSERVATORY_WALLET_PRIVATE_KEY: EVM_KEY, OBSERVATORY_L1_DECLARED_QUERY_NETWORKS: ["eip155:8453", SOL, "xrpl:0", STELLAR_PUBNET_CAIP2, "hedera:mainnet"].join(",") };
    const names = [...new Set([common, ...lanes.map((l) => l.env)].flatMap((e) => Object.keys(e)))];
    const saved = Object.fromEntries(names.map((k) => [k, process.env[k]]));
    const setEnv = (env: Record<string, string | undefined>) => {
      for (const k of names) {
        if (env[k] === undefined) delete process.env[k];
        else process.env[k] = env[k];
      }
    };
    t.after(() => setEnv(saved));

    // A seller that requires a payment-identifier gets one on every chain; one whose rule cannot be met is never paid.
    const REQUIRED = { info: { required: true } };
    const SHORT = { info: { required: true }, schema: { properties: { id: { type: "string", maxLength: 40 } } } };
    const UNMET = { info: { required: true }, schema: { properties: { id: { type: "string", minLength: 129 } } } };
    const cases = lanes.flatMap((lane) => [
      { lane, name: lane.name, ident: null as Record<string, unknown> | null },
      { lane, name: `${lane.name}, identifier required`, ident: REQUIRED },
      // The EVM nonce is always 64 characters, so the short form is for the other chains.
      ...(lane.payer ? [] : [{ lane, name: `${lane.name}, identifier of at most 40 characters`, ident: SHORT }]),
      { lane, name: `${lane.name}, identifier that cannot be built`, ident: UNMET },
    ]);
    const sentIds = new Set<string>();

    for (const { lane, name, ident } of cases) {
      await t.test(name, async () => {
        setEnv({ ...common, ...lane.env });
        const network = String(lane.accept.network);
        const input = { type: "http", method: "GET", queryParams: { symbol: "AAPL" } };
        const wall = (url: string) =>
          new Response(JSON.stringify({ x402Version: 2, accepts: [lane.accept], resource: { url }, extensions: { bazaar: { info: { input } }, ...(ident ? { "payment-identifier": ident } : {}) } }), { status: 402, headers: { "content-type": "application/json" } });
        await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_payee_watchers, x402_l1_purchases, observed_purchases`);
        const item = parseCatalogItem({ resource: URL_, type: "http", x402Version: 2, accepts: [lane.accept], extensions: { bazaar: { info: { input } } }, quality: { l30DaysTotalCalls: 100, l30DaysUniquePayers: 10 } });
        await syncCatalog({ fetchResult: { items: [item], totalCount: 1, fetchedCount: 1, complete: true }, today: new Date().toISOString().slice(0, 10), ...(lane.source ? { source: lane.source } : {}) });
        await runL0ProbeBatch({ limit: 5, concurrency: 1, fetchImpl: async (url: string) => wall(url) });
        const seen: { url: string; ua: string | null; sig: string | null }[] = [];
        await runL1Batch({
          limit: 5,
          getPayerUsdcBalance: async () => 1_000_000_000n,
          getSolanaBlockhash: async () => "11111111111111111111111111111111",
          getXrplSigningInputs: async () => ({ sequence: 7, validatedLedgerIndex: 99_000_000 }),
          createStellarPayment: async () => ({ transaction: "AAAA-test" }),
          readHederaRate: async () => ({ centEquivalent: 162213n, hbarEquivalent: 30000n, expirationTime: 1795741200 }),
          createHederaPayment: async () => ({ transaction: Buffer.from("signed").toString("base64"), transactionId: HEDERA_TX }),
          fetchImpl: async (url: string, init?: RequestInit) => {
            const h = new Headers(init?.headers);
            const sig = h.get("PAYMENT-SIGNATURE") ?? h.get("X-PAYMENT");
            seen.push({ url, ua: h.get("user-agent"), sig });
            if (!sig) return wall(url);
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { "content-type": "application/json", "PAYMENT-RESPONSE": Buffer.from(JSON.stringify({ success: true, transaction: lane.tx, network, payer: "x" })).toString("base64") },
            });
          },
        });
        const FULL = `${URL_}?symbol=AAPL`;
        if (ident === UNMET) {
          assert.deepEqual(seen.filter((s) => s.sig !== null), []);
          const stopped = await db.execute(sql`SELECT status, spent_units::text AS spent, auth_nonce, raw_response_meta->>'reason' AS reason FROM x402_l1_purchases`);
          const got = (Array.isArray(stopped) ? stopped : ((stopped as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
          assert.deepEqual(got.map((r) => ({ ...r })), [{ status: "request_error", spent: "0", auth_nonce: null, reason: "payment_identifier_unbuildable" }]);
          return;
        }
        assert.deepEqual(seen.map((s) => [s.url, s.sig !== null]), [[URL_, false], [FULL, false], [FULL, true]]);
        assert.equal(new Set(seen.map((s) => s.ua)).size, 1);
        const envelope = JSON.parse(Buffer.from(seen[2].sig!, "base64").toString("utf8")) as {
          resource?: { url?: string };
          accepted?: Record<string, unknown>;
          extensions?: { "payment-identifier"?: { info?: { id?: string } } };
        };
        assert.equal(envelope.resource?.url, FULL);
        assert.equal(envelope.accepted?.payTo, lane.accept.payTo);
        assert.equal(envelope.accepted?.amount, lane.accept.amount);
        if (!ident) assert.equal(envelope.extensions, undefined);
        else {
          const id = envelope.extensions?.["payment-identifier"]?.info?.id ?? "";
          assert.match(id, /^[A-Za-z0-9_-]{16,128}$/);
          if (ident === SHORT) assert.ok(id.length <= 40, id);
          assert.ok(!sentIds.has(id), "every purchase sends its own identifier");
          sentIds.add(id);
          const kept = await db.execute(sql`SELECT payment_payload::text AS p FROM x402_l1_purchases`);
          const keptRows = (Array.isArray(kept) ? kept : ((kept as { rows?: unknown[] }).rows ?? [])) as { p: string }[];
          assert.ok(keptRows[0].p.includes(id), "the record keeps the identifier that was sent");
        }
        const raw = await db.execute(sql`SELECT payer, network, raw_response_meta->>'termsReadOnPaidRequest' AS reread FROM x402_l1_purchases`);
        const rows = [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { payer: string; network: string; reread: string | null }[])];
        assert.equal(rows.length, 1);
        assert.equal(rows[0].network, network);
        assert.equal(rows[0].reread, "true");
        if (lane.payer) assert.equal(rows[0].payer, lane.payer);
      });
    }
  });
}
