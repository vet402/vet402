// 承認ページを、MetaMask と同じ規則の財布の代役で押す（2026-12-23 オーナーが本物の MetaMask で2回止まった）。
// サーバーは署名の検査だけ本物（verifyApprovalSignature）。DB まで通す試験は approve-real-wallet.pg.test.ts。
// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/approve-wallet-page.test.ts
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey } from "viem/accounts";
import { metamaskLikeWallet, type MetaMaskLikeOptions } from "./helpers/metamask-wallet";
import { openApprovePage } from "./helpers/approve-page";
import { verifyApprovalSignature, type ApprovalSignPayload } from "../src/lib/approve/verify-signature";
import { BASE_USDC } from "../src/lib/observatory/x402-payer";
import { newActionToken, newEip3009Nonce } from "../src/lib/approve/secrets";

/** tests/public-plain-english.test.ts と同じ決まり（あちらを import すると全部の試験がもう一度走る）。 */
const BANNED = [/\b(we|our|us)\b/i, /;/, /[\u2013\u2014]| - /, /,\s*not\b/i, /\bVet402\b/];

const PAY_TO = "0x1111111111111111111111111111111111111111";
const AMOUNT = "10000";
const realFetch = globalThis.fetch;
const realNow = Date.now;
let page: Awaited<ReturnType<typeof openApprovePage>> | null = null;

afterEach(async () => {
  await page?.close();
  page = null;
  globalThis.fetch = realFetch;
  Date.now = realNow;
});

type Check = Record<string, unknown> & { status?: number };

