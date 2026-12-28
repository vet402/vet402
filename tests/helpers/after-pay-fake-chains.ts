// after-pay に渡す、網ごとの偽の読み手（EVM・Tempo・Solana・XRPL・Stellar）と、掲載の偽物。
/* eslint-disable @typescript-eslint/no-explicit-any -- 網ごとの RPC の答えを真似る偽物 */
import { pad } from "viem";
import { buildAfterPay } from "@/lib/after-pay/check";
import { readPaymentProof } from "@/lib/payment-proof/handle";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
delete process.env.DATABASE_URL;
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const a = (d: string) => `0x${d.repeat(40)}`;
export const [PAYER, SELLER, OTHER_SELLER, STRANGER] = ["1", "2", "4", "5"].map(a) as [string, string, string, string];
export const LISTED_URL = "https://seller.example/v1/q",
  BASE = "eip155:8453",
  SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  HASH = "ab".repeat(32),
  EVM_TX = "0x" + HASH,
  SOLANA_TX = "5".repeat(88),
  XRPL_TX = "AB".repeat(32);
export const list = (accepts: any[], n = 1, method = "GET", url = LISTED_URL) => ({
  ref: {
    endpoint_id: "e",
    resource_id: "r",
    observatory_id: `00000000-0000-4000-8000-00000000000${n}`,
    canonical_url: url,
    method,
    payee_id: null,
    catalog_status: "listed",
    first_seen: null,
    last_seen: null,
  },
  accepts,
});
const c = (id: number, m: any[], o: any) => ({
  getChainId: async () => id,
  getTransactionReceipt: async () => {
    if (o.missing) throw Object.assign(new Error("m"), { name: "TransactionReceiptNotFoundError" });
    if (o.down) throw new Error("rpc");
    return {
      status: o.fail ? "reverted" : "success",
      from: o.from,
      blockNumber: 9n,
      logs: m.map((x) => ({
        address: x.asset ?? BASE_USDC,
        topics: [TRANSFER_TOPIC, pad(x.from ?? PAYER, { size: 32 }), pad(x.to, { size: 32 })],
        data: "0x" + BigInt(x.amt).toString(16).padStart(64, "0"),
      })),
    };
  },
});
export const evm = (id: number, m: any[], o: any = {}) => ({ evm: () => c(id, m, o), tempo: () => c(id, m, o) });
export const sol = (rowsIn: any[], o: any = {}) => {
  const rows = (i: number) =>
    rowsIn.map((v, k) => ({ accountIndex: k, mint: v[3] ?? SOLANA_USDC_MINT, owner: v[0], uiTokenAmount: { amount: String(v[i]), decimals: 6 } }));
  return {
    solana: () => ({
      getGenesisHash: async () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
      getSignatureStatus: async () => ({ value: o.none ? null : { slot: 1, err: o.err ?? null, confirmationStatus: "finalized" } }),
      getTransaction: async () => ({ slot: 1, meta: { err: null, preTokenBalances: rows(1), postTokenBalances: rows(2) } }),
    }),
  };
};
export const xr = (d: any, o: any = {}) => ({
  xrpl: () => async (m: string) =>
    m === "server_info"
      ? { info: { network_id: 0 } }
      : {
          validated: o.val ?? true,
          ledger_index: 9,
          TransactionType: o.type ?? "Payment",
          Account: "rPayer",
          Destination: "rSeller",
          meta: { TransactionResult: o.res ?? "tesSUCCESS", delivered_amount: d },
        },
});
export const ISS = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
  STELLAR_USDC = "USDC:" + ISS,
  SAC = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
export const st = (ops: any[], o: any = {}) => ({
  stellar: () => ({
    root: async () => ({ network_passphrase: "Public Global Stellar Network ; September 2015" }),
    transaction: async () => (o.none ? null : { successful: !o.fail, hash: HASH, ledger: 9, operation_count: ops.length, created_at: "2026-12-26T00:00:00Z" }),
    operations: async () => ({
      _embedded: {
        records: ops.map(
          (x) => x.raw ?? { type: "payment", from: x.from ?? "GPAYER", to: x.to, amount: x.amt, asset_code: x.code ?? "USDC", asset_issuer: x.iss ?? ISS },
        ),
      },
    }),
    effects: async () => ({ _embedded: { records: o.eff ?? [] } }),
  }),
});
export const acc = (network: string, pay_to: string, asset: string | null) => [list([{ network, pay_to, asset }])];
export const lastDelivery =
  (units: string, asset = BASE_USDC, to = SELLER) =>
  async () => ({ pay_to: to, asset, amount_units: units, delivered_at: "2026-01-02T00:00:00Z" });
export const cnt =
  (p: number, d: number, s: number, n = BASE) =>
  async () => ({
    field: {
      paidAttempts30d: p,
      delivered30d: d,
      settledNotDelivered30d: s,
      deliveryRateLowerBps30d: null,
      deliveryRateBand30d: "insufficient",
      lastAttemptAt30d: null,
      lastDeliveredAt30d: null,
      recordUrl: "r",
      network: n,
    },
    purchase_networks: [n],
  });
export async function go(r: any): Promise<any> {
  const net = r.net ?? BASE;
  const rows = r.rows ?? acc(BASE, SELLER, BASE_USDC);
  return buildAfterPay({ network: net, transaction: r.tx ?? EVM_TX, payer: r.payer ?? null, url: r.url === undefined ? LISTED_URL : r.url, method: null }, {
    now: () => new Date("2026-12-28T00:00:00Z"),
    proof: (i: any) => readPaymentProof(i, { readers: r.readers }),
    listingsByUrl: async () => rows,
    listingsByTx: async () => r.byTx ?? [],
    listingsByPayee: async () => rows,
    delivery: async () => null,
    lastDelivered: async () => null,
    pastPayees: async () => [],
    ...r.x,
  } as any);
}
