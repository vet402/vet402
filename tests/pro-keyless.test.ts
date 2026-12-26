// 鍵なし Pro。署名なしは 402。払うと鍵は応答の 1 回だけ。DB 側の偽物はハッシュだけを持つ。
import { test } from "node:test";
import { NO_CARD_SIDE } from "./helpers/no-card-side";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hashApiKey } from "@/lib/db/api-keys";
import { handleProKeyless, handleProKeylessRecovery, type ProKeylessDeps } from "@/lib/billing/pro-keyless-core";
import type { KeylessDirectory } from "@/lib/billing/pro-keyless-directory";
import {
  PRO_KEYLESS_PATH,
  PRO_KEYLESS_RECOVER_PATH,
  PRO_KEYLESS_RECOVERY_PURPOSE,
  PRO_KEYLESS_ROUTE,
  proKeylessRecoveryMessage,
} from "@/lib/billing/pro-keyless-plan";
import { PRO_USDC_PATH, PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import { USDC } from "@/lib/x402/base-usdc";
import { handleProUsdc, type ProUsdcDeps } from "@/lib/billing/pro-usdc-handler";
import { createMemoryPaymentStore, type MemoryPaymentStore } from "@/lib/payments/core/store-memory";
import type { ChainResolver } from "@/lib/payments/core/resolve";
import {
  FakeBaseChain,
  MemoryProStore,
  facilitatorFor,
  headerFor,
  payer,
  signAuthorization,
} from "./helpers/pro-usdc-fakes";

const PAY_TO = "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986";
const T0 = Date.parse("2026-12-10T00:00:00.000Z");
const DAY = 86_400_000;
const OTHER_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
const other = privateKeyToAccount(OTHER_KEY);

type StoredKey = { id: string; hash: string; revoked: boolean };

class MemDir implements KeylessDirectory {
  readonly wallets = new Map<string, string>();
  readonly keys = new Map<string, StoredKey[]>();
  readonly used = new Set<string>();
  constructor(private readonly payments: MemoryPaymentStore) {}

  async ensure(payerAddress: string) {
    const found = this.wallets.get(payerAddress);
    if (found) return { accountId: found };
    const accountId = randomUUID();
    this.wallets.set(payerAddress, accountId);
    return { accountId };
  }
  async accountIdForPayer(payerAddress: string) {
    return this.wallets.get(payerAddress) ?? null;
  }
  async hasPaid(accountId: string) {
    const acc = this.payments.accounts.get(accountId);
    return acc?.proUntil != null && acc.proUntil > 0;
  }
  async issueFirstKey(accountId: string) {
    const list = this.keys.get(accountId) ?? [];
    if (list.length > 0) return null;
    const key = `vouch_live_${"ab".repeat(24)}`;
    const row = { id: randomUUID(), hash: hashApiKey(key), revoked: false };
    this.keys.set(accountId, [row]);
    return { id: row.id, key };
  }
  async replaceKey(accountId: string) {
    const list = this.keys.get(accountId) ?? [];
    const key = `vouch_live_${"cd".repeat(24)}`;
    let active = list.find((k) => !k.revoked);
    if (!active) {
      active = { id: randomUUID(), hash: "", revoked: false };
      list.push(active);
      this.keys.set(accountId, list);
    }
    active.hash = hashApiKey(key);
    for (const row of list) if (row !== active) row.revoked = true;
    return { id: active.id, key };
  }
  async claimRecovery(input: { messageHash: string }) {
    if (this.used.has(input.messageHash)) return false;
    this.used.add(input.messageHash);
    return true;
  }
  dump() {
    return { wallets: [...this.wallets.entries()], keys: [...this.keys.entries()], used: [...this.used] };
  }
}

function req(headers: Record<string, string> = {}) {
  return new NextRequest(`https://vet402.com${PRO_KEYLESS_PATH}`, { method: "POST", headers });
}

function world(mode: "settled" | "failed" | "unknown_lost" = "settled") {
  const clock = { ms: T0 };
  const chain = new FakeBaseChain(() => Math.floor(clock.ms / 1000));
  const payments = createMemoryPaymentStore({ now: () => clock.ms });
  const directory = new MemDir(payments);
  const settles: { key: string; request: number }[] = [];
  const urls: string[] = [];
  const n = 0;
  const base = facilitatorFor(chain, { mode, calls: settles, request: n });
  const settlePayment: ProKeylessDeps["settlePayment"] = async (payment, url, fetchImpl, requirements, merge) => {
    urls.push(url);
    return base.settlePayment!(payment, url, fetchImpl, requirements, merge);
  };
  const deps = (resolver?: ChainResolver | null): ProKeylessDeps => ({
    ...NO_CARD_SIDE,
    store: payments,
    directory,
    nowMs: () => clock.ms,
    verifyPayment: base.verifyPayment,
    settlePayment,
    cdpConfigured: () => true,
    isOwnWallet: async () => false,
    resolver: resolver ?? null,
  });
  return { clock, payments, directory, deps, settles, urls };
}

async function signed(nonce: string, extra: { value?: string; to?: string } = {}) {
  return signAuthorization({
    nonce: nonce as Hex,
    validAfter: T0 / 1000 - 600,
    validBefore: T0 / 1000 + 600,
    ...extra,
  });
}

function fixedAccept(accept: { scheme?: string; network?: string; amount?: string; asset?: string; payTo?: string }) {
  assert.equal(accept.scheme, "exact");
  assert.equal(accept.network, "eip155:8453");
  assert.equal(accept.amount, "49000000");
  assert.equal(accept.amount, PRO_USDC_PRICE_ATOMIC);
  assert.equal(accept.asset?.toLowerCase(), USDC.toLowerCase());
  assert.equal(accept.payTo?.toLowerCase(), PAY_TO.toLowerCase());
}

async function acceptsFrom(res: Response) {
  const body = await res.json();
  const raw = res.headers.get("PAYMENT-REQUIRED");
  assert.ok(raw);
  const header = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
  assert.equal(body.x402Version, 2);
  assert.equal(header.x402Version, 2);
  assert.deepEqual(body.accepts, header.accepts);
  fixedAccept(body.accepts[0]);
  assert.equal(body.resource.url, `https://vet402.com${PRO_KEYLESS_PATH}`);
  return body;
}

test("unsigned keyless request is 402 with the fixed accepts", async () => {
  const { deps } = world();
  const res = await handleProKeyless(req(), deps());
  assert.equal(res.status, 402);
  await acceptsFrom(res);
});

test("a settled payment returns one key, stores only the hash, and settles against the keyless url", async () => {
  const { deps, directory, settles, urls, payments } = world();
  const header = headerFor(await signed(`0x${"11".repeat(32)}`));
  const res = await handleProKeyless(req({ "PAYMENT-SIGNATURE": header }), deps());
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.plan, "pro");
  assert.equal(body.renews, false);
  assert.equal(body.days, 30);
  assert.equal(body.extended, true);
  assert.match(body.api_key, /^vouch_live_/);
  assert.equal(JSON.stringify(directory.dump()).includes(body.api_key), false);
  const stored = directory.keys.get(body.account_id)!;
  assert.equal(stored.length, 1);
  assert.equal(stored[0]!.hash, hashApiKey(body.api_key));
  assert.notEqual(stored[0]!.hash, body.api_key);
  const end = Date.parse(body.period_end);
  assert.equal(end - T0, 30 * DAY);
  assert.equal(settles.length, 1);
  assert.equal(urls[0], `https://vet402.com${PRO_KEYLESS_PATH}`);
  assert.equal([...payments.ledger.values()][0]?.route, PRO_KEYLESS_ROUTE);
});

