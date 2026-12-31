/** Child worker for spend-ledger-pay multiprocess / SIGKILL tests. Settings: one JSON argument (argv[2]). */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { payOrRefuse, safePay, findAndPay, createFindAndPaySignatureStore } from "../dist/index.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import { world, payToOf, API } from "./_safe-pay-harness.mjs";
import {
  RESOURCE,
  PAYEE,
  PAYER_ADDR,
  RESOURCE_ID,
  createTestSpendLedger,
  paidPolicy,
  payFetch,
  countedEvmAccount,
  requestKeySalt,
} from "./_spend-ledger-pay-harness.mjs";

const settings = JSON.parse(process.argv[2] ?? "{}");
const mode = settings.mode;
const dir = settings.dir;
if (!mode || !dir) {
  process.exit(2);
}

const maxPerDay = Number(settings.maxPerDay ?? "0.10");
const requestKeyLabel = settings.requestKeyLabel ?? "shared-req";
const round = settings.round ?? "0";
const slot = settings.slot ?? "a";
const rpcUrl = settings.rpcUrl ?? "https://rpc.test.invalid";
const SAFE_A = "https://a.example/v1/q";
const SAFE_B = "https://b.example/v1/q";
const SAFE_C = "https://c.example/v1/q";
const SAFE_H = "f".repeat(64);
const allowSeller = (i, over = {}) => ({ verdict: "ALLOW", amount: "10000", payTo: payToOf(i), hash: SAFE_H, ...over });
const blockWithAlt = (alts) => ({ verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: SAFE_H, alternatives: alts });

const signs = [];
const hang = () => new Promise(() => {});

function evmUsedRpcHandler() {
  return async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const method = body.method;
    if (method === "eth_getLogs") {
      const topics = Array.isArray(body.params?.[0]?.topics) ? body.params[0].topics : [];
      return {
        ok: true,
        status: 200,
        json: async () => ({
          jsonrpc: "2.0",
          id: 1,
          result: [{ transactionHash: "0x" + "22".repeat(32), topics }],
        }),
        headers: new Map(),
      };
    }
    if (method === "eth_getBlockByNumber") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          jsonrpc: "2.0",
          id: 1,
          result: { timestamp: `0x${Math.floor(Date.now() / 1000).toString(16)}`, number: "0x100" },
        }),
        headers: new Map(),
      };
    }
    if (method === "eth_blockNumber") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ jsonrpc: "2.0", id: 1, result: "0x" + (1_000_000).toString(16) }),
        headers: new Map(),
      };
    }
    if (method === "eth_call") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ jsonrpc: "2.0", id: 1, result: `0x${"0".repeat(63)}1` }),
        headers: new Map(),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ jsonrpc: "2.0", id: 1, result: "0x0" }),
      headers: new Map(),
    };
  };
}

function buildAccount() {
  if (mode === "hang_at_wallet") {
    return {
      address: PAYER_ADDR,
      signTypedData: async () => {
        process.stdout.write("MARKER_WALLET\n");
        await hang();
      },
    };
  }
  if (mode === "hang_after_sign") {
    const base = countedEvmAccount(signs);
    return {
      address: PAYER_ADDR,
      signTypedData: async (...args) => {
        const sig = await base.signTypedData(...args);
        process.stdout.write("MARKER_SIGNED\n");
        setInterval(() => {}, 1e9);
        await hang();
        return sig;
      },
    };
  }
  return countedEvmAccount(signs);
}

async function waitForGo() {
  const readyPath = join(dir, `ready-${slot}`);
  writeFileSync(readyPath, "1");
  const goPath = join(dir, "go");
  while (!existsSync(goPath)) {
    await delay(10);
  }
}

const ledger = mode === "por_no_ledger" ? null : createTestSpendLedger(dir, maxPerDay);