async function open(
  wallet: Partial<MetaMaskLikeOptions> | null,
  server: { check?: (address: string) => Check; sign?: { status: number; body: unknown }; ttlMs?: number; onSignPost?: () => void } = {},
) {
  const w = wallet ? metamaskLikeWallet({ keys: [generatePrivateKey(), generatePrivateKey()], ...wallet }) : null;
  const seen = { checks: [] as string[], signs: [] as (ApprovalSignPayload & { action_token: string })[], verified: [] as boolean[] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (url.endsWith("/wallet-check")) {
      seen.checks.push(body.address);
      const { status = 200, ...answer } = server.check?.(body.address) ?? { ok: true, code: "eoa", funded: true };
      return Response.json({ server_time: Math.floor(realNow() / 1000), ...answer }, { status });
    }
    if (url.endsWith("/sign")) {
      seen.signs.push(body);
      server.onSignPost?.();
      if (server.sign) return Response.json(server.sign.body, { status: server.sign.status });
      const ok = await verifyApprovalSignature({ network: "eip155:8453", asset: BASE_USDC, amount: AMOUNT, payTo: PAY_TO }, body, Math.floor(realNow() / 1000));
      seen.verified.push(ok);
      return Response.json(ok ? { ok, code: "approved" } : { ok, code: "signature_mismatch" }, { status: ok ? 200 : 400 });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  const now = realNow();
  page = await openApprovePage(
    { id: "a1", payTo: PAY_TO, amount: AMOUNT, eip3009Nonce: newEip3009Nonce(), actionToken: newActionToken().token, expiresAtMs: now + (server.ttlMs ?? 900_000), serverNowMs: now },
    w?.eth ?? null,
  );
  return { w: w!, seen, page };
}

const ready = (p: NonNullable<typeof page>) => () => p.button("Approve payment")?.disabled === false;

test("a wallet on Ethereum: one press of Approve moves it to Base and signs, and the server accepts the signature", async () => {
  const { w, seen, page: p } = await open({ chain: 1 });
  await p.press("Connect wallet");
  await p.until(ready(p), "Approve enabled");
  await p.press("Approve payment");
  await p.until(() => p.text().includes("Approved."), "approved");
  assert.deepEqual(w.windows, ["connect", "network", "signature"]);
  assert.deepEqual(seen.verified, [true]);
  assert.equal(w.chain(), 8453);
});

test("Base already permitted for this site: no network window, only the signature", async () => {
  const { w, seen, page: p } = await open({ chain: 1, permitted: [1, 8453], connected: true });
  await p.until(ready(p), "Approve enabled without Connect");
  await p.press("Approve payment");
  await p.until(() => p.text().includes("Approved."), "approved");
  assert.deepEqual(w.windows, ["signature"]);
  assert.deepEqual(seen.verified, [true]);
});

test("a wallet that does not know Base gets it added, then signs", async () => {
  const { w, seen, page: p } = await open({ chain: 1, known: [1], connected: true });
  await p.until(ready(p), "Approve enabled");
  await p.press("Approve payment");
  await p.until(() => p.text().includes("Approved."), "approved");
  assert.deepEqual(w.windows, ["add_network", "signature"]);
  assert.deepEqual(seen.verified, [true]);
});

test("switch declined: no signature window, one sentence, and a button that asks again", async () => {
  let decline = true;
  const { w, seen, page: p } = await open({ connected: true, decline: (x) => x === "network" && decline });
  await p.until(ready(p), "Approve enabled");
  await p.press("Approve payment");
  await p.until(() => p.alertText() !== null, "alert");
  assert.match(p.alertText()!, /switch to Base was declined/);
  assert.deepEqual(w.windows, ["network"]);
  assert.equal(seen.signs.length, 0);
  decline = false;
  await p.press("Switch to Base and approve");
  await p.until(() => p.text().includes("Approved."), "approved");
  assert.deepEqual(w.windows, ["network", "network", "signature"]);
});

test("EIP-7702 account: Approve is disabled right after connecting, with the reason and the next step", async () => {
  const { w, page: p } = await open({}, { check: () => ({ status: 422, ok: false, code: "eip7702_delegated_wallet" }) });
  await p.press("Connect wallet");
  await p.until(() => p.alertText() !== null, "alert");
  assert.match(p.alertText()!, /EIP-7702 delegation.*Use another account/);
  assert.equal(p.button("Approve payment")!.disabled, true);
  assert.deepEqual(w.windows, ["connect"]);
});

test("Use another account: the picker replaces a stopped account and the new one can approve", async () => {
  let bad = "";
  const { w, seen, page: p } = await open({ connected: true }, {
    check: (a) => (a === bad || (bad ||= a) === a ? { status: 422, ok: false, code: "eip7702_delegated_wallet" } : { ok: true, code: "eoa", funded: null }),
  });
  await p.until(() => p.alertText() !== null, "alert");
  await p.press("Use another account");
  await p.until(ready(p), "Approve enabled for the second account");
  assert.ok(p.text().includes(w.addresses[1]!));
  assert.equal(p.alertText(), null);
  await p.press("Approve payment");
  await p.until(() => p.text().includes("Approved."), "approved");
  assert.equal(seen.signs[0]!.authorization.from, w.addresses[1]);
  assert.deepEqual(seen.verified, [true]);
});

test("an account changed inside the wallet changes the page and is checked again, and disconnect brings Connect back", async () => {
  const { w, seen, page: p } = await open({ connected: true });
  await p.until(ready(p), "Approve enabled");
  await p.act(() => w.selectAccount(1));
  await p.until(() => p.text().includes(w.addresses[1]!) && ready(p)(), "second account");
  assert.deepEqual(seen.checks, w.addresses);
  await p.act(() => w.selectChain(8453));
  await p.until(() => seen.checks.length === 3, "check after a chain change");
  await p.act(() => w.disconnect());
  await p.until(() => p.button("Connect wallet") !== null, "Connect button");
  await p.close();
  page = null;
  assert.equal(w.listenerCount(), 0);
});

test("a wallet without events or a picker still approves, and says how to change the account", async () => {
  const { seen, page: p } = await open({ events: false, picker: false });
  await p.press("Connect wallet");
  await p.until(ready(p), "Approve enabled");
  await p.press("Use another account");
  await p.until(() => p.alertText() !== null, "alert");
  assert.match(p.alertText()!, /Change the account in the wallet/);
  await p.press("Approve payment");
  await p.until(() => p.text().includes("Approved."), "approved");
  assert.deepEqual(seen.verified, [true]);
});

for (const [name, skewSec] of [["10 minutes fast", 600], ["10 minutes slow", -600]] as const) {
  test(`a device clock ${name} makes the same valid signature`, async () => {
    const { seen, page: p } = await open({ connected: true }, { ttlMs: 3_600_000 });
    await p.until(ready(p), "Approve enabled");
    Date.now = () => realNow() + skewSec * 1000;
    await p.press("Approve payment");
    await p.until(() => p.text().includes("Approved."), "approved", 20_000 + Math.abs(skewSec) * 1000);
    assert.deepEqual(seen.verified, [true]);
    const auth = seen.signs[0]!.authorization;
    const now = Math.floor(realNow() / 1000);
    assert.ok(Math.abs(Number(auth.validAfter) - (now - 600)) < 30, auth.validAfter);
    assert.ok(Math.abs(Number(auth.validBefore) - (now + 600)) < 30, auth.validBefore);
  });
}

test("signature declined, not enough USDC, unreadable account and a used page each get their own sentence", async () => {
  let r = await open({ connected: true, decline: (x) => x === "signature" });
  await r.page.until(ready(r.page), "Approve enabled");
  await r.page.press("Approve payment");
  await r.page.until(() => r.page.alertText() !== null, "alert");
  assert.match(r.page.alertText()!, /signature was declined/);
  assert.equal(r.page.button("Approve payment")!.disabled, false);
  await r.page.close();

  let funded = false;
  r = await open({ connected: true }, { check: () => ({ ok: true, code: "eoa", funded }) });
  await r.page.until(() => r.page.alertText() !== null, "alert");
  assert.match(r.page.alertText()!, /enough USDC on Base/);
  assert.equal(r.page.button("Approve payment")!.disabled, true);
  funded = true;
  await r.page.press("Check again");
  await r.page.until(ready(r.page), "Approve enabled after a top up");
  await r.page.close();

  r = await open({ connected: true }, { sign: { status: 403, body: { ok: false, code: "forbidden" } } });
  await r.page.until(ready(r.page), "Approve enabled");
  await r.page.press("Approve payment");
  await r.page.until(() => r.page.alertText() !== null, "alert");
  assert.match(r.page.alertText()!, /opened again somewhere else/);
});

test("no wallet, and an expired approval", async () => {
  const none = await open(null);
  await none.page.press("Connect wallet");
  assert.match(none.page.alertText()!, /No browser wallet/);
  await none.page.close();
  const late = await open({ connected: true }, { ttlMs: 1_200 });
  assert.match(late.page.text(), /Time left to approve: 0:01/);
  await late.page.until(() => late.page.alertText() !== null, "expired");
  assert.match(late.page.alertText()!, /expired and nothing was paid/);
  assert.equal(late.page.button("Approve payment"), null);
});

test("every sentence of the page follows the public English rules", async () => {
  const t = await import("../src/lib/approve/page-text");
  const codes = ["eip7702_delegated_wallet", "contract_wallet", "wallet_code_unreadable", "expired", "rejected", "already_approved", "not_pending", "not_found", "forbidden", "authorization_expired", "signature_mismatch", "rate_limited", "unavailable", undefined];
  const errors = [{ code: 4001 }, { code: -32002 }, { code: 4100 }, { message: 'Provided chainId "8453" must match the active chainId "1"' }, { message: "x".repeat(400) }];
  assert.match(t.approveConnectErrorText({ code: 4001 }), /declined/);
  assert.doesNotMatch(t.approveConnectErrorText(new Error("Failed to fetch")), /declined/);
  const all = [
    ...Object.values(t.APPROVE_TEXT),
    ...codes.map((c) => t.approveServerText(c)),
    ...errors.map((e) => t.approveSignErrorText(e)),
    ...errors.map((e) => t.approveConnectErrorText(e)),
    ...(["refused", "pending", "failed"] as const).map((reason) => t.approveSwitchText({ ok: false, reason, chainId: 1 })),
  ];
  for (const s of all) {
    for (const re of BANNED) assert.doesNotMatch(s, re);
    assert.ok(s.length < 330, s);
  }
  assert.equal(new Set(codes.map((c) => t.approveServerText(c))).size, codes.length);
});
