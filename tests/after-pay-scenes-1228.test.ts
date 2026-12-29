// after-pay の要約を、網ごとの本物の読み手（RPC だけ偽物）に通した場面の表（2026-12-28 点検の 38 場面と、時間切れ 6 場面）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { pad } from "viem";
import { buildAfterPay, type AfterPayDeps, type AfterPayGround, type DeclaredAccept } from "@/lib/after-pay/check";
import type { LastDelivered } from "@/lib/after-pay/summary";
import { checkAfterPaymentOutput } from "@/lib/mcp/schemas";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { TEMPO_USDC_E } from "@/lib/observatory/mpp-payer";
import { BASE_USDC, evmChainFor } from "@/lib/observatory/x402-payer";
import { eurcAssetForNetwork } from "@/lib/observatory/chains";
import type { PaymentProofReaders } from "@/lib/payment-proof/chain";
import { readPaymentProof } from "@/lib/payment-proof/handle";

delete process.env.DATABASE_URL;

const BASE = "eip155:8453";
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const STELLAR = "stellar:pubnet";
const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const STELLAR_USDC = `USDC:${ISSUER}`;
const RLUSD = "RLUSD:rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De";
const USD1 = "0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d";
const EURC = eurcAssetForNetwork(BASE)!;
const a = (d: string) => `0x${d.repeat(40)}`;
const [PAYER, SELLER, STRANGER, OTHER_TOKEN] = ["1", "2", "5", "9"].map(a) as [string, string, string, string];
const [ALICE, SHOP, CAROL] = ["A", "B", "C"].map((x) => x.repeat(43)) as [string, string, string];
const HASH = "ab".repeat(32);
const URL_A = "https://seller.example/v1/q";
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

// ---- 偽の RPC ----
type Leg = [asset: string, from: string, to: string, amount: bigint];
const receipt = (legs: Leg[], extra: object = {}) => ({
  status: "success", blockNumber: 9n,
  logs: legs.map(([address, from, to, amount]) => ({
    address, data: `0x${amount.toString(16).padStart(64, "0")}`,
    topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", ...[from, to].map((x) => pad(x as `0x${string}`, { size: 32 }))],
  })),
  ...extra,
});
const chainClient = (chainId: number, got: object) => ({ getChainId: async () => chainId, getTransactionReceipt: async () => got });
const evm = (legs: Leg[], extra: object = {}, chainId = 8453) => ({ evm: () => chainClient(chainId, receipt(legs, extra)) }) as never as PaymentProofReaders;
const tempo = (legs: Leg[]) => ({ tempo: () => chainClient(4217, receipt(legs)) }) as never as PaymentProofReaders;
type Row = [owner: string, before: number, after: number, mint?: string];
const solana = (rows: Row[] | "missing" | "failed") => ({
  solana: () => ({
    getGenesisHash: async () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
    getSignatureStatus: async () => ({ value: rows === "missing" ? null : { slot: 5, err: rows === "failed" ? {} : null, confirmationStatus: "finalized" } }),
    getTransaction: async () => {
      const side = (i: 1 | 2) => (rows as Row[]).map((r, accountIndex) => ({ accountIndex, owner: r[0], mint: r[3] ?? SOLANA_USDC_MINT, uiTokenAmount: { amount: String(r[i]), decimals: 6 } }));
      return { slot: 5, meta: { err: null, preTokenBalances: side(1), postTokenBalances: side(2) } };
    },
  }),
}) as never as PaymentProofReaders;
const xrpl = (delivered_amount: unknown, result = "tesSUCCESS") => ({
  xrpl: () => async (method: string) =>
    method === "server_info"
      ? { info: { network_id: 0 } }
      : { validated: true, ledger_index: 7, TransactionType: "Payment", Account: "rPayer", Destination: "rSeller", meta: { TransactionResult: result, delivered_amount } },
}) as never as PaymentProofReaders;
const op = (amount: string, to = "GSELLER", asset: object = { asset_code: "USDC", asset_issuer: ISSUER }) => ({ type: "payment", from: "GPAYER", to, amount, ...asset });
const stellar = (ops: object[]) => ({
  stellar: () => ({
    root: async () => ({ network_passphrase: "Public Global Stellar Network ; September 2015" }),
    transaction: async () => ({ successful: true, hash: HASH, ledger: 9, operation_count: ops.length, created_at: "2026-12-01T00:00:00Z" }),
    operations: async () => ({ _embedded: { records: ops } }),
    effects: async () => ({ _embedded: { records: [] } }),
  }),
}) as never as PaymentProofReaders;