test("the same wallet paying again extends 30 days and does not add a key", async () => {
  const { deps, directory } = world();
  const d = deps();
  const first = await handleProKeyless(req({ "PAYMENT-SIGNATURE": headerFor(await signed(`0x${"21".repeat(32)}`)) }), d);
  const a = await first.json();
  const second = await handleProKeyless(req({ "PAYMENT-SIGNATURE": headerFor(await signed(`0x${"22".repeat(32)}`)) }), d);
  const b = await second.json();
  assert.equal(second.status, 200, JSON.stringify(b));
  assert.equal(b.api_key, null);
  assert.equal(b.extended, true);
  assert.equal(b.key_recovery.url, PRO_KEYLESS_RECOVER_PATH);
  assert.equal("key_id" in b || "account_id" in b, false);
  assert.equal(Date.parse(b.period_end) - Date.parse(a.period_end), 30 * DAY);
  assert.equal(directory.keys.get(a.account_id)!.length, 1);
});

test("resending a settled signature does not settle again and does not print the key again", async () => {
  const { deps, directory, settles } = world();
  const d = deps();
  const header = headerFor(await signed(`0x${"31".repeat(32)}`));
  const first = await handleProKeyless(req({ "PAYMENT-SIGNATURE": header }), d);
  const saved = await first.json();
  const again = await handleProKeyless(req({ "PAYMENT-SIGNATURE": header }), d);
  const body = await again.json();
  assert.equal(again.status, 200, JSON.stringify(body));
  assert.equal(again.headers.get("X-Payment-Status"), "already_settled");
  assert.equal(body.api_key, null);
  assert.equal(body.period_end, saved.period_end);
  assert.equal("key_id" in body || "account_id" in body, false);
  assert.equal(body.key_recovery.url, PRO_KEYLESS_RECOVER_PATH);
  assert.equal(settles.length, 1);
  assert.equal(directory.keys.get(saved.account_id)!.length, 1);
});