async function payOnce() {
  resetPaymentGuardForTests();
  const reqKey =
    settings.idempotencyKey ??
    (mode === "same_request" ||
    mode === "same_request_stall" ||
    mode === "hang_at_wallet" ||
    mode === "hang_after_sign" ||
    mode === "hang_after_send" ||
    mode === "after_kill_retry"
      ? requestKeySalt(requestKeyLabel)
      : requestKeySalt(`${requestKeyLabel}-${round}-${slot}`));

  const stub = {
    rpcUrl,
    ...(settings.accept ? { accept: settings.accept } : {}),
    ...(settings.rpcUsed === true || mode === "hang_after_send" ? { rpcHandler: evmUsedRpcHandler() } : {}),
  };
  const base = payFetch(stub);
  let paidSeen = base.paidHeaders.length;
  const peerDone = join(dir, "peer-done");
  const stallPaid = settings.stallPaid === true;
  const fetch = async (url, init) => {
    const headers = init?.headers ?? {};
    const willPay = !!(headers["PAYMENT-SIGNATURE"] ?? headers["payment-signature"]);
    if (mode === "same_request_stall" && willPay && signs.length > 0) {
      writeFileSync(join(dir, "stall-at-sign"), "1");
      const peerPending = join(dir, "peer-pending");
      while (!existsSync(peerPending)) {
        await delay(15);
      }
    }
    const r = await base.fetch(url, init);
    if (mode === "same_request" && settings.waitForGo === true && willPay && signs.length === 1) {
      const peerPending = join(dir, "peer-pending");
      while (!existsSync(peerPending)) {
        await delay(15);
      }
    }
    if (mode === "hang_after_send" && willPay && base.paidHeaders.length > paidSeen) {
      paidSeen = base.paidHeaders.length;
      process.stdout.write("MARKER_SENT\n");
      setInterval(() => {}, 1e9);
      await hang();
    }
    if (stallPaid && willPay && r.ok) {
      while (!existsSync(peerDone)) await delay(15);
    }
    return r;
  };

  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account: buildAccount(),
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: reqKey,
    rpcUrl,
    ...(settings.chainCheckMs === undefined ? {} : { chainCheckMs: Number(settings.chainCheckMs) }),
  });
  if (r.decision?.reason_codes?.includes("previous_payment_pending")) {
    try {
      writeFileSync(join(dir, "peer-pending"), "1");
    } catch {
      // ignore
    }
  }
  return r;
}

