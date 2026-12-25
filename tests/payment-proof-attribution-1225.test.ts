// 支払いの読み: 誰が誰へ払ったか決められない取引で、宛先・資産を言い切らない（2026-12-25）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyPaymentNetwork, readPaymentOnChain, type PaymentProofReaders } from "@/lib/payment-proof/chain";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";

const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const [PAYER, OTHER, SELLER, FEE] = ["Payer", "Other", "Seller", "Fee"].map((n) => n.padEnd(43, "1"));

function network(caip: string) {
  const c = classifyPaymentNetwork(caip);
  assert.equal(c.kind, "supported");
  if (c.kind !== "supported") throw new Error("unsupported");
  return c.network;
}

/** owner → [前, 後]（USDC の最小単位）。 */
async function solana(balances: Record<string, [number, number]>, payer: string | null) {
  const rows = (i: 0 | 1) =>
    Object.entries(balances).map(([owner, v], accountIndex) => ({
      accountIndex, mint: SOLANA_USDC_MINT, owner, uiTokenAmount: { amount: String(v[i]), decimals: 6 },
    }));
  const rpc = {
    getGenesisHash: async () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
    getSignatureStatus: async () => ({ value: { slot: 1, err: null, confirmationStatus: "finalized" } }),
    getTransaction: async () => ({ slot: 1, meta: { err: null, preTokenBalances: rows(0), postTokenBalances: rows(1) } }),
  };
  return readPaymentOnChain(network(SOL), "sig", payer, { solana: () => rpc } as unknown as PaymentProofReaders);
}

test("Solana: 送り手1人なら、手数料の受け手が別に居ても一番多く受け取った人が宛先", async () => {
  const m = await solana({ [PAYER]: [1000, 0], [SELLER]: [0, 990], [FEE]: [0, 10] }, PAYER);
  assert.equal(m.state, "confirmed");
  assert.equal(m.to, SELLER);
  assert.equal(m.amount, "1000");
});

test("Solana: 送り手2人・受け手1人なら、宛先はその1人", async () => {
  const m = await solana({ [PAYER]: [100, 0], [OTHER]: [500, 0], [SELLER]: [0, 600] }, PAYER);
  assert.equal(m.to, SELLER);
});

test("Solana: 送り手2人・受け手2人なら、別人の支払い先を宛先と言わない", async () => {
  const m = await solana({ [PAYER]: [100, 0], [FEE]: [0, 100], [OTHER]: [500, 0], [SELLER]: [0, 500] }, PAYER);
  assert.equal(m.state, "confirmed");
  assert.equal(m.from, PAYER);
  assert.equal(m.to, null);
});

async function xrpl(issuer: string | undefined) {
  const rpc = async (method: string) =>
    method === "server_info"
      ? { info: { network_id: 0 } }
      : {
          validated: true, ledger_index: 9, TransactionType: "Payment", Account: "rPayer", Destination: "rSeller",
          meta: { TransactionResult: "tesSUCCESS", delivered_amount: { currency: "524C555344000000000000000000000000000000", value: "0.01", ...(issuer ? { issuer } : {}) } },
        };
  return readPaymentOnChain(network("xrpl:0"), "AB".repeat(32), null, { xrpl: () => rpc } as unknown as PaymentProofReaders);
}

test("XRPL: 発行者が無い RLUSD に正規の発行者を補わない", async () => {
  const none = await xrpl(undefined);
  assert.equal(none.state, "confirmed");
  assert.equal(none.asset, null);
  assert.equal(none.amount, null);
  const real = await xrpl("rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De");
  assert.equal(real.asset, "RLUSD:rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De");
  assert.equal(real.amount, "10000");
  assert.equal((await xrpl("rFake"))?.asset, "RLUSD:rFake");
});
