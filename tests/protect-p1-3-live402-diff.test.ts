// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-p1-3-live402-diff.test.ts
// Differential test: a table-faithful reference vs resolveProtectPlanAmount.
// The reference follows the decision table, not the production helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import { resolveProtectPlanAmount, type ProtectAmountResolution } from "@/lib/protect/safe-pay-plan-protect";

const URL = "https://seller.example/v1";
const PUBLIC = [{ address: "93.184.216.34", family: 4 as const }];
const PAY_A = "0x1111111111111111111111111111111111111111";
const PAY_B = "0x2222222222222222222222222222222222222222";
const ARBITRUM_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const JUNK_ASSET = "0x0000000000000000000000000000000000000001";
const SEED = 20261220;
const CASES = 400;
const CALLER_MAX = 1_000_000_000;

type AcceptRow = {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
};

type PlanKeys = {
  suggested_max_usd: number | null;
  pay_to: string | null;
  network: string | null;
};

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

function usdFromAtomic(amount: string): number | null {
  if (/^0+$/.test(amount)) return 0;
  if (!/^[1-9][0-9]{0,77}$/.test(amount)) return null;
  const n = Number(amount) / 1_000_000;
  return Number.isFinite(n) ? n : null;
}

function isUsdc(network: string, asset: string): boolean {
  const net = network.toLowerCase();
  const token = asset.toLowerCase();
  if (net === "eip155:8453" && token === BASE_USDC.toLowerCase()) return true;
  if (net === "eip155:42161" && token === ARBITRUM_USDC.toLowerCase()) return true;
  return false;
}

function inspectCaller(suggested: number | null, caller: number | null | undefined): ProtectAmountResolution | null {
  const value = suggested !== null && suggested !== undefined ? suggested : caller;
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value) || value <= 0 || value > CALLER_MAX) {
    return { amountUsd: null, amountStatus: "invalid" };
  }
  return { amountUsd: value, amountStatus: "known" };
}

/** Decision-table reference for live 402 amount selection. */
function referenceResolve(
  plan: PlanKeys,
  callerAmountUsd: number | null,
  accepts: AcceptRow[],
): ProtectAmountResolution {
  const direct = inspectCaller(plan.suggested_max_usd, callerAmountUsd);
  if (direct) return direct;

  const usable: { usd: number; net: string; payTo: string }[] = [];
  const zeros: { net: string; payTo: string }[] = [];
  for (const row of accepts) {
    if (!row.payTo || !row.network) continue;
    if (!isUsdc(row.network, row.asset)) continue;
    const usd = usdFromAtomic(row.amount);
    if (usd === null || !Number.isFinite(usd)) continue;
    const net = row.network.toLowerCase();
    const payTo = row.payTo.toLowerCase();
    if (usd > 0) usable.push({ usd, net, payTo });
    else zeros.push({ net, payTo });
  }

  const planPay = plan.pay_to?.toLowerCase() || null;
  const planNet = plan.network?.toLowerCase() || null;
  const matches = (net: string, payTo: string) => {
    if (planNet && planPay) return net === planNet && payTo === planPay;
    if (planNet && net !== planNet) return false;
    if (planPay && payTo !== planPay) return false;
    return true;
  };

  const matchedUsable = usable.filter((row) => matches(row.net, row.payTo));
  if (matchedUsable.length > 0) {
    const unique = new Set(matchedUsable.map((row) => `${row.net}\0${row.payTo}\0${row.usd}`));
    if (unique.size === 1) return { amountUsd: matchedUsable[0]!.usd, amountStatus: "known" };
    return { amountUsd: null, amountStatus: "unverified" };
  }
  if (zeros.some((row) => matches(row.net, row.payTo))) {
    return { amountUsd: 0, amountStatus: "invalid" };
  }
  if (usable.length > 0 || zeros.length > 0) {
    return { amountUsd: null, amountStatus: "unverified" };
  }
  return { amountUsd: null, amountStatus: "unknown" };
}

function randomAccept(rng: () => number): AcceptRow {
  const networks = ["eip155:8453", "eip155:42161", "eip155:1", ""] as const;
  const network = pick(rng, networks);
  const assets =
    network === "eip155:42161"
      ? [ARBITRUM_USDC, BASE_USDC, JUNK_ASSET, ""]
      : [BASE_USDC, ARBITRUM_USDC, JUNK_ASSET, ""];
  return {
    scheme: "exact",
    network,
    amount: pick(rng, ["0", "000", "1000000", "2000000", "2500000", "abc", "", "-1", "1.5"]),
    asset: pick(rng, assets),
    payTo: pick(rng, [PAY_A, PAY_B, ""]),
  };
}

function randomPlan(rng: () => number): PlanKeys {
  return {
    suggested_max_usd: pick(rng, [null, null, null, 2, 0, 1_000_000_001]),
    pay_to: pick(rng, [PAY_A, PAY_A, null]),
    network: pick(rng, ["eip155:8453", "eip155:8453", null]),
  };
}

function randomCaller(rng: () => number): number | null {
  return pick(rng, [null, null, 1, 2, 0, -1, 1_000_000_000, 1_000_000_001]);
}

test("reference and implementation agree on random live 402 accepts and caller amounts", async () => {
  const rng = mulberry32(SEED);
  for (let i = 0; i < CASES; i++) {
    const rowCount = Math.floor(rng() * 5);
    const accepts = Array.from({ length: rowCount }, () => randomAccept(rng));
    const plan = randomPlan(rng);
    const caller = randomCaller(rng);
    const expected = referenceResolve(plan, caller, accepts);
    const actual = await resolveProtectPlanAmount(URL, "GET", plan, caller, {
      fetchImpl: async () =>
        new Response(JSON.stringify({ x402Version: 2, resource: { url: URL }, accepts }), {
          status: 402,
          headers: { "content-type": "application/json" },
        }),
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => "absent" as const,
    });
    assert.deepEqual(
      { amountUsd: actual.amountUsd, amountStatus: actual.amountStatus },
      { amountUsd: expected.amountUsd, amountStatus: expected.amountStatus },
      `case ${i} seed ${SEED} accepts=${JSON.stringify(accepts)} plan=${JSON.stringify(plan)} caller=${String(caller)}`,
    );
  }
});
