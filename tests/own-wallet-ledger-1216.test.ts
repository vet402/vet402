/**
 * 2026-12-16: Pro と paid_check の台帳の is_own_wallet は、自社の財布の一覧を実際に引いて決める。
 * 以前は鍵なしの口・pro-open-rows・paid-check-open-rows・鍵つきの口の既定の deps が isOwnOveragePayer に
 * null（= 一覧は空）を渡し、自社の財布の払いも外部の売上として週の数に入っていた。
 * Run: env -u DATABASE_URL npx tsx --test tests/own-wallet-ledger-1216.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { NextRequest } from "next/server";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { handleProOpenCron } from "@/app/api/cron/pro-open-rows/route";
import { handleProUsdc, type ProUsdcDeps } from "@/lib/billing/pro-usdc-handler";
import { PRO_USDC_PATH, PRO_USDC_PAY_TO, PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import type { ChainResolution } from "@/lib/payments/core/resolve";
import type { OwnWalletContext } from "@/lib/settlements/own-wallets";
import { FakeBaseChain, MemoryProStore, facilitatorFor, headerFor, payer, signAuthorization } from "./helpers/pro-usdc-fakes";

const ACCOUNT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const OTHER_ADDRESS = "0x" + "cd".repeat(20);
const ASSET = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const T0 = Date.parse("2026-12-10T00:00:00.000Z");

function ownCtx(addresses: string[]): OwnWalletContext {
  return { byNetwork: new Map([["eip155:8453", new Set(addresses.map((a) => a.toLowerCase()))]]) };
}

function pendingRow(store: ReturnType<typeof createMemoryPaymentStore>, payerAddress: string, nonce: string, apiKeyId: string | null) {
  store.rows.set(`eip155:8453:${payerAddress}:${nonce}`, {
    network: "eip155:8453",
    payer: payerAddress,
    nonce,
    authHash: "0x" + "11".repeat(32),
    payTo: PRO_USDC_PAY_TO,
    asset: ASSET,
    valueAtomic: PRO_USDC_PRICE_ATOMIC,
    validAfter: 1,
    validBefore: 9_999_999_999,
    rail: "x402_exact",
    product: "pro_usdc",
    facilitator: "cdp",
    bindingKind: "account",
    bindingValue: ACCOUNT,
    apiKeyId,
    origin: "request",
    state: "pending",
    settleCalls: 1,
    unresolvedCalls: 1,
    firstSent: true,
    leaseToken: null,
    leaseUntil: null,
    tx: null,
    evidence: null,
    paymentResponse: null,
    failureReason: null,
    releaseReason: null,
    lastError: "settle_unknown",
    fulfilledAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as never);
}

test("pro-open-rows cron: the default ledger marks own-wallet payers (keyless and keyed rows)", async () => {
  const saved = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "own-wallet-test-secret";
  try {
    const own = "0x" + "ab".repeat(20);
    const store = createMemoryPaymentStore();
    store.accounts.set(ACCOUNT, { plan: "free", proUntil: null, stripeSubscriptionId: null });
    const rows = [
      { payer: own, nonce: "0x" + "01".padStart(64, "0"), apiKeyId: null, want: true },
      { payer: own, nonce: "0x" + "02".padStart(64, "0"), apiKeyId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", want: true },
      { payer: OTHER_ADDRESS, nonce: "0x" + "03".padStart(64, "0"), apiKeyId: null, want: false },
      { payer: OTHER_ADDRESS, nonce: "0x" + "04".padStart(64, "0"), apiKeyId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", want: false },
    ];
    for (const r of rows) pendingRow(store, r.payer, r.nonce, r.apiKeyId);
    const res = await handleProOpenCron(
      new NextRequest("https://vet402.com/api/cron/pro-open-rows", {
        headers: { authorization: "Bearer own-wallet-test-secret" },
      }),
      {
        store,
        resolver: { resolve: async (row): Promise<ChainResolution> => ({ kind: "settled", tx: row.nonce }) },
        acquireLease: async () => ({ acquired: true, release: async () => {} }),
        ownWalletContext: ownCtx([own]),
      },
    );
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
    for (const r of rows) {
      const entry = store.ledger.get(`eip155:8453:${r.payer}:${r.nonce}`);
      assert.ok(entry, `ledger row for ${r.nonce}`);
      assert.equal(entry.isOwnWallet, r.want, `${r.payer} ${r.apiKeyId ? "keyed" : "keyless"}`);
    }
  } finally {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
  }
});

test("keyed pro usdc handler: the own-wallet list reaches the ledger", async () => {
  for (const [list, want] of [
    [[payer.address], true],
    [[OTHER_ADDRESS], false],
  ] as const) {
    const clock = { ms: T0 };
    const chain = new FakeBaseChain(() => Math.floor(clock.ms / 1000));
    const store = new MemoryProStore(async () => {}, () => clock.ms);
    store.addAccount(ACCOUNT);
    const deps: ProUsdcDeps = {
      authenticate: async () =>
        ({ ok: true, ctx: { apiKeyId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", ownerId: ACCOUNT, plan: "free" } }) as never,
      nowMs: () => clock.ms,
      ...store.deps(chain),
      ...facilitatorFor(chain, { mode: "settled", calls: [], request: 0 }),
      cdpConfigured: () => true,
      ownWalletContext: ownCtx([...list]),
    };
    const signed = await signAuthorization({ nonce: `0x${"b1".repeat(32)}`, validAfter: T0 / 1000 - 600, validBefore: T0 / 1000 + 600 });
    const res = await handleProUsdc(
      new NextRequest(`https://vet402.com${PRO_USDC_PATH}`, {
        method: "POST",
        headers: { authorization: "Bearer k", "PAYMENT-SIGNATURE": headerFor(signed) },
      }),
      deps,
    );
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
    const entries = [...store.payment.ledger.values()];
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.isOwnWallet, want, `own list ${list.join(",")}`);
  }
});

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

/**
 * 関門: src の下で、自社の財布の一覧を null（= 空）に固定する書き方をしない。
 * null を渡すと isOwnOveragePayer は一覧を読まずに false を返し、自社の払いが外部の売上に入る。
 * 一覧を渡さないなら引数を省く（undefined → loadOwnWalletContext）。試験は deps に一覧を入れる。
 */
test("gate: src never pins the own-wallet list to null", () => {
  const root = join(process.cwd(), "src");
  const offenders: string[] = [];
  const callWithNull = /isOwnOveragePayer\s*\([\s\S]*?,\s*null\s*\)/g;
  const depsNull = /ownWalletContext\s*:\s*null\b/;
  for (const file of walk(root)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(callWithNull)) {
      // 1 つの呼び出しの中だけを見る（次の文まで跨いだ一致は数えない）
      if (!m[0].includes(";")) offenders.push(`${relative(process.cwd(), file)}: ${m[0].replace(/\s+/g, " ")}`);
    }
    text.split("\n").forEach((line, i) => {
      if (depsNull.test(line)) offenders.push(`${relative(process.cwd(), file)}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, []);
});