if (mode === "por_no_ledger") {
  resetPaymentGuardForTests();
  const { fetch } = payFetch({});
  const r = await payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account: countedEvmAccount([]),
    policy: paidPolicy(),
    idempotencyKey: "no-ledger-child",
    rpcUrl: "https://rpc.test.invalid",
  });
  process.stdout.write(JSON.stringify({ signed: r.signed, reason_codes: r.decision.reason_codes }));
} else if (mode === "after_kill_retry") {
  const r = await payOnce();
  process.stdout.write(String(signs.length));
  process.stdout.write("|");
  process.stdout.write(r.signed ? "1" : "0");
  process.stdout.write("|");
  process.stdout.write(r.decision.reason_codes.join(","));
} else if (mode === "hang_at_wallet" || mode === "hang_after_sign" || mode === "hang_after_send") {
  await payOnce();
} else if (mode === "safe_pay_round2") {
  resetPaymentGuardForTests();
  const ledger2 = createTestSpendLedger(dir, Number(settings.maxPerDay ?? 5));
  const w2 = world({
    [SAFE_A]: blockWithAlt([
      { url: SAFE_C, hash: SAFE_H },
      { url: SAFE_B, hash: SAFE_H },
    ]),
    [SAFE_C]: allowSeller(2),
    [SAFE_B]: allowSeller(1),
  });
  const again = await safePay(SAFE_A, undefined, {
    account: w2.signer,
    fetch: w2.fetchImpl,
    spendLedger: ledger2,
    rpcUrl,
    chainCheckMs: 0,
  });
  process.stdout.write(String(w2.seen.eip3009.length));
  process.stdout.write("|");
  process.stdout.write(again.signed ? "1" : "0");
  process.stdout.write("|");
  process.stdout.write(again.reasonCodes?.join(",") ?? "");
  process.stdout.write("|");
  process.stdout.write(again.status);
} else if (mode === "find_and_pay_round2") {
  resetPaymentGuardForTests();
  const ledger2 = createTestSpendLedger(dir, Number(settings.maxPerDay ?? 5));
  const w2 = world({ [SAFE_C]: allowSeller(2) });
  let nextCandidateSellerFetches = 0;
  const findFetch2 = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/api/v1/find")) {
      return new Response(JSON.stringify({ alternatives: [{ url: SAFE_C }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === SAFE_C || url.startsWith(`${SAFE_C}?`)) nextCandidateSellerFetches += 1;
    return w2.fetchImpl(input, init);
  };
  const jobQ = settings.q ?? "ledger-job";
  const again = await findAndPay({ q: jobQ }, undefined, {
    account: w2.signer,
    fetch: findFetch2,
    signatureStore: createFindAndPaySignatureStore(),
    spendLedger: ledger2,
    rpcUrl,
    chainCheckMs: 0,
    apiUrl: API,
  });
  process.stdout.write(String(w2.seen.eip3009.length));
  process.stdout.write("|");
  process.stdout.write(again.signed ? "1" : "0");
  process.stdout.write("|");
  process.stdout.write(again.reasonCodes?.join(",") ?? "");
  process.stdout.write("|");
  process.stdout.write(again.status);
  process.stdout.write("|");
  process.stdout.write(String(nextCandidateSellerFetches));
} else if (mode === "safe_pay_settled_retry") {
  resetPaymentGuardForTests();
  const ledger2 = createTestSpendLedger(dir, Number(settings.maxPerDay ?? 5));
  const reqKey = requestKeySalt(requestKeyLabel);
  const { fetch } = payFetch({ rpcUrl, rpcHandler: evmUsedRpcHandler() });
  const signsLocal = [];
  const again = await safePay(RESOURCE, undefined, {
    account: countedEvmAccount(signsLocal),
    fetch,
    spendLedger: ledger2,
    idempotencyKey: reqKey,
    rpcUrl,
    chainCheckMs: 0,
    allowWarn: true,
  });
  process.stdout.write(String(signsLocal.length));
  process.stdout.write("|");
  process.stdout.write(again.status);
  process.stdout.write("|");
  process.stdout.write(again.paymentState);
} else if (mode === "svm_trunc_retry") {
  resetPaymentGuardForTests();
  const { keypairFromSeedFill } = await import("./_solana-keypair.mjs");
  const { withAutoResolve, defaultVerifiedTerms, decisionFreshness } = await import("./_pay-or-refuse-harness.mjs");
  const payer = await keypairFromSeedFill(2);
  const SVM_PAYEE = (await keypairFromSeedFill(8)).publicKey.toBase58();
  const FEE_PAYER = (await keypairFromSeedFill(10)).publicKey.toBase58();
  const BLOCKHASH = (await keypairFromSeedFill(4)).publicKey.toBase58();
  const SVM_RESOURCE = "https://sol-cut.example/api/v1/x";
  const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  const solAccept = {
    scheme: "exact",
    network: SOLANA_MAINNET,
    amount: "20000",
    asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    payTo: SVM_PAYEE,
    maxTimeoutSeconds: 60,
    extra: { feePayer: FEE_PAYER },
  };
  const ledger2 = createTestSpendLedger(dir, Number(settings.maxPerDay ?? 5));
  const signs2 = [];
  const fetch2 = withAutoResolve(async (url, init) => {
    const u = String(url);
    if (u.includes("/decision")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          subject: { type: "resource", id: RESOURCE_ID },
          role: "payer",
          recommendation: "ALLOW",
          reason_codes: ["l0_pass"],
          facts: { l0: { status: "pass" }, l1: { n_delivered: 3, n_attempts: 3 }, l2: { status: "undeclared" } },
          evidence: [],
          degraded: false,
          policy: "allow_only",
          rules_version: "2026-09-02.1",
          ...decisionFreshness(),
          verified_terms: defaultVerifiedTerms(SVM_PAYEE, "20000", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", SOLANA_MAINNET),
        }),
        headers: new Map(),
      };
    }
    if (u.includes("/resolve")) {
      return { ok: true, status: 200, json: async () => ({ resource: { resource_id: RESOURCE_ID } }), headers: new Map() };
    }
    if (u === "https://rpc.solana.example/") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: { blockhash: BLOCKHASH, lastValidBlockHeight: 100 } } }),
        headers: new Map(),
      };
    }
    if (u.startsWith(SVM_RESOURCE)) {
      const raw = (init?.headers ?? {})["PAYMENT-SIGNATURE"];
      if (!raw) {
        return {
          ok: false,
          status: 402,
          json: async () => ({}),
          headers: new Map([["payment-required", Buffer.from(JSON.stringify({ x402Version: 2, accepts: [solAccept] })).toString("base64")]]),
        };
      }
      return undefined;
    }
    throw new Error(`unexpected fetch: ${u}`);
  });
  const account = {
    address: payer.publicKey.toBase58(),
    signTransaction: async (tx) => {
      signs2.push("signed");
      await tx.sign([payer]);
      return tx;
    },
  };
  const r2 = await payOrRefuse({
    payee: SVM_PAYEE,
    resource: SVM_RESOURCE,
    amountUsd: 0.02,
    svm: { account, rpcUrl: "https://rpc.solana.example/" },
    fetch: fetch2,
    policy: { evidence: { minL1Deliveries: 1, source: "vet402" }, skipVerifiedTermsCheck: true },
    spendLedger: ledger2,
    idempotencyKey: settings.idempotencyKey,
    rpcUrl: "https://rpc.solana.example/",
  });
  process.stdout.write(String(signs2.length));
  process.stdout.write("|");
  process.stdout.write(r2.signed ? "1" : "0");
  process.stdout.write("|");
  process.stdout.write(r2.decision.reason_codes.join(","));
} else {
  if (settings.waitForGo === true) await waitForGo();
  const r = await payOnce();
  process.stdout.write(String(signs.length));
  process.stdout.write("|");
  process.stdout.write(r.signed ? "1" : "0");
  process.stdout.write("|");
  process.stdout.write(r.decision?.reason_codes?.join(",") ?? "");
}