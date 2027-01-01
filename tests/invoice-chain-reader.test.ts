// 請求の支払いをチェーンから読む所。偽の RPC で、1 つの事実を変えるたびに答えがどう変わるかを見る。
// Run: env -u DATABASE_URL npx tsx --test tests/invoice-chain-reader.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTHORIZATION_USED_TOPIC, TRANSFER_TOPIC } from "@/lib/billing/pro-usdc-confirm";
import { INVOICE_CHAINS } from "@/lib/invoices/chains";
import {
  createInvoiceChainReader,
  viemInvoiceRpc,
  type InvoiceAuthLog,
  type InvoiceChainRpc,
  type InvoiceReceipt,
  type InvoiceReceiptLog,
} from "@/lib/invoices/chain-reader";

const NETWORK = "eip155:84532";
const USDC = INVOICE_CHAINS[NETWORK]!.usdc;
const PAYER = `0x${"11".repeat(20)}`;
const SHOP = `0x${"22".repeat(20)}`;
const OTHER = `0x${"33".repeat(20)}`;
const NONCE = `0x${"aa".repeat(32)}`;
const TX = `0x${"bb".repeat(32)}`;
const T0 = 1_800_000_000; // block 0。1 ブロック 2 秒
const EXPIRY_BLOCK = 50_000n;
const validBefore = T0 + 2 * Number(EXPIRY_BLOCK);
const q = { network: NETWORK, payer: PAYER, nonce: NONCE, asset: USDC, payTo: SHOP, amountAtomic: "500000", validBefore };

const topic = (a: string) => `0x${"0".repeat(24)}${a.slice(2)}`;
const used = (nonce = NONCE): InvoiceReceiptLog => ({ address: USDC, topics: [AUTHORIZATION_USED_TOPIC, topic(PAYER), nonce], data: "0x" });
const moved = (to: string, n = 500_000, asset = USDC): InvoiceReceiptLog => ({
  address: asset,
  topics: [TRANSFER_TOPIC, topic(PAYER), topic(to)],
  data: `0x${n.toString(16).padStart(64, "0")}`,
});
const PAID_AT = EXPIRY_BLOCK - 10n;

type World = { head: bigint; usedAt: bigint | null; kind: InvoiceAuthLog["kind"]; receipt: InvoiceReceipt; logs: InvoiceAuthLog[] | null };
function world(w: Partial<World> = {}, over: Partial<InvoiceChainRpc> = {}) {
  const { head, usedAt, kind, receipt, logs } = {
    head: EXPIRY_BLOCK + 500n,
    usedAt: PAID_AT as bigint | null,
    kind: "used" as const,
    receipt: { success: true, blockNumber: PAID_AT, logs: [used(), moved(SHOP)] },
    logs: null,
    ...w,
  };
  const ranges: [bigint, bigint][] = [];
  const rpc: InvoiceChainRpc = {
    chainId: async () => 84532,
    headNumber: async () => head,
    block: async (n) => ({ hash: `0x${n.toString(16).padStart(64, "0")}`, timestamp: BigInt(T0) + 2n * n }),
    authorizationState: async (_p, _n, at) => usedAt !== null && at >= usedAt,
    authorizationLogs: async (r) => {
      ranges.push([r.fromBlock, r.toBlock]);
      const all = logs ?? (usedAt === null ? [] : [{ kind, tx: TX, blockNumber: usedAt }]);
      return all.filter((l) => l.blockNumber >= r.fromBlock && l.blockNumber <= r.toBlock);
    },
    receipt: async () => receipt,
    ...over,
  };
  return { ranges, read: (o: Partial<typeof q> = {}) => createInvoiceChainReader(() => rpc)({ ...q, ...o }) };
}
const withLogs = (...logs: InvoiceReceiptLog[]) => ({ receipt: { success: true, blockNumber: PAID_AT, logs } });
const paid = { kind: "matched", tx: TX, from: PAYER, to: SHOP, amountAtomic: "500000", asset: USDC };

test("the payment of this signature is read with its seller, amount and transaction", async () => {
  const v = await world().read();
  assert.ok(v);
  assert.deepEqual([v.nonceUsed, v.nonceTx, v.transfer], [true, TX, paid]);
  assert.ok(v.block.confirmations >= 12);
});

test("before the signature expires, the answer comes from 12 blocks below the head", async () => {
  const head = PAID_AT + 12n;
  const v = await world({ head }).read();
  assert.deepEqual([v?.transfer, v?.block.confirmations], [paid, 12]);
  const early = await world({ head: head - 1n }).read();
  assert.deepEqual([early?.nonceUsed, early?.transfer.kind, early?.block.confirmations], [false, "unknown", 12]);
  assert.equal(await world({ head: 11n }).read(), null);
});

