// 払った後の照合: 読む資産、宛先が 2 つ以上の取引、掲載の受取先が替わった支払い、まだ見つからない取引。
// ネットワークへ出さない（チェーンは偽物の RPC、掲載と記録は固定具）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { pad } from "viem";
import type { AfterPayDeps, PastPayee } from "@/lib/after-pay/check";
import { buildAfterPay } from "@/lib/after-pay/check";
import { buildRefundBasis } from "@/lib/after-pay/wallet-month";
import { payableAssetsOnNetwork } from "@/lib/find/pay-with";
import { checkAfterPaymentOutput } from "@/lib/mcp/schemas";
import { eurcAssetForNetwork } from "@/lib/observatory/chains";
import { TEMPO_USDC_E } from "@/lib/observatory/mpp-payer";
import { TEMPO_TRANSFER_WITH_MEMO_TOPIC } from "@/lib/observatory/settlement-verify-tempo";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import { classifyPaymentNetwork, readPaymentOnChain, type PaymentProofReaders } from "@/lib/payment-proof/chain";
import { readPaymentProof } from "@/lib/payment-proof/handle";

delete process.env.DATABASE_URL;

const BASE = "eip155:8453";
const TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const EURC = eurcAssetForNetwork(BASE)!;
const OTHER_TOKEN = `0x${"9".repeat(40)}`;
const PAYER = `0x${"1".repeat(40)}`;
const SELLER = `0x${"2".repeat(40)}`;
const EARLIER = `0x${"3".repeat(40)}`;
const FEE = `0x${"4".repeat(40)}`;
const STRANGER = `0x${"5".repeat(40)}`;
const URL_A = "https://seller.example/v1/q";
const OBS = "00000000-0000-4000-8000-0000000000a1";
const TX = `0x${"ab".repeat(32)}`;
const NOW = new Date("2026-12-28T00:00:00.000Z");

type Move = { asset?: string; from?: string; to: string; amount: bigint };

function client(moves: Move[] | null) {
  return {
    getChainId: async () => 8453,
    getBlockNumber: async () => 500n,
    getBlock: async () => ({ timestamp: 1_700_000_000n, number: 1n }),
    getTransactionReceipt: async () => {
      if (moves === null) throw Object.assign(new Error("missing"), { name: "TransactionReceiptNotFoundError" });
      return {
        status: "success" as const,
        blockNumber: 123n,
        logs: moves.map((m) => ({
          address: m.asset ?? BASE_USDC,
          topics: [TOPIC, pad((m.from ?? PAYER) as `0x${string}`, { size: 32 }), pad(m.to as `0x${string}`, { size: 32 })],
          data: `0x${m.amount.toString(16).padStart(64, "0")}`,
        })),
      };
    },
  };
}

function deps(moves: Move[] | null, opts: { listedPayTo?: string; listedAsset?: string; past?: PastPayee[] } = {}): AfterPayDeps {
  const payTo = opts.listedPayTo ?? SELLER;
  const listing = {
    ref: {
      endpoint_id: "e".repeat(64),
      resource_id: "r".repeat(64),
      observatory_id: OBS,
      canonical_url: URL_A,
      method: "GET",
      payee_id: `${BASE}:${payTo}`,
      catalog_status: "listed" as const,
      first_seen: "2026-12-01 00:00:00+00",
      last_seen: "2026-12-27 00:00:00+00",
    },
    accepts: [{ network: BASE, pay_to: payTo, asset: (opts.listedAsset ?? BASE_USDC).toLowerCase() }],
  };
  return {
    now: () => NOW,
    proof: (input) => readPaymentProof(input, { now: () => NOW, readers: { evm: () => client(moves) as never } }),
    listingsByUrl: async () => [listing],
    listingsByTx: async () => [listing],
    listingsByPayee: async () => [listing],
    delivery: async () => null,
    ...(opts.past ? { pastPayees: async () => opts.past! } : {}),
  };
}

const run = async (d: AfterPayDeps, payer: string | null = null, url: string | null = URL_A) => {
  const out = await buildAfterPay({ network: BASE, transaction: TX, payer, url, method: null }, d);
  checkAfterPaymentOutput.parse(out);
  return out;
};

test("Base で読む資産は pay-with の表の USDC と EURC", async () => {
  assert.deepEqual(payableAssetsOnNetwork(BASE).map((a) => a.symbol), ["USDC", "EURC"]);
  const out = await run(deps([{ to: SELLER, amount: 10n }]));
  assert.deepEqual(out.payment.assets_read, ["USDC", "EURC"]);
});

