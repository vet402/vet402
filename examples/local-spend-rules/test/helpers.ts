import { mkdirSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { x402Client } from "@x402/fetch";
import type { PaymentRequired, PaymentRequirements } from "@x402/fetch";
import { SPEND_RULES_FILE_VERSION } from "../src/load-spend-rules-file.ts";

export const PAY_TO = "0x1111111111111111111111111111111111111111";
export const PAYER = `0x${"aa".repeat(20)}`;
export const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const NETWORK = "eip155:8453";
export const RESOURCE_URL = "https://seller.example/api";

export function makeReq(over: Partial<PaymentRequirements> = {}): PaymentRequirements {
  return {
    scheme: "exact",
    network: NETWORK,
    amount: "10000",
    asset: USDC_BASE,
    payTo: PAY_TO,
    maxTimeoutSeconds: 60,
    extra: {},
    ...over,
  };
}

export function makePaymentRequired(
  over: Partial<PaymentRequirements> & { resourceUrl?: string } = {},
): PaymentRequired {
  const { resourceUrl = RESOURCE_URL, ...reqOver } = over;
  const req = makeReq(reqOver);
  return {
    x402Version: 2,
    resource: { url: resourceUrl },
    accepts: [req],
  } as unknown as PaymentRequired;
}

let urlSeq = 0;
export function uniquePaymentRequired(over: Partial<PaymentRequirements> = {}): PaymentRequired {
  urlSeq += 1;
  return makePaymentRequired({ ...over, resourceUrl: `https://seller.example/api/${urlSeq}` });
}

export function tempSpendHome(): { rulesFile: string; historyFile: string; cleanup: () => void } {
  const base = join(tmpdir(), `local-spend-rules-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const rulesFile = join(base, "rules.json");
  const historyFile = join(base, "ledger");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  mkdirSync(historyFile, { recursive: true, mode: 0o700 });
  return {
    rulesFile,
    historyFile,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

export function writeRules(path: string, rules: Record<string, unknown>): void {
  const body = JSON.stringify({ version: SPEND_RULES_FILE_VERSION, rules });
  writeFileSync(path, body, { encoding: "utf8", mode: 0o600 });
  chmodSync(path, 0o600);
}

export function clientWithFakeScheme() {
  const signed: string[] = [];
  const client = x402Client.fromConfig({
    spendControls: false,
    schemes: [
      {
        network: "eip155:8453",
        client: {
          scheme: "exact",
          async createPaymentPayload(x402Version: number) {
            signed.push("signed");
            return { x402Version, payload: { fake: true } };
          },
        },
      },
    ],
  });
  return { client, signed };
}