test("a settle that did not record success is not settled again, and the chain result does not print a key", async () => {
  const { deps, settles, directory } = world("unknown_lost");
  const resolver: ChainResolver = {
    async resolve() {
      return { kind: "settled", tx: `0x${"ab".repeat(32)}` };
    },
  };
  const d = deps(resolver);
  const header = headerFor(await signed(`0x${"41".repeat(32)}`));
  const first = await handleProKeyless(req({ "PAYMENT-SIGNATURE": header }), d);
  assert.equal(first.status, 503);
  assert.equal((await first.json()).error, "settlement_unknown");
  assert.equal(directory.keys.size, 0);
  const second = await handleProKeyless(req({ "PAYMENT-SIGNATURE": header }), d);
  const body = await second.json();
  assert.equal(second.status, 200, JSON.stringify(body));
  assert.equal(body.api_key, null);
  assert.equal(body.key_recovery.url, PRO_KEYLESS_RECOVER_PATH);
  assert.equal(settles.length, 1);
  assert.equal(directory.keys.size, 0);
});

test("a failed settle, a short amount, another network, and another payTo issue no key", async () => {
  const failed = world("failed");
  const badPay = await handleProKeyless(
    req({ "PAYMENT-SIGNATURE": headerFor(await signed(`0x${"51".repeat(32)}`)) }),
    failed.deps(),
  );
  assert.equal(badPay.status, 402);
  await acceptsFrom(badPay);
  assert.equal(failed.directory.keys.size, 0);

  const short = world();
  const shortHeader = headerFor(await signed(`0x${"52".repeat(32)}`, { value: "1" }));
  const shortRes = await handleProKeyless(req({ "PAYMENT-SIGNATURE": shortHeader }), short.deps());
  assert.equal(shortRes.status, 402);
  assert.equal(short.directory.wallets.size, 0);
  assert.equal(short.settles.length, 0);

  const wrongNet = world();
  const net = await signed(`0x${"53".repeat(32)}`);
  net.payload.accepted.network = "eip155:1";
  const netRes = await handleProKeyless(req({ "PAYMENT-SIGNATURE": headerFor(net) }), wrongNet.deps());
  assert.equal(netRes.status, 402);
  assert.equal((await netRes.json()).error, "wrong_scheme_or_network");
  assert.equal(wrongNet.directory.wallets.size, 0);

  const wrongTo = world();
  const to = await signed(`0x${"54".repeat(32)}`, { to: "0x000000000000000000000000000000000000dEaD" });
  const toRes = await handleProKeyless(req({ "PAYMENT-SIGNATURE": headerFor(to) }), wrongTo.deps());
  assert.equal(toRes.status, 402);
  assert.equal(wrongTo.directory.wallets.size, 0);
  assert.equal(wrongTo.settles.length, 0);
});