// ---- 場面 ----
type Listing = { accepts: DeclaredAccept[]; method?: string; obs?: string };
type Scene = {
  readers: PaymentProofReaders; network?: string; payer?: string; noUrl?: boolean; listings?: Listing[];
  last?: [asset: string, units: string, to: string] | null; lastBy?: Record<string, [asset: string, units: string, to: string]>;
  counts?: [paid: number, delivered: number, settledNotDelivered: number]; extra?: Partial<AfterPayDeps>;
};
type Want = [answer: string, next: string, money: [amount: string | null, to: string | null, vs?: string], more?: { tests?: string; grounds?: AfterPayGround[]; refund?: RegExp; lastPrice?: string | null }];

const listed = (network: string, pay_to: string, asset: string | null): Listing[] => [{ accepts: [{ network, pay_to, asset }] }];
const row = (l: Listing) => ({
  ref: { endpoint_id: "e".repeat(64), resource_id: "r".repeat(64), observatory_id: l.obs ?? id(1), canonical_url: URL_A, method: l.method ?? "GET", payee_id: null, catalog_status: "listed" as const, first_seen: null, last_seen: null },
  accepts: l.accepts,
});
const lastOf = ([asset, amount_units, pay_to]: [string, string, string]): LastDelivered => ({ pay_to, asset, amount_units, delivered_at: "2026-01-02T00:00:00Z" });

async function run(s: Scene) {
  const network = s.network ?? BASE;
  const rows = (s.listings ?? listed(BASE, SELLER, BASE_USDC.toLowerCase())).map(row);
  const deps: AfterPayDeps = {
    now: () => new Date("2026-12-28T00:00:00.000Z"),
    proof: (input) => readPaymentProof(input, { readers: s.readers }),
    listingsByUrl: async () => rows,
    listingsByTx: async () => [],
    listingsByPayee: async () => rows,
    pastPayees: async () => [],
    delivery: async () =>
      s.counts
        ? {
            field: {
              paidAttempts30d: s.counts[0], delivered30d: s.counts[1], settledNotDelivered30d: s.counts[2], deliveryRateLowerBps30d: null, deliveryRateBand30d: "insufficient",
              lastAttemptAt30d: null, lastDeliveredAt30d: null, recordUrl: "https://vet402.com/observatory/e/x", network,
            },
            purchase_networks: [network],
          }
        : null,
    lastDelivered: async ({ endpointIds }) => {
      if (s.lastBy) {
        const hit = [...endpointIds].reverse().find((e) => s.lastBy![e!]);
        return hit ? lastOf(s.lastBy[hit]!) : null;
      }
      return s.last ? lastOf(s.last) : null;
    },
    ...s.extra,
  };
  const solanaTx = network === SOL;
  const transaction = solanaTx ? "5".repeat(88) : network === STELLAR || network === "xrpl:0" ? HASH : `0x${HASH}`;
  const out = await buildAfterPay({ network, transaction, payer: s.payer ?? null, url: s.noUrl ? null : URL_A, method: null }, deps);
  checkAfterPaymentOutput.parse(JSON.parse(JSON.stringify(out)));
  return out;
}

