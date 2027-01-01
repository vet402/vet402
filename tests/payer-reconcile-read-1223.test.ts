// ============================================================
// 2026-12-23: 払い手照合（payer-reconcile）の読み取りの失敗。
//
// 1. Solana: 12/19 に @solana/web3.js を v3 へ上げてから blockTime が bigint で返り、
//    `typeof s.blockTime !== "number"` が全部の署名を読み飛ばした。履歴の長い財布は 20 ページ読んでも
//    窓の始端に着かず solana_signature_scan_incomplete、履歴の短い財布は「ok・0 件」（偽の 0 件）になった。
// 2. 読めない日が続くと窓（48 時間）が先へ進み、失敗していた間が二度と照合されない。
// 3. 24 時間の区切りの途中で失敗すると、読めた区切りの分も捨てて次の回に最初から読み直す。
// 4. BNB: BNB_RPC_URL（PublicNode）は直近 1〜2 時間しか答えず、照合の窓（24 時間より前）を毎回断る。
//    過去の送金は Alchemy の索引で読む。
//
// Solana は本物の Connection を通し、偽物は HTTP の応答だけにする（web3.js の型の変化を試験で捕まえるため）。
// Run: npx tsx --test tests/payer-reconcile-read-1223.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PAYER_RECONCILE_MAX_BOOKMARK_LAG_MS,
  makeReadBookmarkStore,
  payerReconcileOk,
  payerReconcileReadFrom,
  bookmarkAdvances,
  runPayerReconcile,
} from "@/lib/settlements/payer-reconcile";
import {
  makeChainPayerOutgoingReader,
  makeSolanaPayerOutgoingReader,
  payerOutgoingFail,
  payerOutgoingOk,
} from "@/lib/settlements/payer-outgoing-readers";
import { BNB_CAIP2, BNB_USD1_ADDRESS } from "@/lib/chain/bnb";
import { SOLANA_MAINNET_CAIP2, SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { makeAvalancheTransferReader } from "@/lib/settlements/recover-late";
import { AVALANCHE_CAIP2, AVALANCHE_USDC_ADDRESS } from "@/lib/chain/avalanche";
import { externalLedgerFor, loadExternalLedgerTxHashes } from "@/lib/settlements/payer-external-ledgers";
import { makeAlchemyPayerFetch, readPayerTokenTransfersInWindow } from "@/lib/chain/payer-token-transfer-pages";
import type { OwnWalletContext } from "@/lib/settlements/own-wallets";

const SOL_PAYER = "9VaAPD1CPE4i8pquaRwE7LvZXMmvGdgffD4Q8xJgaQRu";
const SOL_PAYER_SHORT = "34CMQ3HB3aDWPxwAbLSbQPrBtrFhi354zAsfbb3z5v2z";
const SELLER = "4a8o45skRPcyjAdyR8yES215Swvh8uTpZD6KLarhxCJ7";
const EVM_PAYER = "0xABCDef1234567890123456789012345678901234";
const HOUR = 60 * 60_000;
const NOW = new Date("2026-12-23T14:30:00.000Z");
const WINDOW_TO = new Date(NOW.getTime() - 24 * HOUR);
const WINDOW_FROM = new Date(WINDOW_TO.getTime() - 48 * HOUR);
const noOwn: OwnWalletContext = { byNetwork: new Map() };
const emptyReconcileHistory = async () => ({ ok: true as const, items: [] });
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** 88 桁の base58 の署名を番号から作る。 */
function sig(n: number): string {
  let s = "";
  let v = n;
  for (let i = 0; i < 6; i++) {
    s = B58[v % 58] + s;
    v = Math.floor(v / 58);
  }
  return "2".repeat(82) + s;
}

type FakeSig = { signature: string; blockTime: number | null; err?: unknown };
type FakeTx = "ok" | "null" | "no_meta" | "no_owner";

/** Solana の JSON-RPC だけを偽る。Connection は本物。 */
async function withSolanaRpc<T>(
  sigs: FakeSig[],
  fn: (calls: { method: string; params: unknown[] }[]) => Promise<T>,
  txKind: (signature: string) => FakeTx = () => "ok",
  payer = SOL_PAYER,
  /** RPC が持つ最初のブロックと時刻。既定は創始ブロックから。 */
  floor: { slot: number; time: number | null } = { slot: 0, time: null },
): Promise<T> {
  const realFetch = globalThis.fetch;
  const prev = process.env.SOLANA_RPC_URL;
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:9";
  const calls: { method: string; params: unknown[] }[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const req = JSON.parse(String(init?.body)) as { id: unknown; method: string; params: unknown[] };
    calls.push({ method: req.method, params: req.params });
    let result: unknown;
    if (req.method === "getSignaturesForAddress") {
      const opts = (req.params[1] ?? {}) as { before?: string; limit?: number };
      const start = opts.before ? sigs.findIndex((s) => s.signature === opts.before) + 1 : 0;
      result = sigs.slice(start, start + (opts.limit ?? 1000)).map((s) => ({
        signature: s.signature,
        slot: 390_000_000,
        err: s.err ?? null,
        memo: null,
        blockTime: s.blockTime,
        confirmationStatus: "finalized",
      }));
    } else if (req.method === "getFirstAvailableBlock") {
      result = floor.slot;
    } else if (req.method === "getBlockTime") {
      result = floor.time;
    } else if (req.method === "getTransaction") {
      const signature = String(req.params[0]);
      const kind = txKind(signature);
      const bal = (index: number, owner: string, amount: string) => ({
        accountIndex: index,
        mint: SOLANA_USDC_MINT,
        ...(kind === "no_owner" ? {} : { owner }),
        uiTokenAmount: { amount, decimals: 6, uiAmount: null, uiAmountString: "0" },
      });
      result =
        kind === "null"
          ? null
          : {
              slot: 390_000_000,
              blockTime: sigs.find((s) => s.signature === signature)?.blockTime ?? null,
              version: 0,
              transaction: {
                signatures: [signature],
                message: { accountKeys: [], instructions: [], recentBlockhash: SELLER },
              },
              meta:
                kind === "no_meta"
                  ? null
                  : {
                      err: null,
                      fee: 5000,
                      innerInstructions: [],
                      logMessages: [],
                      preBalances: [],
                      postBalances: [],
                      preTokenBalances: [bal(1, payer, "1000"), bal(2, SELLER, "0")],
                      postTokenBalances: [bal(1, payer, "990"), bal(2, SELLER, "10")],
                    },
            };
    } else {
      throw new Error(`unexpected method ${req.method}`);
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = realFetch;
    if (prev === undefined) delete process.env.SOLANA_RPC_URL;
    else process.env.SOLANA_RPC_URL = prev;
  }
}

/** 新しい順。gapMinutes おきに count 本。 */
function history(newest: Date, count: number, gapMinutes: number): FakeSig[] {
  return Array.from({ length: count }, (_, i) => ({
    signature: sig(i + 1),
    blockTime: Math.floor(newest.getTime() / 1000) - i * gapMinutes * 60,
  }));
}

const readSolana = (from = WINDOW_FROM, to = WINDOW_TO, payer = SOL_PAYER) =>
  makeSolanaPayerOutgoingReader()({ network: SOLANA_MAINNET_CAIP2, payer, from, to, timeoutMs: 20_000 });

test("Solana: 履歴が 2,000 本を超える財布でも、窓の始端で止まって読み切る（v3 の bigint の blockTime）", async () => {
  // 1 日 130 本ほど（12/22 の実測）。上限の 20 ページ × 100 本より長い履歴。
  const sigs = history(NOW, 2_500, 11);
  const inWindow = sigs.filter(
    (s) => s.blockTime! * 1000 >= WINDOW_FROM.getTime() && s.blockTime! * 1000 <= WINDOW_TO.getTime(),
  );
  await withSolanaRpc(sigs, async (calls) => {
    const r = await readSolana();
    assert.deepEqual(r.ok ? null : r.detail, null);
    assert.ok(r.ok);
    assert.deepEqual(r.transfers.map((t) => t.txHash), inWindow.map((s) => s.signature));
    assert.equal(r.transfers[0]!.blockTime, new Date(inWindow[0]!.blockTime! * 1000).toISOString());
    assert.equal(r.transfers[0]!.to, SELLER);
    assert.ok(calls.filter((c) => c.method === "getSignaturesForAddress").length <= 5);
  });
});

test("Solana: 履歴が短い財布の送金を 0 件にしない（12/19〜12/22 の偽の ok・0 件）", async () => {
  const sigs = history(new Date(WINDOW_TO.getTime() - HOUR), 4, 60);
  await withSolanaRpc(
    sigs,
    async () => {
      const r = await readSolana(WINDOW_FROM, WINDOW_TO, SOL_PAYER_SHORT);
      assert.ok(r.ok);
      assert.equal(r.transfers.length, 4);
    },
    () => "ok",
    SOL_PAYER_SHORT,
  );
});

test("Solana: 時刻の無い署名は、窓の外とも 0 件とも扱わない", async () => {
  const sigs: FakeSig[] = [{ signature: sig(1), blockTime: null }];
  await withSolanaRpc(sigs, async () => {
    const r = await readSolana();
    assert.deepEqual(r, { ok: false, detail: "solana_signature_without_block_time" });
  });
});

for (const [kind, detail] of [
  ["null", "solana_transaction_unread"],
  ["no_meta", "solana_transaction_unread"],
  ["no_owner", "solana_token_owner_missing"],
] as const) {
  test(`Solana: 中身を読めない取引（${kind}）が 1 本でもあれば読めたことにしない`, async () => {
    const sigs = history(new Date(WINDOW_TO.getTime() - HOUR), 3, 60);
    await withSolanaRpc(
      sigs,
      async () => {
        assert.deepEqual(await readSolana(), { ok: false, detail });
      },
      (s) => (s === sig(2) ? kind : "ok"),
    );
  });
}

test("Solana: 失敗した取引は読み飛ばしてよい（送金していない）", async () => {
  const sigs = history(new Date(WINDOW_TO.getTime() - HOUR), 3, 60);
  sigs[1]!.err = { InstructionError: [0, "Custom"] };
  await withSolanaRpc(sigs, async () => {
    const r = await readSolana();
    assert.ok(r.ok);
    assert.deepEqual(r.transfers.map((t) => t.txHash), [sig(1), sig(3)]);
  });
});

test("Solana: v1 取引（SIMD-0385）も受け取る指定で読む", async () => {
  await withSolanaRpc(history(new Date(WINDOW_TO.getTime() - HOUR), 1, 60), async (calls) => {
    await readSolana();
    const tx = calls.find((c) => c.method === "getTransaction");
    assert.equal((tx?.params[1] as { maxSupportedTransactionVersion?: number }).maxSupportedTransactionVersion, 1);
  });
});

// ---- 失敗していた間を照合し直す ----

test("Solana の読み始め: 印が無ければ、最後に本当に読めた 12/17 の終わりから", () => {
  for (const payer of [SOL_PAYER, SOL_PAYER_SHORT]) {
    assert.equal(
      payerReconcileReadFrom(SOLANA_MAINNET_CAIP2, payer, null, WINDOW_FROM).toISOString(),
      "2026-12-17T14:30:51.279Z",
    );
  }
  assert.equal(payerReconcileReadFrom(SOLANA_MAINNET_CAIP2, SELLER, null, WINDOW_FROM), WINDOW_FROM);
});

test("Solana の読み始め: 印があっても 48 時間の重なりは残す。遅れていれば印から", () => {
  const ahead = new Date(WINDOW_TO.getTime() - HOUR);
  const behind = new Date(WINDOW_FROM.getTime() - 30 * HOUR);
  assert.equal(payerReconcileReadFrom(SOLANA_MAINNET_CAIP2, SOL_PAYER, ahead, WINDOW_FROM), WINDOW_FROM);
  assert.equal(payerReconcileReadFrom(SOLANA_MAINNET_CAIP2, SOL_PAYER, behind, WINDOW_FROM), behind);
});

test("EVM の読み始めは従来どおり（印から。印が無ければ既定の窓）", () => {
  const ahead = new Date(WINDOW_TO.getTime() - HOUR);
  assert.equal(payerReconcileReadFrom(BNB_CAIP2, EVM_PAYER, ahead, WINDOW_FROM), ahead);
  assert.equal(payerReconcileReadFrom(BNB_CAIP2, EVM_PAYER, null, WINDOW_FROM), WINDOW_FROM);
});

test("読み終えた印は前にしか動かない", () => {
  const t = new Date("2026-12-20T00:00:00.000Z");
  assert.equal(bookmarkAdvances(null, t), true);
  assert.equal(bookmarkAdvances(t, new Date(t.getTime() + 1)), true);
  assert.equal(bookmarkAdvances(t, t), false);
  assert.equal(bookmarkAdvances(t, new Date(t.getTime() - 1)), false);
});

// ---- 途中まで進めて保存する ----

type Saved = { payer: string; end: string }[];

async function runBacklog(opts: {
  network: string;
  payer: string;
  from: Date;
  failAt?: number;
  ledger?: string[];
  deadlineAt?: number;
  slow?: boolean;
}) {
  const saved: Saved = [];
  let n = 0;
  const env = opts.network === BNB_CAIP2 ? "BNB_RPC_URL" : "SOLANA_RPC_URL";
  const prev = process.env[env];
  process.env[env] = "http://127.0.0.1:9";
  try {
    const result = await runPayerReconcile({
      loadHistory: emptyReconcileHistory,

      now: NOW,
      deadlineAt: opts.deadlineAt ?? Date.now() + 60_000,
      persistRun: async () => {},
      saveWindowEnd: async (_n, payer, end) => {
        saved.push({ payer, end: end.toISOString() });
      },
      loadRecoverLateLastSuccess: async () => null,
      loadNetworks: async () => [{ network: opts.network, payer: opts.payer }],
      loadTxHashes: async () => new Set(opts.ledger ?? []),
      loadExternalLedger: async () => null,
      loadWindowFrom: async () => opts.from,
      onUnavailable: () => {},
      onUnrecorded: () => {},
      ownWallets: noOwn,
      readOutgoing: async ({ from }) => {
        n++;
        if (opts.slow) await new Promise((r) => setTimeout(r, 40));
        if (n === opts.failAt) return payerOutgoingFail("InvalidParamsRpcError: code=-32602: archive");
        return payerOutgoingOk([
          { txHash: `0xtx${n}`, from: opts.payer, to: SELLER, value: "1", blockTime: from.toISOString() },
        ]);
      },
    });
    return { result, saved, reads: n };
  } finally {
    if (prev === undefined) delete process.env[env];
    else process.env[env] = prev;
  }
}

test("区切りの途中で失敗: 読めた所まで照合して印を進め、全体は読めなかったと報告する", async () => {
  const from = new Date(WINDOW_TO.getTime() - 96 * HOUR);
  const { result, saved } = await runBacklog({
    network: BNB_CAIP2,
    payer: EVM_PAYER,
    from,
    failAt: 3,
    ledger: ["0xtx1"],
  });
  const c = result.chains[0]!;
  assert.equal(c.status, "unavailable");
  assert.ok(c.status === "unavailable");
  assert.equal(c.reason, "read_failed");
  assert.match(c.detail ?? "", /archive/);
  assert.equal(c.read, 2);
  assert.equal(c.matched, 1);
  assert.deepEqual(c.unrecordedTxs, ["0xtx2"]);
  assert.equal(c.windowTo, new Date(from.getTime() + 48 * HOUR).toISOString());
  assert.equal(result.totalUnrecorded, 1);
  assert.equal(result.ok, false);
  assert.deepEqual(saved, [{ payer: EVM_PAYER, end: new Date(from.getTime() + 48 * HOUR).toISOString() }]);
});

test("最初の区切りで失敗: 印を動かさず、件数も出さない", async () => {
  const { result, saved } = await runBacklog({
    network: BNB_CAIP2,
    payer: EVM_PAYER,
    from: new Date(WINDOW_TO.getTime() - 96 * HOUR),
    failAt: 1,
  });
  const c = result.chains[0]!;
  assert.ok(c.status === "unavailable");
  assert.equal(c.reason, "read_failed");
  assert.equal(c.read, undefined);
  assert.equal(c.unrecorded, undefined);
  assert.deepEqual(saved, []);
});

test("締切で読み残した窓は ok にしない（1 本も読めていない時も、途中までの時も）", async () => {
  const from = new Date(WINDOW_TO.getTime() - 24 * HOUR);
  const none = await runBacklog({ network: BNB_CAIP2, payer: EVM_PAYER, from, deadlineAt: Date.now() - 1 });
  const c0 = none.result.chains[0]!;
  assert.ok(c0.status === "unavailable");
  assert.equal(c0.reason, "budget");
  assert.equal(none.result.ok, false);
  assert.equal(none.reads, 0);
  assert.deepEqual(none.saved, []);

  const far = new Date(WINDOW_TO.getTime() - 240 * HOUR);
  const part = await runBacklog({
    network: BNB_CAIP2,
    payer: EVM_PAYER,
    from: far,
    deadlineAt: Date.now() + 130,
    slow: true,
  });
  const c1 = part.result.chains[0]!;
  assert.ok(c1.status === "unavailable");
  assert.equal(c1.reason, "budget");
  assert.ok((c1.read ?? 0) >= 1 && (c1.read ?? 0) < 10);
  assert.equal(part.saved.length, 1);
  assert.equal(part.saved[0]!.end, c1.windowTo);
  assert.ok(Date.parse(c1.windowTo!) < WINDOW_TO.getTime());
});

test("Solana も 24 時間ずつ読み、窓の終わりまで読めたら ok と印を出す", async () => {
  const from = new Date("2026-12-17T14:30:51.279Z");
  const { result, saved, reads } = await runBacklog({
    network: SOLANA_MAINNET_CAIP2,
    payer: SOL_PAYER,
    from,
    ledger: ["0xtx1", "0xtx2", "0xtx3", "0xtx4", "0xtx5"],
  });
  assert.equal(reads, 5);
  const c = result.chains[0]!;
  assert.equal(c.status, "ok");
  assert.equal(result.ok, true);
  assert.deepEqual(saved, [{ payer: SOL_PAYER, end: WINDOW_TO.toISOString() }]);
});

// ---- BNB の読み先 ----

/** viem は checksum の合わない大文字まじりの宛先を断るので小文字。 */
const BNB_PAYER = "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670";
const BNB_HEAD = 140_900_000;
const BNB_HEAD_SEC = Math.floor(NOW.getTime() / 1000);

/** url ごとに BNB の JSON-RPC を偽る。ブロックは 0.45 秒間隔。 */
async function withBnbRpcs<T>(
  env: Record<string, string | undefined>,
  logs: (url: string, from: number, to: number) => { error?: { code: number; message: string }; result?: unknown[] },
  fn: (urls: string[]) => Promise<T>,
  /** Alchemy の返事。null なら断る。 */
  alchemy: { transfers: unknown[] } | null = null,
): Promise<T> {
  const realFetch = globalThis.fetch;
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const urls: string[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = init?.body ?? (input instanceof Request ? await input.text() : "");
    const req = JSON.parse(String(body)) as { id: number; method: string; params: unknown[] };
    let reply: Record<string, unknown>;
    if (url.includes("bnb-mainnet.g.alchemy.com")) {
      reply = alchemy ? { result: alchemy } : { error: { code: -32600, message: "BNB is not enabled for this app" } };
    } else if (req.method === "eth_chainId") reply = { result: "0x38" };
    else if (req.method === "eth_getBlockByNumber") {
      const n = req.params[0] === "latest" ? BNB_HEAD : Number(req.params[0]);
      const ts = BNB_HEAD_SEC - Math.floor((BNB_HEAD - n) * 0.45);
      reply = { result: { number: `0x${n.toString(16)}`, timestamp: `0x${ts.toString(16)}`, transactions: [] } };
    } else if (req.method === "eth_getLogs") {
      urls.push(url);
      const f = req.params[0] as { fromBlock: string; toBlock: string };
      reply = logs(url, Number(f.fromBlock), Number(f.toBlock));
    } else throw new Error(`unexpected ${req.method}`);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, ...reply }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    return await fn(urls);
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const pad = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const bnbLog = (block: number, value = 10n ** 16n) => ({
  address: BNB_USD1_ADDRESS,
  topics: [
    "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
    pad(BNB_PAYER),
    pad("0x2222222222222222222222222222222222222222"),
  ],
  data: `0x${value.toString(16).padStart(64, "0")}`,
  blockNumber: `0x${block.toString(16)}`,
  blockHash: `0x${"1".repeat(64)}`,
  transactionHash: `0x${"a".repeat(64)}`,
  transactionIndex: "0x0",
  logIndex: "0x0",
  removed: false,
});

const ARCHIVE_REFUSED = { error: { code: -32602, message: "Archive requests require a personal token." } };
const readBnb = () =>
  makeChainPayerOutgoingReader()({
    network: BNB_CAIP2,
    payer: BNB_PAYER,
    from: new Date(WINDOW_TO.getTime() - 24 * HOUR),
    to: WINDOW_TO,
    timeoutMs: 20_000,
  });
const alchemyRow = (hash: string, at: Date, value: bigint) => ({
  uniqueId: `${hash}:log:0`,
  hash,
  blockNum: "0x10",
  from: BNB_PAYER,
  to: "0x000000000000000000000000000000000000beef",
  category: "erc20",
  rawContract: { value: `0x${value.toString(16)}`, address: BNB_USD1_ADDRESS.toLowerCase(), decimal: "0x12" },
  metadata: { blockTimestamp: at.toISOString() },
});
const inside = new Date(WINDOW_TO.getTime() - 6 * HOUR);

test("BNB: 過去の窓は Alchemy の索引で読む。額は台帳の 6 桁に直し、直せない額の送金も捨てない", async () => {
  await withBnbRpcs(
    { BNB_RPC_URL: "http://recent.invalid/", ALCHEMY_API_KEY: "test-key" },
    () => ARCHIVE_REFUSED,
    async (urls) => {
      const r = await readBnb();
      assert.deepEqual(r.ok ? null : r.detail, null);
      assert.ok(r.ok);
      assert.deepEqual(r.transfers.map((t) => [t.txHash, t.value]), [
        ["0xin", "10000"],
        ["0xdust", "10000000000000001"],
      ]);
      assert.deepEqual(urls, [], "RPC の getLogs は使わない");
    },
    {
      transfers: [
        alchemyRow("0xnew", NOW, 10n ** 16n),
        alchemyRow("0xin", inside, 10n ** 16n),
        alchemyRow("0xdust", inside, 10n ** 16n + 1n),
        alchemyRow("0xold", new Date(WINDOW_TO.getTime() - 60 * HOUR), 10n ** 16n),
      ],
    },
  );
});

test("BNB: Alchemy も RPC も断ったら、0 件ではなく両方の理由つきで読めなかったと返す", async () => {
  await withBnbRpcs(
    { BNB_RPC_URL: "http://recent.invalid/", ALCHEMY_API_KEY: "test-key" },
    () => ARCHIVE_REFUSED,
    async (urls) => {
      const r = await readBnb();
      assert.ok(!r.ok);
      assert.match(r.detail, /-32602/);
      assert.match(r.detail, /\[alchemy: AlchemyUnavailableError/);
      assert.doesNotMatch(r.detail, /test-key/);
      assert.ok(urls.length >= 1);
    },
    null,
  );
});

test("BNB: Alchemy の鍵が無ければ従来どおり RPC で読む（直せない額の送金も捨てない）", async () => {
  const at = BNB_HEAD - Math.floor((30 * 3600) / 0.45);
  await withBnbRpcs(
    { BNB_RPC_URL: "http://recent.invalid/", ALCHEMY_API_KEY: undefined },
    (_url, f, t) => ({ result: at >= f && at <= t ? [bnbLog(at, 10n ** 16n + 1n)] : [] }),
    async (urls) => {
      const r = await readBnb();
      assert.deepEqual(r.ok ? null : r.detail, null);
      assert.ok(r.ok);
      assert.deepEqual(r.transfers.map((t) => t.value), ["10000000000000001"]);
      assert.ok(urls.length > 1);
    },
  );
});

// ==== 独立点検 1 回目（2026-12-23）の指摘 ====

// ---- 高1: 履歴を短くしか持たない RPC ----

const sec = (d: Date) => Math.floor(d.getTime() / 1000);

test("Solana: RPC の履歴が窓の始端に届かず一覧が尽きたら、0 件ではなく読めなかった", async () => {
  // publicnode の実測: 100 件 + 35 件 + 0 件で終わり、窓の中は空に見えた。
  const sigs = history(NOW, 135, 8);
  const kept = { slot: 484_332_382, time: sec(new Date(NOW.getTime() - 20 * HOUR)) };
  await withSolanaRpc(
    sigs,
    async () => {
      const r = await readSolana();
      assert.ok(!r.ok);
      assert.match(r.detail, /^solana_history_too_short: rpc_first_block=2026-12-22T18:30:00/);
    },
    () => "ok",
    SOL_PAYER,
    kept,
  );
});

test("Solana: 一覧が空でも、RPC の履歴の下限を確かめられなければ読めなかった", async () => {
  for (const time of [null, 0]) {
    await withSolanaRpc([], async () => {
      const r = await readSolana();
      assert.deepEqual(r, { ok: false, detail: "solana_history_floor_unknown" });
    }, () => "ok", SOL_PAYER, { slot: 5, time });
  }
});

test("Solana: 件数が本当に少ない財布は、RPC の履歴が窓の始端より古ければ読めたことになる", async () => {
  const sigs = history(new Date(WINDOW_TO.getTime() - HOUR), 2, 60);
  for (const floor of [
    { slot: 0, time: null },
    { slot: 400_000_000, time: sec(WINDOW_FROM) - 1 },
  ]) {
    await withSolanaRpc(sigs, async () => {
      const r = await readSolana();
      assert.ok(r.ok);
      assert.equal(r.transfers.length, 2);
      assert.equal(r.readThroughMs, undefined);
    }, () => "ok", SOL_PAYER, floor);
  }
  // 始端ちょうどのブロックからしか無いなら、同じ秒の前のブロックが欠けうる。
  await withSolanaRpc(sigs, async () => {
    assert.equal((await readSolana()).ok, false);
  }, () => "ok", SOL_PAYER, { slot: 400_000_000, time: sec(WINDOW_FROM) });
});

// ---- 中1: 途中で止まっても必ず前へ進む ----

test("Solana: 取引を読む途中で RPC が落ちたら、読み切った時刻までを返す（同じ秒の送金は次の回に残す）", async () => {
  const t = (min: number) => sec(WINDOW_FROM) + min * 60;
  // 新しい順。sig(3) と sig(2) は同じ秒。古い順に sig(4)・sig(3) を読み、sig(2) で落ちる。
  const sigs: FakeSig[] = [
    { signature: sig(1), blockTime: t(30) },
    { signature: sig(2), blockTime: t(20) },
    { signature: sig(3), blockTime: t(20) },
    { signature: sig(4), blockTime: t(10) },
  ];
  await withSolanaRpc(
    sigs,
    async () => {
      const r = await readSolana();
      assert.ok(r.ok);
      assert.deepEqual(r.transfers.map((x) => x.txHash), [sig(4)]);
      assert.equal(r.readThroughMs, t(20) * 1000 - 1);
      assert.equal(r.stoppedBy?.reason, "read_failed");
    },
    (s) => {
      if (s === sig(2)) throw new Error("socket closed");
      return "ok";
    },
  );
});

/** 本物の Solana の読み手と本物の外の台帳で 1 回分を走らせる。台帳のファイルは手元で作る。 */
async function runBigWallet(opts: { bookmark: Date; budgetMs: number; txMs: number; sigs: FakeSig[] }) {
  const saved: string[] = [];
  const ledger = externalLedgerFor(SOLANA_MAINNET_CAIP2, SOL_PAYER)!;
  const result = await withSolanaRpc(
    opts.sigs,
    async () => {
      const inner = globalThis.fetch;
      globalThis.fetch = (async (u: unknown, init?: RequestInit) => {
        if (String(init?.body).includes('"getTransaction"')) await new Promise((r) => setTimeout(r, opts.txMs));
        return inner(u as string, init);
      }) as typeof fetch;
      return runPayerReconcile({
        loadHistory: emptyReconcileHistory,

        now: NOW,
        deadlineAt: Date.now() + opts.budgetMs,
        persistRun: async () => {},
        saveWindowEnd: async (_n, _p, end) => {
          saved.push(end.toISOString());
        },
        loadRecoverLateLastSuccess: async () => null,
        loadNetworks: async () => [{ network: SOLANA_MAINNET_CAIP2, payer: SOL_PAYER }],
        loadTxHashes: async () => new Set(),
        loadExternalLedger: async (_n, _p, window, deadlineAt) =>
          loadExternalLedgerTxHashes(ledger, window, {
            deadlineAt,
            fetchImpl: async (url) => {
              const date = /solana-(\d{4}-\d{2}-\d{2})/.exec(url)![1]!;
              const rows = opts.sigs
                .filter((s) => new Date(s.blockTime! * 1000).toISOString().startsWith(date))
                .map((s) => ({ tx: s.signature }));
              return { status: 200, json: async () => ({ kind: "vet402-remeasure", chain: "solana", date, payer: SOL_PAYER, rows }) };
            },
          }),
        loadWindowFrom: async (n, p, d) => payerReconcileReadFrom(n, p, opts.bookmark, d),
        onUnavailable: () => {},
        onUnrecorded: () => {},
        ownWallets: noOwn,
      });
    },
  );
  return { chain: result.chains[0]!, result, saved };
}

test("大きい財布: 締切で終わらない回も、外の台帳と照合して、読めた所まで印を進める", async () => {
  const start = new Date("2026-12-17T14:30:51.279Z");
  const sigs = history(new Date(WINDOW_TO.getTime() - 60_000), 500, 14); // 約 4.9 日分
  let bookmark = start;
  let runs = 0;
  for (; runs < 30; runs++) {
    const { chain, result, saved } = await runBigWallet({ bookmark, budgetMs: 700, txMs: 2, sigs });
    if (chain.status === "ok") {
      assert.equal(chain.windowTo, WINDOW_TO.toISOString());
      break;
    }
    assert.ok(chain.status === "unavailable");
    assert.equal(chain.reason, "budget", chain.detail);
    assert.equal(result.ok, false);
    assert.equal(chain.unrecorded, 0);
    assert.ok(chain.matchedExternal! > 0);
    assert.equal(saved.length, 1);
    if (new Date(saved[0]!) <= bookmark) break; // 48 時間の重なりの中まで来た
    bookmark = new Date(saved[0]!);
  }
  assert.ok(runs >= 1, "1 回では終わらない設定");
  assert.ok(bookmark > new Date(start.getTime() + 24 * HOUR), `印が進んだ: ${bookmark.toISOString()}`);
});

test("2 区切り目の読みが締切まで答えなくても、1 区切り目は外の台帳と照合して印を進める", async () => {
  const ledger = externalLedgerFor(SOLANA_MAINNET_CAIP2, SOL_PAYER)!;
  const saved: string[] = [];
  const prev = process.env.SOLANA_RPC_URL;
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:9";
  let reads = 0;
  try {
    const r = await runPayerReconcile({
      loadHistory: emptyReconcileHistory,

      now: NOW,
      deadlineAt: Date.now() + 500,
      persistRun: async () => {},
      saveWindowEnd: async (_n, _p, end) => {
        saved.push(end.toISOString());
      },
      loadRecoverLateLastSuccess: async () => null,
      loadNetworks: async () => [{ network: SOLANA_MAINNET_CAIP2, payer: SOL_PAYER }],
      loadTxHashes: async () => new Set(),
      loadExternalLedger: async (_n, _p, window, deadlineAt) =>
        loadExternalLedgerTxHashes(ledger, window, { deadlineAt, fetchImpl: async () => ({ status: 404, json: async () => ({}) }) }),
      loadWindowFrom: async (n, p, d) => payerReconcileReadFrom(n, p, null, d),
      onUnavailable: () => {},
      ownWallets: noOwn,
      readOutgoing: async () => {
        if (++reads > 1) await new Promise((res) => setTimeout(res, 5_000).unref());
        return payerOutgoingOk([]);
      },
    });
    assert.equal(r.ok, false);
    assert.equal(r.chains[0]!.status, "unavailable");
    assert.deepEqual(saved, ["2026-12-18T14:30:51.279Z"]);
  } finally {
    if (prev === undefined) delete process.env.SOLANA_RPC_URL;
    else process.env.SOLANA_RPC_URL = prev;
  }
});

test("同じチェーンの先の払い手が時間を使い切っても、後の払い手が読める", async () => {
  const prev = process.env.BNB_RPC_URL;
  process.env.BNB_RPC_URL = "http://127.0.0.1:9";
  try {
    const r = await runPayerReconcile({
      loadHistory: emptyReconcileHistory,

      now: NOW,
      deadlineAt: Date.now() + 1_200,
      persistRun: async () => {},
      saveWindowEnd: async () => {},
      loadRecoverLateLastSuccess: async () => null,
      loadNetworks: async () => [
        { network: BNB_CAIP2, payer: "0x1111111111111111111111111111111111111111" },
        { network: BNB_CAIP2, payer: "0x2222222222222222222222222222222222222222" },
      ],
      loadTxHashes: async () => new Set(),
      loadExternalLedger: async () => null,
      loadWindowFrom: async (_n, _p, d) => d,
      onUnavailable: () => {},
      ownWallets: noOwn,
      readOutgoing: async ({ payer }) => {
        // 先の払い手は答えない。後の払い手は 2 区切りで 400ms かかる（時間を割らないと残りは 240ms）。
        await new Promise((res) => setTimeout(res, payer.startsWith("0x1") ? 5_000 : 200).unref());
        return payerOutgoingOk([]);
      },
    });
    assert.deepEqual(r.chains.map((c) => c.status), ["unavailable", "ok"]);
  } finally {
    if (prev === undefined) delete process.env.BNB_RPC_URL;
    else process.env.BNB_RPC_URL = prev;
  }
});

// ---- 中2・中3: 印の置き場 ----

function memoryStore(init: { bookmark?: Date; resume?: Date } = {}) {
  let bookmark = init.bookmark ?? null;
  const asked: string[] = [];
  const store = makeReadBookmarkStore({
    loadBookmark: async () => bookmark,
    loadResumeFrom: async () => {
      asked.push("resume");
      return init.resume ?? null;
    },
    setBookmark: async (_n, _p, end) => {
      bookmark = end;
    },
  });
  return { store, asked, get: () => bookmark };
}

test("印の無い払い手: 失敗が続いて窓が先へ進んでも、最後に読めた所から読む", async () => {
  const resume = new Date(WINDOW_FROM.getTime() - 96 * HOUR);
  for (const [network, payer] of [
    [BNB_CAIP2, EVM_PAYER],
    [SOLANA_MAINNET_CAIP2, SELLER],
  ] as const) {
    const m = memoryStore({ resume });
    assert.equal((await m.store.loadWindowFrom(network, payer, WINDOW_FROM)).toISOString(), resume.toISOString());
    const fresh = memoryStore();
    assert.equal(await fresh.store.loadWindowFrom(network, payer, WINDOW_FROM), WINDOW_FROM);
  }
  // 印があれば実行記録は見ない。
  const b = new Date(WINDOW_FROM.getTime() - HOUR);
  const withMark = memoryStore({ bookmark: b, resume });
  assert.equal(await withMark.store.loadWindowFrom(BNB_CAIP2, EVM_PAYER, WINDOW_FROM), b);
  assert.deepEqual(withMark.asked, []);
  // run 33〜36 の「ok」は偽の 0 件。表の 2 財布は実行記録より表が勝つ。
  const seeded = memoryStore({ resume: new Date("2026-12-21T14:30:50.792Z") });
  assert.equal(
    (await seeded.store.loadWindowFrom(SOLANA_MAINNET_CAIP2, SOL_PAYER_SHORT, WINDOW_FROM)).toISOString(),
    "2026-12-17T14:30:51.279Z",
  );
});

test("印の保存は後ろへ戻らない（保存の入口で守る）", async () => {
  const now = new Date("2026-12-20T00:00:00.000Z");
  const m = memoryStore({ bookmark: now });
  await m.store.saveWindowEnd(SOLANA_MAINNET_CAIP2, SOL_PAYER, new Date(now.getTime() - HOUR));
  assert.equal(m.get(), now);
  const later = new Date(now.getTime() + HOUR);
  await m.store.saveWindowEnd(SOLANA_MAINNET_CAIP2, SOL_PAYER, later);
  assert.equal(m.get(), later);
  await m.store.saveWindowEnd("stellar:pubnet", "GX", new Date(later.getTime() + HOUR));
  assert.equal(m.get(), later, "印を持たないチェーンは書かない");
});

test("36 時間を超えて遅れたチェーンは、status が ok でも全体を ok にしない", () => {
  const chain = (bookmarkLagMs: number) => ({
    status: "ok" as const,
    network: BNB_CAIP2,
    payer: EVM_PAYER,
    read: 0,
    matched: 0,
    unrecorded: 0,
    unrecordedTxs: [],
    excluded: 0,
    excludedByReason: {},
    windowFrom: "",
    windowTo: "",
    bookmarkLagMs,
  });
  assert.equal(payerReconcileOk([chain(PAYER_RECONCILE_MAX_BOOKMARK_LAG_MS)], 0), true);
  assert.equal(payerReconcileOk([chain(PAYER_RECONCILE_MAX_BOOKMARK_LAG_MS + 1)], 0), false);
  assert.equal(payerReconcileOk([chain(0)], 1), false);
});

// ---- 高2: Alchemy の欠けた答え ----

const REAL = alchemyRow("0xreal", inside, 10n ** 16n);

/** Alchemy だけを偽る。pages は呼ばれた順。 */
async function withAlchemyPages<T>(pages: { transfers: unknown[]; pageKey?: string }[], fn: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const prev = { key: process.env.ALCHEMY_API_KEY, bnb: process.env.BNB_RPC_URL };
  process.env.ALCHEMY_API_KEY = "test-key";
  process.env.BNB_RPC_URL = "http://recent.invalid/";
  let n = 0;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.includes("alchemy.com")) throw new TypeError("rpc refused");
    const id = (JSON.parse(String(init?.body)) as { id: number }).id;
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: pages[Math.min(n++, pages.length - 1)] }), { status: 200 });
  }) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of [["ALCHEMY_API_KEY", prev.key], ["BNB_RPC_URL", prev.bnb]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("Alchemy: 空のページでも pageKey があれば続きを読む", async () => {
  await withAlchemyPages([{ transfers: [], pageKey: "k" }, { transfers: [REAL] }], async () => {
    const r = await readBnb();
    assert.ok(r.ok);
    assert.deepEqual(r.transfers.map((t) => t.txHash), ["0xreal"]);
  });
  // 空のページが終わらなければ、読めなかった。
  await withAlchemyPages([{ transfers: [], pageKey: "k" }], async () => {
    assert.equal((await readBnb()).ok, false);
  });
});

for (const [name, row, detail] of [
  ["額が null", { ...REAL, rawContract: { ...REAL.rawContract, value: null } }, "alchemy_missing_transfer_amount"],
  ["額が 0x だけ", { ...REAL, rawContract: { ...REAL.rawContract, value: "0x" } }, "alchemy_missing_transfer_amount"],
  ["rawContract が null", { ...REAL, rawContract: null }, "alchemy_missing_transfer_amount"],
  ["hash なし", { ...REAL, hash: undefined }, "alchemy_missing_tx_hash"],
  ["from なし", { ...REAL, from: null }, "alchemy_dropped_row"],
  ["別のトークンの行", { ...REAL, rawContract: { ...REAL.rawContract, address: `0x${"1".repeat(40)}` } }, "alchemy_wrong_token_row"],
] as const) {
  test(`Alchemy: ${name} は 0 件ではなく読めなかった`, async () => {
    await withAlchemyPages([{ transfers: [row] }], async () => {
      const r = await readBnb();
      assert.ok(!r.ok);
      assert.match(r.detail, new RegExp(detail));
    });
  });
}

test("Alchemy: 同じ tx で額 0 の行が先に来ても、本物の送金を隠さない", async () => {
  await withAlchemyPages([{ transfers: [{ ...REAL, rawContract: { ...REAL.rawContract, value: "0x0" } }, REAL] }], async () => {
    const r = await readBnb();
    assert.ok(r.ok);
    assert.deepEqual(r.transfers.map((t) => [t.txHash, t.value]), [["0xreal", "10000"]]);
  });
});

test("Alchemy が黙り込んでも、残りの半分の時間で RPC に回り、理由が残る", async () => {
  const realFetch = globalThis.fetch;
  const prev = { key: process.env.ALCHEMY_API_KEY, bnb: process.env.BNB_RPC_URL };
  process.env.ALCHEMY_API_KEY = "test-key";
  process.env.BNB_RPC_URL = "http://recent.invalid/";
  let rpcCalls = 0;
  let rpcAfterMs = Infinity;
  const started = Date.now();
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.includes("alchemy.com")) {
      if (rpcCalls++ === 0) rpcAfterMs = Date.now() - started;
      throw new TypeError("rpc refused");
    }
    // 実際の通信と同じくイベントループを保つ（AbortSignal.timeout だけでは待たずに終わる）。
    return new Promise((_, reject) => {
      const keep = setTimeout(() => {}, 5_000);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(keep);
        reject(init.signal!.reason);
      });
    });
  }) as typeof fetch;
  try {
    const r = await makeChainPayerOutgoingReader()({
      network: BNB_CAIP2,
      payer: BNB_PAYER,
      from: new Date(WINDOW_TO.getTime() - 24 * HOUR),
      to: WINDOW_TO,
      timeoutMs: 1_000,
    });
    assert.ok(!r.ok);
    assert.ok(rpcAfterMs < 800, `RPC に回ったのは ${rpcAfterMs}ms 後`);
    assert.match(r.detail, /\[alchemy: AlchemyUnavailableError: .*alchemy_timeout/);
    assert.ok(r.detail.length <= 300);
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of [["ALCHEMY_API_KEY", prev.key], ["BNB_RPC_URL", prev.bnb]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// 同じ読み取り口を使う別の呼び手（recover-late の Avalanche）: 完全な行は従来どおり貼れ、空ページ+pageKey でも見落とさない。
test("recover-late（Avalanche）: 完全な行は従来どおり読め、空のページの続きも読む", async () => {
  const payTo = "0x2222222222222222222222222222222222222222";
  const row = {
    ...REAL,
    to: payTo,
    rawContract: { value: "0x2710", address: AVALANCHE_USDC_ADDRESS.toLowerCase(), decimal: "0x6" },
  };
  for (const pages of [[{ transfers: [row] }], [{ transfers: [], pageKey: "k" }, { transfers: [row] }]]) {
    await withAlchemyPages(pages, async () => {
      const got = await makeAvalancheTransferReader()({
        network: AVALANCHE_CAIP2,
        payer: BNB_PAYER,
        payTo,
        from: new Date(inside.getTime() - HOUR),
        to: new Date(inside.getTime() + HOUR),
        timeoutMs: 5_000,
      } as never);
      assert.deepEqual(got?.map((t) => [t.txHash, t.value]), [["0xreal", "10000"]]);
    });
  }
});

test("Alchemy の払い手の読み取り口: 完全な行の中身は変わらない", async () => {
  await withAlchemyPages([{ transfers: [REAL], pageKey: "k" }], async () => {
    const page = await makeAlchemyPayerFetch(56)(BNB_PAYER, { contractAddress: BNB_USD1_ADDRESS, chainId: 56 });
    assert.deepEqual(page, {
      rows: [
        {
          hash: "0xreal",
          blockNumber: "16",
          timeStamp: String(sec(inside)),
          from: BNB_PAYER,
          to: "0x000000000000000000000000000000000000beef",
          value: "10000000000000000",
        },
      ],
      rawItemCount: 1,
      pageOldestSec: sec(inside),
      nextCursor: { pageKey: "k" },
    });
  });
});

test("索引（Routescan など）の行に hash か時刻が無ければ、読み飛ばさず読めなかった", async () => {
  const row = { hash: "0xreal", blockNumber: "1", timeStamp: String(sec(inside)), from: BNB_PAYER, to: "0xbeef", value: "5" };
  const read = (r: typeof row) =>
    readPayerTokenTransfersInWindow(BNB_PAYER, WINDOW_FROM, WINDOW_TO, Infinity, undefined,
      async () => ({ rows: [r], rawItemCount: 1, pageOldestSec: null, nextCursor: null }),
      { contractAddress: BNB_USD1_ADDRESS, chainId: 56 });
  assert.equal((await read(row)).ok, true);
  assert.deepEqual(await read({ ...row, hash: "" }), { ok: false, detail: "transfer_row_without_hash" });
  for (const timeStamp of ["", "x"]) {
    assert.deepEqual(await read({ ...row, timeStamp }), { ok: false, detail: "transfer_row_without_time" });
  }
});

test("Alchemy: 残り時間の半分が小数のミリ秒になっても読める", async (t) => {
  // 時計を止めると、奇数の予算の半分は必ず小数になる（9,999.5）。本番と CI では時々そうなって、読む前に落ちていた。
  const at = Date.now();
  t.mock.method(Date, "now", () => at);
  await withAlchemyPages([{ transfers: [REAL] }], async () => {
    const r = await makeChainPayerOutgoingReader()({
      network: BNB_CAIP2,
      payer: BNB_PAYER,
      from: new Date(WINDOW_TO.getTime() - 24 * HOUR),
      to: WINDOW_TO,
      timeoutMs: 19_999,
    });
    assert.ok(r.ok, r.ok ? "" : r.detail);
    assert.deepEqual(r.transfers.map((x) => x.txHash), ["0xreal"]);
  });
});
