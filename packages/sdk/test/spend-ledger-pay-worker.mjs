/** Child worker for spend-ledger-pay multiprocess / SIGKILL tests. Settings: one JSON argument (argv[2]). */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { payOrRefuse } from "../dist/pay-or-refuse.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import {
  RESOURCE,
  PAYEE,
  PAYER_ADDR,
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

const signs = [];
const hang = () => new Promise(() => {});

function evmUsedRpcHandler() {
  return async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const method = body.method;
    if (method === "eth_getLogs") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ jsonrpc: "2.0", id: 1, result: [{ transactionHash: "0x" + "22".repeat(32) }] }),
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
    const r = await base.fetch(url, init);
    if (mode === "hang_after_sign" && willPay && signs.length > 0) {
      process.stdout.write("MARKER_SIGNED\n");
      setInterval(() => {}, 1e9);
      await hang();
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

  return payOrRefuse({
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
} else {
  if (settings.waitForGo === true) await waitForGo();
  const r = await payOnce();
  process.stdout.write(String(signs.length));
  process.stdout.write("|");
  process.stdout.write(r.signed ? "1" : "0");
}