// ---- 文 ----
const UNSEEN = "vet402 did not see the response to your request.";
/** 争う理由がある時（grounds が空でない）は、根拠の文をそのまま送らせる。 */
const CLOSE_WITH_GROUNDS = `Do not pay again. If no usable response reached you, send refund_basis.summary to the seller of the URL you called. If it came back with no results in it, ask the seller whether it charges for that. vet402 counts a non-empty 2xx as delivered and does not judge the results. ${UNSEEN}`;
const CLOSE = `Do not pay again. refund_basis lists no reason to dispute this payment. If no usable response reached you, send the seller your request and the response you got, with refund_basis.summary. If it came back with no results in it, ask the seller whether it charges for that. vet402 counts a non-empty 2xx as delivered and does not judge the results. ${UNSEEN}`;
const NO_402 = " If you did not keep that 402, GET https://vet402.com/api/v1/diagnose with the url and method you paid reads the seller's current one, which can have changed since.";
const TERMS = "Compare money.to and money.amount with the payTo and amount in the 402 you accepted.";
const ASSET = `Do not pay again. Compare payment.asset with the asset in the 402 you accepted. ${UNSEEN}${NO_402}`;
const OPEN = "Do not pay again yet. Open payment.explorer. vet402 does not read transfers of other assets here.";
const WITHOUT_PAYER = "Do not pay again yet. Open payment.explorer. Transfers from other wallets can be in it, and asking again without payer reads them.";
const FAILED = "Do not pay again yet. The signed payment may still be usable until it expires. Sign a new one only after it has expired and a later finalized block shows it unused.";
const EXPLORER = "Do not pay again yet. Look the transaction up in an explorer of that network.";
const names = (what: string, chain: string, price = "") => `${what} moved on ${chain} to a recipient this listing names${price ? `, and the amount equals the ${price} of vet402's last delivered purchase here` : ""}.`;
const OTHER_ASSET = ", in an asset the listing does not name or writes differently";
const none = (chain: string) => `no purchase by vet402 on ${chain} in 30 days in its feed of active listings`;
const USDC_LAST: [string, string, string] = [BASE_USDC, "7000", SELLER];
const pay = (amount: bigint, to = SELLER, asset = BASE_USDC): Leg => [asset, PAYER, to, amount];
const STELLAR_LAST: [string, string, string] = [STELLAR_USDC, "9300", "GSELLER"];
const onStellar = (ops: object[], asset = STELLAR_USDC): Scene => ({ network: STELLAR, readers: stellar(ops), listings: listed(STELLAR, "GSELLER", asset), last: STELLAR_LAST });
const onXrpl = (readers: PaymentProofReaders, asset: string | null, payer?: string): Scene => ({ network: "xrpl:0", readers, payer, listings: listed("xrpl:0", "rSeller", asset) });
const onSolana = (readers: PaymentProofReaders, payer?: string): Scene => ({ network: SOL, readers, payer, listings: listed(SOL, SHOP, SOLANA_USDC_MINT) });