test("EURC だけの取引を送金として読み、返金の根拠を付けない", async () => {
  for (const payer of [null, PAYER]) {
    const out = await run(deps([{ asset: EURC, to: SELLER, amount: 10_000n }], { listedAsset: EURC }), payer);
    assert.equal(out.payment.asset?.toLowerCase(), EURC.toLowerCase());
    assert.equal(out.payment.to, SELLER);
    assert.equal(out.payment.amount, "10000");
    assert.equal(out.payment.payer_found, payer ? true : null);
    assert.equal(out.payee.status, "match");
    assert.deepEqual(out.refund_basis.grounds, []);
  }
});

test("宛先の違う送金が 2 本なら not_checked で、根拠も要求の文も出さない", async () => {
  const moves = [{ to: STRANGER, amount: 9_000n }, { to: FEE, amount: 1_000n }];
  for (const payer of [null, PAYER]) {
    const out = await run(deps(moves), payer);
    assert.equal(out.payment.ambiguous, true);
    assert.equal(out.payee.status, "not_checked");
    assert.equal(out.payee.paid_to, null);
    assert.equal(out.delivery.status, "not_checked");
    assert.deepEqual(out.refund_basis.grounds, []);
    assert.doesNotMatch(out.refund_basis.summary!, /^Request:/m);
    assert.match(out.refund_basis.summary!, /pays more than one recipient/);
  }
  const d = deps(moves);
  const basis = await buildRefundBasis(
    { network: BASE, transaction: TX, payer: PAYER, url: URL_A, method: null },
    { ...d, ownPurchases: async () => [] } as never,
  );
  assert.equal(basis.payment.ambiguous, true);
  assert.deepEqual(basis.grounds, []);
  assert.doesNotMatch(basis.statement, /^Request:/m);
});

test("同じ宛先への 2 本と、payer を渡して 1 本に決まる取引は照合する", async () => {
  const twice = await run(deps([{ to: SELLER, amount: 9n }, { to: SELLER, amount: 1n }]));
  assert.equal(twice.payment.ambiguous, false);
  assert.equal(twice.payee.status, "match");
  const mixed = [{ to: SELLER, amount: 9n }, { from: STRANGER, to: FEE, amount: 50n }];
  assert.equal((await run(deps(mixed))).payee.status, "not_checked");
  assert.equal((await run(deps(mixed), PAYER)).payee.status, "match");
});

test("掲載の受取先が替わった後でも、vet402 の購入で着金を確かめた受取先への支払いは mismatch にしない", async () => {
  const past = [{ endpoint_id: OBS, pay_to: EARLIER, settled_payments: 2, last_settled_at: "2026-12-20T00:00:00Z" }];
  const out = await run(deps([{ to: EARLIER, amount: 10n }], { past }), PAYER);
  assert.equal(out.payee.status, "past_payee_match");
  assert.deepEqual(out.payee.past_payments, { settled_payments: 2, last_settled_at: "2026-12-20T00:00:00Z" });
  assert.deepEqual(out.refund_basis.grounds, []);
  assert.match(out.refund_basis.summary!, /is not the recipient the vet402 catalog lists now/);
  assert.doesNotMatch(out.refund_basis.summary!, /^Request:/m);
});

test("記録に無い受取先への支払いは mismatch。文は今の掲載との違いだけを言う", async () => {
  const past = [{ endpoint_id: OBS, pay_to: EARLIER, settled_payments: 2, last_settled_at: null }];
  const out = await run(deps([{ to: STRANGER, amount: 10n }], { past }), PAYER);
  assert.equal(out.payee.status, "mismatch");
  assert.equal(out.payee.past_payments, null);
  assert.deepEqual(out.refund_basis.grounds, ["paid_to_not_declared_pay_to"]);
  assert.match(out.refund_basis.summary!, /an address the listing does not name now/);
  assert.match(out.refund_basis.summary!, /an earlier recipient of this API can be missing here/);
});

test("読む資産の送金が無い取引は、読む資産の名前と事実だけを書く", async () => {
  for (const payer of [null, PAYER]) {
    const out = await run(deps([{ asset: OTHER_TOKEN, to: SELLER, amount: 10n }]), payer);
    assert.equal(out.payment.to, null);
    assert.equal(out.payment.payer_found, null);
    assert.deepEqual(out.refund_basis.grounds, []);
    assert.match(out.refund_basis.summary!, /vet402 reads transfers of USDC and EURC\. It found none of them/);
    assert.match(out.refund_basis.summary!, /A transfer of another asset is not checked here/);
  }
});