test("another transfer of the same transaction never stands in for this signature", async () => {
  // 別の署名で店へ払われた 1 本は、この署名の支払いではない
  const v = await world(withLogs(used(), moved(OTHER, 1), used(`0x${"cc".repeat(32)}`), moved(SHOP))).read();
  assert.deepEqual(v?.transfer, { ...paid, to: OTHER, amountAtomic: "1" });
  const reversed = await world(withLogs(used(`0x${"cc".repeat(32)}`), moved(OTHER, 1), used(), moved(SHOP))).read();
  assert.deepEqual(reversed?.transfer, paid);
});

test("a receipt that does not show the transfer of this signature decides nothing", async () => {
  for (const logs of [
    [moved(SHOP)],
    [used()],
    [used(), moved(SHOP, 500_000, OTHER)],
    [used(), used(`0x${"cc".repeat(32)}`), moved(SHOP)],
    [used(`0x${"cc".repeat(32)}`), moved(SHOP)],
  ])
    assert.equal(await world(withLogs(...logs)).read(), null);
  assert.equal(await world({ receipt: { success: false, blockNumber: PAID_AT, logs: [used(), moved(SHOP)] } }).read(), null);
  assert.equal(await world({ receipt: { success: true, blockNumber: PAID_AT + 1n, logs: [used(), moved(SHOP)] } }).read(), null);
});

test("a wrong amount is reported as it was", async () => {
  const v = await world(withLogs(used(), moved(SHOP, 499_999))).read();
  assert.deepEqual(v?.transfer, { ...paid, amountAtomic: "499999" });
});

test("a canceled signature is canceled", async () => {
  const v = await world({ kind: "canceled" }).read();
  assert.deepEqual([v?.nonceUsed, v?.transfer], [true, { kind: "canceled", tx: TX }]);
});

test("unused is said at a block past the expiry, and a later use of the number changes nothing", async () => {
  for (const usedAt of [null, EXPIRY_BLOCK + 100n]) {
    const w = world({ usedAt, head: EXPIRY_BLOCK + 400_000n });
    const v = await w.read();
    assert.ok(v);
    assert.equal(v.nonceUsed, false);
    assert.ok(v.block.timestamp >= validBefore && v.block.timestamp <= validBefore + 10);
    const [[from, to]] = w.ranges;
    assert.ok(to! - from! < 120n, "the range of the logs stays small for an old signature");
  }
});

test("unused is not said when the logs show a use or cannot be read", async () => {
  const shown = world({ usedAt: null, logs: [{ kind: "used", tx: TX, blockNumber: PAID_AT }] });
  assert.equal(await shown.read(), null);
  const unread = world({ usedAt: null }, { authorizationLogs: () => Promise.reject(new Error("range")) });
  assert.equal(await unread.read(), null);
});

test("a used number without its one transaction decides nothing", async () => {
  assert.equal(await world({ logs: [] }).read(), null);
  const two: InvoiceAuthLog[] = [TX, `0x${"dd".repeat(32)}`].map((tx) => ({ kind: "used", tx, blockNumber: PAID_AT }));
  assert.equal(await world({ logs: two }).read(), null);
});

test("a read that fails, or another chain, decides nothing", async () => {
  const fail = () => Promise.reject(new Error("down"));
  for (const k of ["chainId", "headNumber", "block", "authorizationState", "authorizationLogs", "receipt"] as const)
    assert.equal(await world({}, { [k]: fail }).read(), null, k);
  assert.equal(await world({}, { chainId: async () => 8453 }).read(), null);
  assert.equal(await world().read({ asset: OTHER }), null);
  assert.equal(await createInvoiceChainReader()({ ...q, network: "eip155:1" }), null);
  const slow = createInvoiceChainReader(() => ({ ...({} as InvoiceChainRpc), chainId: () => new Promise(() => {}) }), 30);
  assert.equal(await slow(q), null);
});

test("the log request names the payer and the number, and a log of another payment is dropped", async () => {
  const asked: { args?: unknown; event?: { name?: string } }[] = [];
  const log = (nonce: string) => ({ ...used(nonce), blockNumber: 5n, transactionHash: TX });
  const client = {
    getLogs: async (a: (typeof asked)[number]) => {
      asked.push(a);
      return a.event?.name === "AuthorizationUsed" ? [log(NONCE), log(`0x${"cc".repeat(32)}`)] : [];
    },
  };
  const rpc = viemInvoiceRpc(client as unknown as Parameters<typeof viemInvoiceRpc>[0], USDC);
  const got = await rpc.authorizationLogs({ payer: PAYER as `0x${string}`, nonce: NONCE as `0x${string}`, fromBlock: 1n, toBlock: 9n, deadlineMs: 2_000 });
  assert.deepEqual(got, [{ kind: "used", tx: TX, blockNumber: 5n }]);
  assert.deepEqual(asked.map((a) => a.args), [1, 2].map(() => ({ authorizer: PAYER, nonce: NONCE })));
});