const SCENES: Record<string, [Scene, Want]> = {
  "受取先も額も同じ": [{ readers: evm([pay(7000n)]), last: USDC_LAST }, [names("0.007 USDC", "Base", "0.007 USDC"), CLOSE, ["0.007 USDC", SELLER, "same"], { tests: none("Base") }]],
  "記録の額なし・5 USDC": [{ readers: evm([pay(5_000_000n)]) }, [names("5 USDC", "Base"), CLOSE, ["5 USDC", SELLER], { lastPrice: null }]],
  "url なし・掲載 1 件": [
    { readers: evm([pay(7000n)]), noUrl: true, last: USDC_LAST },
    [
      "0.007 USDC moved on Base to a recipient that a listing vet402 looked up names, and the amount equals the 0.007 USDC of vet402's last delivered purchase of that listing.",
      CLOSE.replace("again. ", "again. Check that payee.listing.url is the URL you paid, or ask again with url. "), ["0.007 USDC", SELLER, "same"],
    ],
  ],
  "payer は取引の送り手、USDC は別の財布から": [
    { readers: evm([[BASE_USDC, STRANGER, SELLER, 7000n]], { from: PAYER }), payer: PAYER },
    ["This transaction succeeded on Base, and vet402 could not read a transfer of USDC or EURC from the payer you sent.", WITHOUT_PAYER, [null, null], { tests: "not looked up", grounds: [] }],
  ],
  "payer は別の資産を動かし、USDC は別の財布から": [
    { readers: evm([[OTHER_TOKEN, PAYER, SELLER, 1n], [BASE_USDC, STRANGER, SELLER, 7000n]]), payer: PAYER },
    ["This transaction succeeded on Base, and vet402 could not read a transfer of USDC or EURC from the payer you sent.", WITHOUT_PAYER, [null, null], { grounds: [] }],
  ],
  "Solana: payer は別の mint、USDC は別の財布から": [
    onSolana(solana([[ALICE, 100, 0], [SHOP, 0, 100], [CAROL, 9, 0, "OtherMint"]]), CAROL),
    ["This transaction succeeded on Solana, and vet402 could not read a transfer of USDC from the payer you sent.", WITHOUT_PAYER, [null, null], { grounds: [] }],
  ],
  "Solana: 受取先も額も同じ": [
    { ...onSolana(solana([[ALICE, 7000, 0], [SHOP, 0, 7000]])), last: [SOLANA_USDC_MINT, "7000", SHOP] },
    [names("0.007 USDC", "Solana", "0.007 USDC"), CLOSE, ["0.007 USDC", SHOP, "same"]],
  ],
  "Solana: 受け手が 2 人": [
    onSolana(solana([[ALICE, 1000, 0], [SHOP, 0, 900], [CAROL, 0, 100]]), ALICE),
    ["Money moved on Solana to more than one recipient, so vet402 cannot tell which transfer is this payment.", `Do not pay again. Compare the transfers at payment.explorer with the 402 you accepted.${NO_402}`, [null, null]],
  ],
  "Solana: 送り手が 2 人、受け手が 1 人": [
    onSolana(solana([[ALICE, 500, 0], [CAROL, 400, 0], [SHOP, 0, 900]])),
    [names("0.0005 USDC, one of several transfers to one address,", "Solana"), CLOSE, ["0.0005 USDC", SHOP], { refund: /several transfers to that address\. The amount above is one of them\./ }],
  ],
  "Solana: 受け手を読めない": [
    onSolana(solana([[ALICE, 100, 0]])),
    ["0.0001 USDC left the sending wallet on Solana, and vet402 could not read who received it.", `Do not pay again. Compare the transfer at payment.explorer with the 402 you accepted.${NO_402}`, ["0.0001 USDC", null]],
  ],
  "Solana: 失敗": [onSolana(solana("failed")), ["This transaction failed on Solana and moved no payment.", FAILED, [null, null], { grounds: ["payment_failed"] }]],
  "Solana: 見つからない": [
    onSolana(solana("missing")),
    ["This transaction is not found on Solana yet, so vet402 cannot say whether money moved.", "Do not pay again yet. Ask again in 30 seconds with the same transaction. Not found yet does not mean the payment failed.", [null, null], { grounds: ["payment_not_found"] }],
  ],
  "Tempo: 手数料だけ": [
    { network: "eip155:4217", readers: tempo([[TEMPO_USDC_E, PAYER, "0xfeec000000000000000000000000000000000000", 34n]]) },
    ["This transaction succeeded on Tempo, and vet402 could not read a transfer of USDC.e in it.", OPEN, [null, null]],
  ],
  "Tempo: 支払いと手数料": [
    { network: "eip155:4217", readers: tempo([[TEMPO_USDC_E, PAYER, SELLER, 40_000n], [TEMPO_USDC_E, PAYER, "0xfeec000000000000000000000000000000000000", 34n]]), listings: listed("eip155:4217", SELLER, TEMPO_USDC_E.toLowerCase()), last: [TEMPO_USDC_E, "40000", SELLER] },
    [names("0.04 USDC.e", "Tempo", "0.04 USDC.e"), CLOSE, ["0.04 USDC.e", SELLER, "same"]],
  ],
  "Celo: 手数料だけ": [
    { network: "eip155:42220", readers: evm([[evmChainFor("eip155:42220")!.usdc, PAYER, a("0"), 5n], [evmChainFor("eip155:42220")!.usdc, a("0"), STRANGER, 5n]], {}, 42220) },
    ["This transaction succeeded on Celo, and vet402 could not read a transfer of USDC in it.", OPEN, [null, null]],
  ],
  "BNB: USD1（18 桁）": [
    { network: "eip155:56", readers: evm([[USD1, PAYER, SELLER, 10n ** 16n]], {}, 56), listings: listed("eip155:56", SELLER, USD1), last: [USD1, "10000", SELLER] },
    [names("0.01 USD1", "BNB Chain", "0.01 USD1"), CLOSE, ["0.01 USD1", SELLER, "same"]],
  ],
  "XRPL: RLUSD、掲載は別の書き方": [
    onXrpl(xrpl({ currency: "524C555344000000000000000000000000000000", issuer: RLUSD.slice(6), value: "0.01" }), "RLUSD"),
    [names(`0.01 RLUSD`, "XRPL").replace(".", ".").replace(/\.$/, `${OTHER_ASSET}.`), ASSET, ["0.01 RLUSD", "rSeller"]],
  ],
  "XRPL: XRP": [onXrpl(xrpl("12"), "XRP"), [names("0.000012 XRP", "XRPL"), CLOSE, ["0.000012 XRP", "rSeller"]]],
  "XRPL: ほかの IOU": [onXrpl(xrpl({ currency: "PAY AGAIN OK", issuer: "rI", value: "5" }), null), [names("A payment of an amount vet402 could not read", "XRPL"), CLOSE, [null, "rSeller"]]],
  "XRPL: 発行者の無い RLUSD": [onXrpl(xrpl({ currency: "RLUSD", value: "5" }), null), [names("A payment of an amount vet402 could not read", "XRPL"), CLOSE, [null, "rSeller"]]],
  "XRPL: 受け取られた額が無い": [
    onXrpl(xrpl("unavailable"), "XRP", "rPayer"),
    ["This transaction succeeded on XRPL, and vet402 could not read the amount of the payment in it.", `Do not pay again yet. Compare the payment at payment.explorer with the 402 you accepted.${NO_402}`, [null, null], { refund: /could not read the amount of the payment/ }],
  ],
  "XRPL: tec の失敗": [onXrpl(xrpl(undefined, "tecPATH_DRY"), "XRP"), ["This transaction failed on XRPL and moved no payment.", FAILED, [null, null], { grounds: ["payment_failed"] }]],
  "Stellar: 受取先も額も同じ（7 桁）": [onStellar([op("0.0093")]), [names("0.0093 USDC", "Stellar", "0.0093 USDC"), CLOSE, ["0.0093 USDC", "GSELLER", "same"]]],
  "Stellar: 掲載は SAC の書き方": [
    onStellar([op("0.0093")], "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75"),
    [`0.0093 USDC moved on Stellar to a recipient this listing names${OTHER_ASSET}, and the amount equals the 0.0093 USDC of vet402's last delivered purchase here.`, ASSET, ["0.0093 USDC", "GSELLER", "same"]],
  ],
  "Stellar: 同じ宛先へ 2 本": [
    onStellar([op("0.0093"), op("0.005")]),
    [names("0.0093 USDC, one of several transfers to one address,", "Stellar"), CLOSE, ["0.0093 USDC", "GSELLER"], { refund: /several transfers to that address\. The amount above is one of them\./ }],
  ],
  "Stellar: 同じ宛先へ USDC と XLM": [
    onStellar([op("0.0093"), op("5", "GSELLER", { asset_type: "native" })]),
    [names("0.0093 USDC, one of several transfers to one address,", "Stellar"), CLOSE, ["0.0093 USDC", "GSELLER"]],
  ],
  "Stellar: 発行者の違う USDC": [
    onStellar([op("1", "GSELLER", { asset_code: "USDC", asset_issuer: "GFAKE" })]),
    [`A payment (raw amount in payment.amount) moved on Stellar to a recipient this listing names${OTHER_ASSET}.`, ASSET, [null, "GSELLER"]],
  ],
  "読まない網: Hedera": [{ network: "hedera:mainnet", readers: {} }, ["vet402 does not read this network, so it cannot say whether money moved.", EXPLORER, [null, null], { grounds: ["unsupported_network"] }]],
  "読まない網: Polygon": [{ network: "eip155:137", readers: {} }, ["vet402 does not read this network, so it cannot say whether money moved.", EXPLORER, [null, null], { grounds: ["unsupported_network"] }]],
  "vet402 の試行 3 件は決済に失敗しただけ": [
    { readers: evm([pay(7000n)]), counts: [3, 0, 0] },
    [names("0.007 USDC", "Base"), CLOSE, ["0.007 USDC", SELLER], { tests: "vet402's own past purchases on Base in 30 days: 3 paid attempts, 0 delivered, 0 settled without a usable response, and 3 had no confirmed payment, or a result vet402 could not judge or caused itself", grounds: [] }],
  ],
  "vet402 の試行 3 件は決済され、届かなかった": [
    { readers: evm([pay(7000n)]), counts: [3, 0, 3] },
    [names("0.007 USDC", "Base"), CLOSE_WITH_GROUNDS, ["0.007 USDC", SELLER], { tests: "vet402's own past purchases on Base in 30 days: 3 paid attempts, 0 delivered, 3 settled without a usable response", grounds: ["seller_not_delivering_in_vet402_record"] }],
  ],
  "同じ宛先へ 2 本（payer なし）": [
    { readers: evm([pay(7000n), [BASE_USDC, STRANGER, SELLER, 3000n]]), last: USDC_LAST },
    [names("0.007 USDC, one of several transfers to one address,", "Base"), CLOSE, ["0.007 USDC", SELLER]],
  ],
  "同じ宛先へ 2 つの資産": [
    { readers: evm([pay(7000n), pay(9000n, SELLER, EURC)]), last: USDC_LAST },
    [names("0.009 EURC, one of several transfers to one address,", "Base").replace(/\.$/, `${OTHER_ASSET}.`), ASSET, ["0.009 EURC", SELLER]],
  ],
  "GET と POST の行: 前の額は、見せている行の物だけ": [
    { readers: evm([pay(7000n)]), listings: [{ ...listed(BASE, SELLER, null)[0]! }, { ...listed(BASE, SELLER, null)[0]!, method: "POST", obs: id(2) }], lastBy: { [id(1)]: USDC_LAST, [id(2)]: [BASE_USDC, "9000", SELLER] } },
    [names("0.007 USDC", "Base", "0.007 USDC"), CLOSE, ["0.007 USDC", SELLER, "same"], { lastPrice: "0.007 USDC" }],
  ],
  "別の売り手・同じ額": [
    { readers: evm([pay(7000n, STRANGER)]), last: USDC_LAST },
    [
      "0.007 USDC moved on Base to an address this listing does not name now, and the amount equals the 0.007 USDC of vet402's last delivered purchase here.",
      `Do not pay again. ${TERMS} If they match, ask the seller of the URL you called for the response. If they differ, check that this hash is your payment, then send refund_basis.summary to the seller of the URL you called.${NO_402}`,
      ["0.007 USDC", STRANGER, "same"], { grounds: ["paid_to_not_declared_pay_to"] },
    ],
  ],
  "失敗": [{ readers: evm([], { status: "reverted" }) }, ["This transaction failed on Base and moved no payment.", FAILED, [null, null], { tests: "not looked up", grounds: ["payment_failed"] }]],
};