test("a wallet signature replaces the key, a second use does not, and another wallet is refused", async () => {
  const { deps, directory, clock } = world();
  const d = deps();
  const bought = await handleProKeyless(req({ "PAYMENT-SIGNATURE": headerFor(await signed(`0x${"61".repeat(32)}`)) }), d);
  const first = await bought.json();
  const oldHash = directory.keys.get(first.account_id)![0]!.hash;
  assert.equal(oldHash, hashApiKey(first.api_key));

  const issuedAt = new Date(clock.ms).toISOString();
  const nonce = `0x${"71".repeat(32)}`;
  const message = proKeylessRecoveryMessage({ payer: payer.address.toLowerCase(), issuedAt, nonce });
  const signature = await payer.signMessage({ message });
  const recover = () =>
    handleProKeylessRecovery(
      new NextRequest(`https://vet402.com${PRO_KEYLESS_RECOVER_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ payer: payer.address, issued_at: issuedAt, nonce, signature }),
      }),
      d,
    );
  const recovered = await recover();
  const body = await recovered.json();
  assert.equal(recovered.status, 200, JSON.stringify(body));
  assert.notEqual(body.api_key, first.api_key);
  assert.equal(body.key_id, first.key_id);
  assert.equal(directory.keys.get(first.account_id)!.length, 1);
  assert.equal(directory.keys.get(first.account_id)![0]!.hash, hashApiKey(body.api_key));
  assert.notEqual(directory.keys.get(first.account_id)![0]!.hash, oldHash);
  assert.equal(JSON.stringify(directory.dump()).includes(body.api_key), false);

  const reused = await recover();
  assert.equal(reused.status, 409);
  assert.equal((await reused.json()).error, "recovery_signature_reused");
  assert.equal(directory.keys.get(first.account_id)![0]!.hash, hashApiKey(body.api_key));

  const foreignMessage = proKeylessRecoveryMessage({
    payer: payer.address.toLowerCase(),
    issuedAt,
    nonce: `0x${"72".repeat(32)}`,
  });
  const foreign = await other.signMessage({ message: foreignMessage });
  const refused = await handleProKeylessRecovery(
    new NextRequest(`https://vet402.com${PRO_KEYLESS_RECOVER_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        payer: payer.address,
        issued_at: issuedAt,
        nonce: `0x${"72".repeat(32)}`,
        signature: foreign,
      }),
    }),
    d,
  );
  assert.equal(refused.status, 401);
  assert.equal(directory.used.size, 1);

  const stale = new Date(clock.ms - 11 * 60 * 1000).toISOString();
  const staleMessage = proKeylessRecoveryMessage({ payer: payer.address.toLowerCase(), issuedAt: stale, nonce: `0x${"73".repeat(32)}` });
  const staleSig = await payer.signMessage({ message: staleMessage });
  const expired = await handleProKeylessRecovery(
    new NextRequest(`https://vet402.com${PRO_KEYLESS_RECOVER_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payer: payer.address, issued_at: stale, nonce: `0x${"73".repeat(32)}`, signature: staleSig }),
    }),
    d,
  );
  assert.equal(expired.status, 401);
  assert.equal((await expired.json()).error, "recovery_signature_expired");
});

test("a failed payment cannot recover a key", async () => {
  const { deps, directory } = world("failed");
  const d = deps();
  const paid = await handleProKeyless(req({ "PAYMENT-SIGNATURE": headerFor(await signed(`0x${"81".repeat(32)}`)) }), d);
  assert.equal(paid.status, 402);
  const issuedAt = new Date(T0).toISOString();
  const nonce = `0x${"82".repeat(32)}`;
  const message = proKeylessRecoveryMessage({ payer: payer.address.toLowerCase(), issuedAt, nonce });
  const signature = await payer.signMessage({ message });
  const res = await handleProKeylessRecovery(
    new NextRequest(`https://vet402.com${PRO_KEYLESS_RECOVER_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payer: payer.address, issued_at: issuedAt, nonce, signature }),
    }),
    d,
  );
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "pro_not_paid");
  assert.equal(directory.keys.size, 0);
  assert.equal(directory.used.size, 0);
});

