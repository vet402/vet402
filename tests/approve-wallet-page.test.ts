// 承認ページを、MetaMask と同じ規則の財布の代役で押す（2026-12-23 オーナーが本物の MetaMask で2回止まった）。
// サーバーは署名の検査だけ本物（verifyApprovalSignature）。DB まで通す試験は approve-real-wallet.pg.test.ts。
// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/approve-wallet-page.test.ts
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey } from "viem/accounts";
import { metamaskLikeWallet, type AnnouncedWallet, type MetaMaskLikeOptions } from "./helpers/metamask-wallet";
import { openApprovePage } from "./helpers/approve-page";
import { walletDisplayName, type EthProvider } from "../src/lib/wallet/eip1193";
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
  server: { status?: string; check?: (address: string) => Check | Promise<Check>; sign?: { status: number; body: unknown }; ttlMs?: number; onSignPost?: () => void } = {},
  announced: (own: EthProvider | null) => AnnouncedWallet[] = () => [],
) {
  const w = wallet ? metamaskLikeWallet({ keys: [generatePrivateKey(), generatePrivateKey()], ...wallet }) : null;
  const seen = { checks: [] as string[], signs: [] as (ApprovalSignPayload & { action_token: string })[], verified: [] as boolean[] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (url.endsWith("/wallet-check")) {
      seen.checks.push(body.address);
      const { status = 200, ...answer } = (await server.check?.(body.address)) ?? { ok: true, code: "eoa", funded: true };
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
    { id: "a1", payTo: PAY_TO, amount: AMOUNT, eip3009Nonce: newEip3009Nonce(), actionToken: newActionToken().token, expiresAtMs: now + (server.ttlMs ?? 900_000), serverNowMs: now, status: server.status ?? "pending" },
    w?.eth ?? null,
    announced(w?.eth ?? null),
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
  assert.match(p.text(), /^Status: approved/, "the status changes with the answer");
  assert.doesNotMatch(p.text(), /pending/);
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
  const codes = ["insufficient_usdc", "signature_refused_by_usdc", "signature_check_unavailable", "eip7702_delegated_wallet", "contract_wallet", "wallet_code_unreadable", "expired", "rejected", "already_approved", "not_pending", "not_found", "forbidden", "authorization_expired", "signature_mismatch", "rate_limited", "unavailable", undefined];
  const errors = [{ code: 4001 }, { code: -32002 }, { code: 4100 }, { message: 'Provided chainId "8453" must match the active chainId "1"' }, { message: "x".repeat(400) }];
  assert.match(t.approveConnectErrorText({ code: 4001 }), /declined/);
  assert.doesNotMatch(t.approveConnectErrorText(new Error("Failed to fetch")), /declined/);
  const all = [
    ...Object.values(t.APPROVE_TEXT),
    t.approveClosedText("not found"),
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

// ------------------------------------------------------------
// 財布の拡張が2つ以上ある人（EIP-6963）
// ------------------------------------------------------------

test("two wallets: the person picks one by name, and every request and event goes to that one", async () => {
  // window.ethereum は、USDC の無いほうの財布が取っている。
  const metamask = metamaskLikeWallet({ keys: [generatePrivateKey(), generatePrivateKey()] });
  const { w: other, seen, page: p } = await open({}, {}, (own) => [{ name: "Other Wallet", eth: own! }, { name: "MetaMask", eth: metamask.eth }]);
  assert.match(p.text(), /more than one wallet/);
  assert.equal(p.button("Connect wallet"), null);
  assert.deepEqual([other.calls, metamask.calls], [[], []], "nothing is asked before the person picks");
  await p.press("Connect MetaMask");
  await p.until(ready(p), "Approve enabled");
  assert.match(p.text(), /Wallet: MetaMask/);
  // 口座選び・口座の変更・チェーンの変更・もう一度の確認も、選んだ財布だけを見る。
  await p.press("Use another account");
  await p.until(() => p.text().includes(metamask.addresses[1]!) && ready(p)(), "second account");
  assert.equal(other.listenerCount(), 0);
  const before = seen.checks.length;
  await p.act(() => metamask.selectChain(10));
  await p.until(() => seen.checks.length === before + 1 && ready(p)(), "check after a chain change in the picked wallet");
  await p.press("Approve payment");
  await p.until(() => p.text().includes("Approved."), "approved");
  assert.deepEqual(metamask.windows, ["connect", "accounts", "network", "signature"]);
  assert.deepEqual(other.calls, [], "the other wallet gets no request at all");
  assert.equal(seen.signs[0]!.authorization.from, metamask.addresses[1]);
  assert.deepEqual(seen.verified, [true]);
});

test("two wallets: a wallet that cannot pay is left for the other one on the same page", async () => {
  const metamask = metamaskLikeWallet({ keys: [generatePrivateKey()] });
  const { w: empty, seen, page: p } = await open(
    {},
    { check: (a) => ({ ok: true, code: "eoa", funded: a === metamask.addresses[0] }) },
    (own) => [{ name: "Empty", eth: own! }, { name: "MetaMask", eth: metamask.eth }],
  );
  await p.press("Connect Empty");
  await p.until(() => /enough USDC/.test(p.alertText() ?? ""), "not funded");
  await p.press("Use another wallet");
  assert.equal(p.alertText(), null);
  assert.equal(empty.listenerCount(), 0);
  // 離れた財布の中で口座を替えても、画面は動かない。
  await p.act(() => empty.selectAccount(1));
  assert.ok(p.button("Connect MetaMask"));
  await p.press("Connect MetaMask");
  await p.until(ready(p), "Approve enabled");
  await p.press("Approve payment");
  await p.until(() => p.text().includes("Approved."), "approved");
  assert.deepEqual(seen.verified, [true]);
  assert.deepEqual(empty.windows, ["connect"]);
});

test("one wallet that announces itself, twice, is one wallet: no list, one Connect button", async () => {
  const { w, page: p } = await open({}, {}, (own) => [{ name: "MetaMask", eth: own! }, { name: "MetaMask", eth: own!, uuid: "again" }]);
  assert.ok(p.button("Connect wallet"));
  assert.doesNotMatch(p.text(), /more than one wallet/);
  await p.press("Connect wallet");
  await p.until(ready(p), "Approve enabled");
  assert.deepEqual(w.windows, ["connect"]);
  assert.equal(p.button("Use another wallet"), null);
});

test("an old wallet that never announces itself stays in the list, and a wallet that loads later joins it", async () => {
  const late = metamaskLikeWallet({ keys: [generatePrivateKey()] });
  const wallets: AnnouncedWallet[] = [];
  const { w: old, seen, page: p } = await open({}, {}, () => wallets);
  assert.ok(p.button("Connect wallet"));
  wallets.push({ name: "Late", eth: late.eth });
  await p.act(() => void window.dispatchEvent(new window.Event("eip6963:requestProvider")));
  assert.ok(p.button("Connect Late"));
  await p.press("Connect Another browser wallet");
  await p.until(ready(p), "Approve enabled");
  await p.press("Approve payment");
  await p.until(() => p.text().includes("Approved."), "approved");
  assert.equal(seen.signs[0]!.authorization.from, old.addresses[0]);
  assert.deepEqual(late.calls, []);
});

test("a wallet name is plain text: cut short, one line, no markup, no picture, and a double name is numbered", async () => {
  assert.equal(walletDisplayName("  Meta\u202eMask\n\u200b x "), "Meta Mask x");
  assert.equal(walletDisplayName(undefined), "Unnamed wallet");
  assert.equal(walletDisplayName("\u0000\u200b"), "Unnamed wallet");
  assert.equal(walletDisplayName("🦊".repeat(500)), `${"🦊".repeat(32)}...`);
  const make = () => metamaskLikeWallet({ keys: [generatePrivateKey()] }).eth;
  const markup = "<img src=x onerror=1>";
  const { page: p } = await open(null, {}, () => [
    { name: markup, eth: make(), icon: "https://evil.example/i.png" },
    { name: "Same", eth: make() },
    { name: "Same", eth: make() },
    { name: "No provider", eth: {} as never },
    { name: "Takes a listed place", eth: make(), uuid: "uuid-1" },
  ]);
  const labels = [...p.host.querySelectorAll("button")].map((b) => b.textContent);
  assert.deepEqual(labels, [`Connect ${markup}`, "Connect Same", "Connect Same (2)", "Reject"]);
  for (const b of p.host.querySelectorAll("button")) if (b.textContent?.startsWith("Connect ")) assert.match(b.className, /\bbreak-all\b/);
  assert.equal(p.host.querySelector("img"), null);
  assert.doesNotMatch(p.host.innerHTML, /evil\.example/);
});

test("a wallet that names itself with a number does not end up with the same label as another", async () => {
  const make = () => metamaskLikeWallet({ keys: [generatePrivateKey()] }).eth;
  const { page: p } = await open(null, {}, () => [
    { name: "MetaMask (2)", eth: make() },
    { name: "MetaMask", eth: make() },
    { name: "MetaMask", eth: make() },
  ]);
  const labels = [...p.host.querySelectorAll("button")].map((b) => b.textContent).filter((t) => t?.startsWith("Connect "));
  assert.deepEqual(labels, ["Connect MetaMask (2)", "Connect MetaMask", "Connect MetaMask (3)"]);
});

// ------------------------------------------------------------
// 署名の直前の守り（2026-12-23 の独立点検: 外しても落ちる試験が無かった）
// ------------------------------------------------------------

/** 2 回目の wallet-check（署名の直前の確認）の間に、何かを起こす。 */
async function duringLastCheck(act: (w: ReturnType<typeof metamaskLikeWallet>) => void, answer: Check = { ok: true, code: "eoa", funded: true }, wallet: Partial<MetaMaskLikeOptions> = {}) {
  let n = 0;
  const ref: { w?: ReturnType<typeof metamaskLikeWallet> } = {};
  const opened = await open({ connected: true, chain: 8453, permitted: [1, 8453], ...wallet }, {
    check: () => {
      n += 1;
      if (n !== 2) return { ok: true, code: "eoa", funded: true };
      act(ref.w!);
      return answer;
    },
  });
  ref.w = opened.w;
  await opened.page.until(ready(opened.page), "Approve enabled");
  await opened.page.press("Approve payment");
  await opened.page.until(() => n >= 2 && opened.page.button("Use another account")?.disabled === false, "the attempt ended");
  return opened;
}

test("the account changes during the last check: no signature window opens for the account the person left", async () => {
  // 両方の口座をこのサイトに許可している財布では、前の口座への署名の依頼も通ってしまう。だから画面が止める。
  const asked: string[] = [];
  const { w, seen, page: p } = await duringLastCheck((x) => x.selectAccount(1), undefined, { onRequest: (m) => void asked.push(m) });
  assert.ok(!asked.includes("eth_signTypedData_v4"), asked.join(" "));
  assert.equal(seen.signs.length, 0);
  assert.ok(p.text().includes(w.addresses[1]!));
});

test("the network changes during the last check: no signature request, and the button offers the switch again", async () => {
  const { w, page: p } = await duringLastCheck((x) => x.selectChain(1));
  assert.ok(!w.calls.includes("eth_signTypedData_v4"), w.calls.join(" "));
  assert.match(p.alertText()!, /did not move to Base/);
  assert.ok(p.button("Switch to Base and approve"));
});

test("the last check says no: no signature request, and the reason is shown", async () => {
  const { w, page: p } = await duringLastCheck(() => undefined, { status: 422, ok: false, code: "eip7702_delegated_wallet" });
  assert.ok(!w.calls.includes("eth_signTypedData_v4"), w.calls.join(" "));
  assert.match(p.alertText()!, /EIP-7702/);
  assert.equal(p.button("Approve payment")!.disabled, true);
});

test("a slow answer about the account the person left does not replace the answer about the new one", async () => {
  let release = () => {};
  const slow = new Promise<void>((r) => (release = r));
  let first = "";
  const { w, page: p } = await open({ connected: true }, {
    check: async (a) => {
      first ||= a;
      if (a !== first) return { ok: true, code: "eoa", funded: true };
      await slow;
      return { status: 422, ok: false, code: "eip7702_delegated_wallet" };
    },
  });
  await p.act(() => w.selectAccount(1));
  await p.until(ready(p), "the new account is ready");
  release();
  await p.until(() => true, "one turn");
  await new Promise((r) => setTimeout(r, 30));
  await p.act(() => undefined);
  assert.equal(p.alertText(), null);
  assert.equal(p.button("Approve payment")!.disabled, false);
});

test("a wallet that reports the new chain a moment late still approves with one press", async () => {
  const { w, seen, page: p } = await open({ connected: true, chainLag: 3 });
  await p.until(ready(p), "Approve enabled");
  await p.press("Approve payment");
  await p.until(() => p.text().includes("Approved.") || p.alertText() !== null, "an answer");
  assert.equal(p.alertText(), null);
  assert.deepEqual(w.windows, ["network", "signature"]);
  assert.deepEqual(seen.verified, [true]);
});

// ------------------------------------------------------------
// Status と、閉じたページ
// ------------------------------------------------------------

test("a page opened after the decision says its status and what to do next, and asks the wallet nothing", async () => {
  for (const [status, next] of [["approved", /Go back to the agent/], ["rejected", /ask the agent for a new approval/], ["expired", /Ask the agent for a new approval/]] as const) {
    const { w, page: p } = await open({ connected: true }, { status });
    assert.match(p.text(), new RegExp(`^Status: ${status}`));
    assert.match(p.text(), next);
    assert.deepEqual(w.calls, []);
    assert.equal(p.host.querySelector("button"), null);
    await p.close();
  }
});

test("Reject changes the status at once, and an answer that never came is not shown as pending", async () => {
  const r = await open({ connected: true });
  await r.page.until(ready(r.page), "Approve enabled");
  const answers = [() => Promise.reject(new Error("offline")), async () => Response.json({ ok: true })];
  const inner = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith("/reject") ? answers.shift()!() : inner(input, init))) as typeof fetch;
  await r.page.press("Reject");
  await r.page.until(() => r.page.alertText() !== null, "alert");
  assert.match(r.page.text(), /^Status: unknown, reload this page/);
  await r.page.press("Reject");
  await r.page.until(() => /^Status: rejected/.test(r.page.text()), "rejected");
  assert.match(r.page.text(), /Nothing was signed/);
});