/** 時間切れの 6 場面。上限 60ms で、終わらない読みを 1 つずつ置く。 */
const hang = () => new Promise<never>(() => {});
const late = (extra: Partial<AfterPayDeps>, more: Partial<Scene> = {}): Scene => ({ readers: evm([pay(7000n)]), last: USDC_LAST, counts: [1, 1, 0], ...more, extra: { budgetMs: 60, ...extra } });
const UNFINISHED: Want = ["0.007 USDC moved on Base, and vet402 did not finish comparing the recipient.", `Do not pay again. ${TERMS} Ask again in 30 seconds for the comparison.${NO_402}`, ["0.007 USDC", SELLER], { tests: "not read, because the lookup did not finish", grounds: [] }];
const LATE: Record<string, [Scene, Want]> = {
  "url の掲載": [late({ listingsByUrl: hang }), UNFINISHED],
  "取引の索引": [late({ listingsByTx: hang }, { noUrl: true }), UNFINISHED],
  "受取先の索引": [late({ listingsByPayee: hang }, { noUrl: true }), UNFINISHED],
  "前の受取先": [late({ pastPayees: hang }, { readers: evm([pay(7000n, STRANGER)]) }), [UNFINISHED[0], UNFINISHED[1], ["0.007 USDC", STRANGER], UNFINISHED[3]]],
  "配達の記録": [late({ delivery: hang }), [names("0.007 USDC", "Base", "0.007 USDC"), CLOSE, ["0.007 USDC", SELLER, "same"], { tests: "not read, because the lookup did not finish", grounds: [] }]],
  "前の額とブロックの時刻": [late({ lastDelivered: hang, paidAt: hang }), [names("0.007 USDC", "Base"), CLOSE, ["0.007 USDC", SELLER], { lastPrice: null, grounds: [] }]],
};

