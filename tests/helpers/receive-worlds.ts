// 受け取る口 R1（売り手枠）・R2（Pro）・R3（鍵なし Pro）を、DB と facilitator の偽物の上で通す（2026-12-23）。
// facilitator は偽のチェーンの上で実行する（tests/helpers/pro-usdc-fakes.ts）。時計は1つで、試験が進める。
import assert from "node:assert/strict";
import { NO_CARD_SIDE } from "./no-card-side";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import type { LocalAccount } from "viem/accounts";
import { hashApiKey } from "@/lib/db/api-keys";
import { handleProKeyless, handleProKeylessRecovery, type ProKeylessDeps } from "@/lib/billing/pro-keyless-core";
import type { KeylessDirectory } from "@/lib/billing/pro-keyless-directory";
import { PRO_KEYLESS_PATH, PRO_KEYLESS_RECOVER_PATH, proKeylessRecoveryMessage } from "@/lib/billing/pro-keyless-plan";
import { handleProUsdc, type ProUsdcDeps } from "@/lib/billing/pro-usdc-handler";
import { PRO_USDC_PATH } from "@/lib/billing/pro-usdc-plan";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import { createMemorySellerPlanStore } from "@/lib/billing/seller-plan-memory";
import {
  handleSellerPlan,
  handleSellerPlanProof,
  handleSellerPlanProofConfirm,
  type SellerPlanDeps,
} from "@/lib/billing/seller-plan-core";
import { SELLER_PLAN_PATH } from "@/lib/billing/seller-plan-terms";
import { createMemoryPaymentStore, type MemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { FakeBaseChain, MemoryProStore, facilitatorFor, type SettleCall, type SettleMode } from "./pro-usdc-fakes";
import { newNonce } from "./receive-payment-signers";

export const HOST = "shop.example";
const ACCOUNT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const KEY_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

export class MemDirectory implements KeylessDirectory {
  readonly wallets = new Map<string, string>();
  readonly keys = new Map<string, { id: string; hash: string; revoked?: boolean }[]>();
  readonly used = new Set<string>();
  constructor(private readonly payments: MemoryPaymentStore) {}
  async ensure(payer: string) {
    const accountId = this.wallets.get(payer) ?? randomUUID();
    this.wallets.set(payer, accountId);
    return { accountId };
  }
  async accountIdForPayer(payer: string) {
    return this.wallets.get(payer) ?? null;
  }
  async hasPaid(accountId: string) {
    return this.payments.accounts.get(accountId)?.proUntil != null;
  }
  async issueFirstKey(accountId: string) {
    if (this.keys.has(accountId)) return null;
    const key = `vouch_live_${randomUUID().replaceAll("-", "")}`;
    const id = randomUUID();
    this.keys.set(accountId, [{ id, hash: hashApiKey(key) }]);
    return { id, key };
  }
  async replaceKey(accountId: string) {
    const list = this.keys.get(accountId) ?? [];
    const key = `vouch_live_${randomUUID().replaceAll("-", "")}`;
    let row = list.find((k) => !k.revoked);
    if (row) row.hash = hashApiKey(key);
    else {
      row = { id: randomUUID(), hash: hashApiKey(key) };
      this.keys.set(accountId, [...list, row]);
    }
    return { id: row.id, key };
  }
  async claimRecovery(input: { messageHash: string }) {
    if (this.used.has(input.messageHash)) return false;
    this.used.add(input.messageHash);
    return true;
  }
}

export type ReceiveWorld = {
  name: string;
  /** サーバーの時計。実時刻からのずれ（ミリ秒）。 */
  clock: { aheadMs: number };
  /** 次の settle の結果。 */
  mode: { now: SettleMode };
  chain: FakeBaseChain;
  settles: SettleCall[];
  unsigned(): Promise<Response>;
  pay(header: string): Promise<Response>;
};

function base(name: string, mode: SettleMode) {
  const clock = { aheadMs: 0 };
  const now = () => Date.now() + clock.aheadMs;
  const chain = new FakeBaseChain(() => Math.floor(now() / 1000));
  const settles: SettleCall[] = [];
  const m = { now: mode };
  const f = facilitatorFor(chain, { mode: () => m.now, calls: settles, request: 0 });
  return { name, clock, now, chain, settles, mode: m, f };
}

const post = (path: string, headers: Record<string, string> = {}, body?: unknown) =>
  new NextRequest(`https://vet402.com${path}`, {
    method: "POST",
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

export async function sellerPlanWorld(mode: SettleMode = "settled"): Promise<ReceiveWorld & { deps: SellerPlanDeps }> {
  const b = base("seller plan", mode);
  const deps: SellerPlanDeps = {
    store: { ...createMemorySellerPlanStore({ now: b.now }), listed: async () => true },
    nowMs: b.now,
    verifyPayment: b.f.verifyPayment as unknown as SellerPlanDeps["verifyPayment"],
    settlePayment: b.f.settlePayment as unknown as SellerPlanDeps["settlePayment"],
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: createProUsdcChainResolver(b.chain),
    rateLimit: async (_k, limit) => ({ allowed: true, limit, remaining: limit, resetAt: 0 }),
    recordSellerPlanPaid: () => {},
  };
  const issued = await (await handleSellerPlanProof(post("/p"), deps, { host: HOST })).json();
  const ok = await handleSellerPlanProofConfirm(
    post("/c"),
    { ...deps, fetchImpl: async () => new Response(issued.token as string, { status: 200 }) },
    { host: HOST },
  );
  assert.equal(ok.status, 200);
  const url = `${SELLER_PLAN_PATH}?host=${HOST}`;
  return {
    ...b,
    deps,
    unsigned: () => handleSellerPlan(post(url), deps),
    pay: (h) => handleSellerPlan(post(url, { "PAYMENT-SIGNATURE": h }), deps),
  };
}

export async function proWorld(mode: SettleMode = "settled", over: Partial<ProUsdcDeps> = {}): Promise<ReceiveWorld & { store: MemoryProStore }> {
  const b = base("Pro", mode);
  const store = new MemoryProStore(async () => {}, b.now);
  store.addAccount(ACCOUNT);
  const deps: ProUsdcDeps = {
    authenticate: async () => ({ ok: true, ctx: { apiKeyId: KEY_ID, ownerId: ACCOUNT, plan: "free" } }) as never,
    nowMs: b.now,
    ...store.deps(b.chain),
    ...b.f,
    cdpConfigured: () => true,
    ...over,
  };
  return {
    ...b,
    store,
    unsigned: () => handleProUsdc(post(PRO_USDC_PATH, { authorization: "Bearer k" }), deps),
    pay: (h) => handleProUsdc(post(PRO_USDC_PATH, { authorization: "Bearer k", "PAYMENT-SIGNATURE": h }), deps),
  };
}

export async function keylessWorld(mode: SettleMode = "settled", over: Partial<ProKeylessDeps> = {}) {
  const b = base("key-less Pro", mode);
  const payments = createMemoryPaymentStore({ now: b.now });
  const directory = new MemDirectory(payments);
  const deps: ProKeylessDeps = {
    ...NO_CARD_SIDE,
    store: payments,
    directory,
    nowMs: b.now,
    verifyPayment: b.f.verifyPayment,
    settlePayment: b.f.settlePayment,
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: createProUsdcChainResolver(b.chain),
    ...over,
  };
  return {
    ...b,
    payments,
    directory,
    deps,
    unsigned: () => handleProKeyless(post(PRO_KEYLESS_PATH), deps),
    pay: (h: string) => handleProKeyless(post(PRO_KEYLESS_PATH, { "PAYMENT-SIGNATURE": h }), deps),
    /** 財布の署名で鍵を取り戻す。aheadMs は端末の時計のずれ。 */
    async recover(account: LocalAccount, aheadMs = 0) {
      const issuedAt = new Date(b.now() + aheadMs).toISOString();
      const nonce = newNonce();
      const message = proKeylessRecoveryMessage({ payer: account.address, issuedAt, nonce });
      const signature = await account.signMessage({ message });
      return handleProKeylessRecovery(
        post(PRO_KEYLESS_RECOVER_PATH, {}, { payer: account.address, issued_at: issuedAt, nonce, signature }),
        deps,
      );
    },
  };
}

export type Json = Record<string, unknown> & { detail?: string; error?: string; charged?: unknown };
export const read = async (res: Response): Promise<Json> => (await res.clone().json()) as Json;