test("payer_not_in_transaction は、読んだ送金の範囲で言える時だけ根拠に入る", async () => {
  const said = await run(deps([{ from: STRANGER, to: SELLER, amount: 10n }]), PAYER);
  assert.deepEqual(said.refund_basis.grounds, ["payer_not_in_transaction"]);
  const paidOther = await run(deps([{ from: STRANGER, to: SELLER, amount: 10n }, { asset: OTHER_TOKEN, to: SELLER, amount: 5n }]), PAYER);
  assert.equal(paidOther.payment.payer_found, null);
  assert.deepEqual(paidOther.refund_basis.grounds, []);
});

test("not_found は、まだ見つからないと書く", async () => {
  const out = await run(deps(null));
  assert.equal(out.payment.status, "not_found");
  assert.match(out.refund_basis.summary!, /not found on eip155:8453 yet\. It may not be indexed yet\. Check again later\./);
  assert.doesNotMatch(out.refund_basis.summary!, /no on-chain payment/i);
});

test("既定の読み方（ERC-8004 の照合と safepay の報告）は決済資産 1 つと従来の欄のまま", async () => {
  const net = classifyPaymentNetwork(BASE);
  assert.ok(net.kind === "supported");
  const readers = { evm: () => client([{ asset: EURC, to: SELLER, amount: 10n }]) as never };
  assert.deepEqual(await readPaymentOnChain(net.network, TX, PAYER, readers), {
    state: "confirmed", block: "123", from: null, to: null, asset: null, amount: null,
  });
});

/** その網の読み手で after-pay を通す。掲載は 1 件（無ければ掲載なし）。 */
async function runOn(network: string, tx: string, readers: PaymentProofReaders, payer: string | null, listed?: { payTo: string; asset: string }) {
  const base = deps(null);
  const [row] = await base.listingsByUrl(URL_A, null);
  const rows = listed
    ? [{ ref: { ...row!.ref, payee_id: `${network}:${listed.payTo}` }, accepts: [{ network, pay_to: listed.payTo, asset: listed.asset }] }]
    : [];
  const out = await buildAfterPay(
    { network, transaction: tx, payer, url: URL_A, method: null },
    { ...base, proof: (input) => readPaymentProof(input, { now: () => NOW, readers }), listingsByUrl: async () => rows },
  );
  checkAfterPaymentOutput.parse(out);
  return out;
}

const log = (asset: string, from: string, to: string, amount: bigint, topic = TOPIC) => ({
  address: asset,
  topics: [topic, pad(from as `0x${string}`, { size: 32 }), pad(to as `0x${string}`, { size: 32 })],
  data: `0x${amount.toString(16).padStart(64, "0")}`,
});

test("Tempo: 網の手数料の送金は受取人に数えず、売り手への支払いを照合する", async () => {
  const fee = "0xfeec000000000000000000000000000000000000";
  const reader = (logs: unknown[]) =>
    ({ tempo: () => ({ getChainId: async () => 4217, getTransactionReceipt: async () => ({ status: "success", blockNumber: 9n, logs }) }) }) as never;
  const paid = [
    log(TEMPO_USDC_E, PAYER, SELLER, 40_000n),
    log(TEMPO_USDC_E, PAYER, SELLER, 40_000n, TEMPO_TRANSFER_WITH_MEMO_TOPIC),
    log(TEMPO_USDC_E, PAYER, fee, 34n),
  ];
  for (const payer of [null, PAYER]) {
    const out = await runOn("eip155:4217", TX, reader(paid), payer, { payTo: SELLER, asset: TEMPO_USDC_E.toLowerCase() });
    assert.equal(out.payment.ambiguous, false);
    assert.equal(out.payment.amount, "40000");
    assert.equal(out.payee.status, "match");
  }
  const feeOnly = await runOn("eip155:4217", TX, reader([log(TEMPO_USDC_E, STRANGER, SELLER, 5n), log(TEMPO_USDC_E, PAYER, fee, 34n)]), PAYER);
  assert.equal(feeOnly.payment.payer_found, null);
  assert.deepEqual(feeOnly.refund_basis.grounds, []);
});

test("取引を送った財布には、送金が読めなくても payer_not_in_transaction を付けない", async () => {
  const base = client([{ from: STRANGER, to: SELLER, amount: 9n }]);
  const readers = {
    evm: () => ({ ...base, getTransactionReceipt: async () => ({ ...(await base.getTransactionReceipt()), from: PAYER }) }),
  } as never;
  const out = await runOn(BASE, TX, readers, PAYER);
  assert.equal(out.payment.payer_found, null);
  assert.deepEqual(out.refund_basis.grounds, []);
});