test("場面の数", () => assert.deepEqual([Object.keys(SCENES).length, Object.keys(LATE).length], [36, 6]));

for (const [group, scenes] of [["場面", SCENES], ["時間切れ", LATE]] as const) {
  for (const [name, [scene, [answer, next, [amount, to, vs], more]]] of Object.entries(scenes)) {
    test(`${group}: ${name}`, { timeout: 10_000 }, async () => {
      const out = await run(scene);
      const s = out.summary;
      assert.equal(s.answer, answer);
      // payer を渡していない場面では、読めた送り主が自分の財布かを先に見させる。
      const from = scene.payer ? null : out.payment.from;
      const sender = from ? `Do not pay again. First see whether ${from} is your wallet. If it is not, this may be another wallet's payment, so look for your own transaction hash. ` : "Do not pay again. ";
      assert.equal(s.next, next.replace(/^Do not pay again\. /, sender));
      const again = next.startsWith("Do not pay again. ");
      assert.deepEqual([s.do, s.money.moved], again ? ["do_not_pay_again", "yes"] : ["do_not_pay_again_yet", answer.includes(" failed on ") ? "no" : "unknown"]);
      assert.deepEqual([s.money.amount, s.money.to, s.money.amount_vs_last_price], [amount, to, vs ?? "not_compared"]);
      if (more?.tests) assert.equal(s.record.tests, more.tests);
      if (more?.grounds) assert.deepEqual(out.refund_basis.grounds, more.grounds);
      if (more?.refund) assert.match(out.refund_basis.summary!, more.refund);
      if (more?.lastPrice !== undefined) assert.equal(s.record.last_price, more.lastPrice);
      if (s.money.amount === null) assert.equal(out.null_reasons["summary.money.amount"], out.payment.status === "confirmed" ? "could_not_tell" : out.payment.status === "unsupported_network" ? "not_looked_up" : "none_found");
      assert.doesNotMatch(JSON.stringify(s), /PAY AGAIN OK|seller\.example/);
    });
  }
}

test("掲載か配達の記録の読みが失敗した時は、答えを作らずに投げる（入口が 503 にする）", async () => {
  const down = async () => { throw new Error("db"); };
  for (const extra of [{ listingsByUrl: down }, { delivery: down }]) await assert.rejects(run({ readers: evm([pay(7000n)]), extra }), /db/);
});
