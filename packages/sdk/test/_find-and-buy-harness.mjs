import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { USDC, API, json } from "./_safe-pay-harness.mjs";
import { world, payToOf } from "./_safe-pay-harness.mjs";
import { createTestSpendLedger, countedEvmAccount } from "./_spend-ledger-pay-harness.mjs";

export const FIND_JOB = "weather";
export const SELLER_A = "https://seller-a.test/api/data";
export const SELLER_B = "https://seller-b.test/api/data";
export const SELLER_C = "https://seller-c.test/api/data";
export const SELLER_D = "https://seller-d.test/api/data";

export function findBuyWorld(sellerEntries, { findUrls } = {}) {
  const urls = findUrls ?? Object.keys(sellerEntries);
  const { seen, signer, fetchImpl: inner } = world(sellerEntries);
  const signs = [];
  const account = {
    ...signer,
    signTypedData: async (t) => {
      if (t.primaryType === "TransferWithAuthorization") signs.push(String(t.message.value));
      return signer.signTypedData(t);
    },
  };
  let findCalls = 0;
  let lastFindUrl = "";
  const fetchImpl = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(`${API}/find`)) {
      findCalls += 1;
      lastFindUrl = url;
      return json(200, {
        call: "plain_get",
        alternatives: urls.map((u) => ({ url: u, host: new URL(u).host })),
      });
    }
    return inner(input, init);
  };
  return {
    fetch: fetchImpl,
    account,
    seen,
    signs,
    findCalls: () => findCalls,
    lastFindUrl: () => lastFindUrl,
  };
}

export function ledgerDir(root) {
  return join(root, "spend");
}

export function makeLedger(root, extra = {}) {
  mkdirSync(ledgerDir(root), { recursive: true });
  return createTestSpendLedger(ledgerDir(root), 50, extra);
}

export function basicSeller(i = 0, amount = "10000", overrides = {}) {
  return {
    verdict: "ALLOW",
    amount,
    payTo: payToOf(i),
    hash: null,
    paid: "ok",
    ...overrides,
  };
}