test("Solana: 受け手が 2 人なら ambiguous、読まない mint を動かした payer は無いと言わない", async () => {
  const net = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  const [a, b, c] = ["A", "B", "C"].map((x) => x.repeat(43)) as [string, string, string];
  const sig = "5".repeat(88);
  type Row = [owner: string, mint: string, before: number, after: number];
  const reader = (rows: Row[]) => {
    const side = (i: 2 | 3) => rows.map((r, accountIndex) => ({ accountIndex, owner: r[0], mint: r[1], uiTokenAmount: { amount: String(r[i]), decimals: 6 } }));
    return {
      solana: () => ({
        getGenesisHash: async () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
        getSignatureStatus: async () => ({ value: { slot: 5, err: null, confirmationStatus: "finalized" } }),
        getTransaction: async () => ({ slot: 5, meta: { err: null, preTokenBalances: side(2), postTokenBalances: side(3) } }),
      }),
    } as never;
  };
  const two = await runOn(net, sig, reader([[a, SOLANA_USDC_MINT, 100, 0], [b, SOLANA_USDC_MINT, 0, 90], [c, SOLANA_USDC_MINT, 0, 10]]), null);
  assert.equal(two.payment.ambiguous, true);
  assert.equal(two.payee.status, "not_checked");
  assert.match(two.refund_basis.summary!, /pays more than one recipient/);
  assert.doesNotMatch(two.refund_basis.summary!, /Pass payer/);
  const one: Row[] = [[a, SOLANA_USDC_MINT, 100, 0], [b, SOLANA_USDC_MINT, 0, 100]];
  assert.equal((await runOn(net, sig, reader([...one, [c, "OtherMint", 9, 0]]), c)).payment.payer_found, null);
  const absent = await runOn(net, sig, reader(one), c);
  assert.equal(absent.payment.payer_found, false);
  assert.deepEqual(absent.refund_basis.grounds, ["payer_not_in_transaction"]);
  assert.match((await run(deps([{ to: SELLER, amount: 9n }, { to: FEE, amount: 1n }]))).refund_basis.summary!, /Pass payer to read the transfers from one wallet/);
});

test("XRPL: 送り手でない payer は payer_found が false", async () => {
  const readers = {
    xrpl: () => async (method: string) =>
      method === "server_info"
        ? { info: { network_id: 0 } }
        : { validated: true, ledger_index: 7, TransactionType: "Payment", Account: "rPayer", Destination: "rSeller", meta: { TransactionResult: "tesSUCCESS", delivered_amount: "10" } },
  } as never;
  const net = classifyPaymentNetwork("xrpl:0");
  assert.ok(net.kind === "supported");
  const read = (payer: string | null) => readPaymentOnChain(net.network, "AB".repeat(32), payer, readers, { allAcceptedAssets: true });
  assert.equal((await read("rOther")).payerFound, false);
  assert.equal((await read("rPayer")).payerFound, true);
  assert.equal((await read(null)).payerFound, null);
});

test("Stellar: 宛先が 2 つなら資産の種類を問わず ambiguous、送り手でない payer は payer_found が false", async () => {
  const issuer = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
  const hash = "ab".repeat(32);
  const op = (to: string, amount: string, code = "USDC") => ({ type: "payment", from: "GPAYER", to, amount, asset_code: code, asset_issuer: issuer });
  const read = async (ops: unknown[], payer: string | null) => {
    const net = classifyPaymentNetwork("stellar:pubnet");
    assert.ok(net.kind === "supported");
    const horizon = {
      root: async () => ({ network_passphrase: "Public Global Stellar Network ; September 2015" }),
      transaction: async () => ({ successful: true, hash, ledger: 9, operation_count: ops.length, created_at: "2026-12-01T00:00:00Z" }),
      operations: async () => ({ _embedded: { records: ops } }),
      effects: async () => ({ _embedded: { records: [] } }),
    };
    return readPaymentOnChain(net.network, hash, payer, { stellar: () => horizon } as never, { allAcceptedAssets: true });
  };
  const two = await read([op("GSELLER", "1.0"), op("GFEE", "0.1")], "GPAYER");
  assert.equal(two.recipientUndecided, true);
  assert.equal(two.payerFound, true);
  assert.equal((await read([op("GSELLER", "1.0"), op("GFEE", "9.0", "EURC")], null)).recipientUndecided, true);
  assert.equal((await read([op("GSELLER", "1.0"), op("GSELLER", "0.1")], null)).recipientUndecided, false);
  assert.equal((await read([op("GSELLER", "1.0")], "GOTHER")).payerFound, false);
});