test("a recovery signature for another purpose is refused", async () => {
  const { deps, clock } = world();
  const d = deps();
  await handleProKeyless(req({ "PAYMENT-SIGNATURE": headerFor(await signed(`0x${"91".repeat(32)}`)) }), d);
  const issuedAt = new Date(clock.ms).toISOString();
  const nonce = `0x${"92".repeat(32)}`;
  const forged = proKeylessRecoveryMessage({ payer: payer.address.toLowerCase(), issuedAt, nonce }).replace(
    PRO_KEYLESS_RECOVERY_PURPOSE,
    "other_purpose",
  );
  const signature = await payer.signMessage({ message: forged });
  const res = await handleProKeylessRecovery(
    new NextRequest(`https://vet402.com${PRO_KEYLESS_RECOVER_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payer: payer.address, issued_at: issuedAt, nonce, signature }),
    }),
    d,
  );
  assert.equal(res.status, 401);
});

test("the keyed pro usdc route still answers 402 on its own path", async () => {
  const clock = { ms: T0 };
  const chain = new FakeBaseChain(() => Math.floor(clock.ms / 1000));
  const store = new MemoryProStore(async () => {}, () => clock.ms);
  const account = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  store.addAccount(account);
  const deps: ProUsdcDeps = {
    authenticate: async () => ({ ok: true, ctx: { apiKeyId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", ownerId: account, plan: "free" } }) as never,
    nowMs: () => clock.ms,
    ...store.deps(chain),
    ...facilitatorFor(chain, { mode: "settled", calls: [], request: 0 }),
    cdpConfigured: () => true,
  };
  const res = await handleProUsdc(
    new NextRequest(`https://vet402.com${PRO_USDC_PATH}`, { method: "POST", headers: { authorization: "Bearer k" } }),
    deps,
  );
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.resource.url, `https://vet402.com${PRO_USDC_PATH}`);
  fixedAccept(body.accepts[0]);
});

// 2026-12-16: 鍵なしの口の台帳の is_own_wallet。自社の財布の一覧を実際に引くこと（以前は null を渡して常に false）。
function ownCtx(addresses: string[]) {
  return { byNetwork: new Map([["eip155:8453", new Set(addresses.map((a) => a.toLowerCase()))]]) };
}

test("keyless ledger: a payer in the own-wallet list is is_own_wallet true, others false", async () => {
  for (const [list, want] of [
    [[payer.address], true],
    [[other.address], false],
  ] as const) {
    const { deps, payments } = world();
    const d: ProKeylessDeps = { ...deps(), isOwnWallet: undefined, ownWalletContext: ownCtx([...list]) };
    const res = await handleProKeyless(req({ "PAYMENT-SIGNATURE": headerFor(await signed(`0x${"a1".repeat(32)}`)) }), d);
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
    const rows = [...payments.ledger.values()];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.route, PRO_KEYLESS_ROUTE);
    assert.equal(rows[0]?.isOwnWallet, want, `own list ${list.join(",")}`);
  }
});
