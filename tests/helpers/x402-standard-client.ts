// ============================================================
// 標準の x402 v2 クライアント（@x402/core の x402Client と @x402/evm の ExactEvmScheme）で、
// 402 の PAYMENT-REQUIRED から PAYMENT-SIGNATURE を作る（2026-12-14）。
// 手作りの validAfter=0 ではなく、本物のクライアントが付ける validAfter / validBefore をそのまま使う。
//
// 既定はこのリポの devDependencies（@x402/evm 2.30.0）。X402_STANDARD_CLIENT_DIR に別の node_modules/@x402 を
// 渡すと、その版で署名する（例: ~/vet402-solana/node_modules/@x402 = @x402/evm 2.27.0）。
// ============================================================
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LocalAccount } from "viem/accounts";

type CoreClient = {
  x402Client: {
    fromConfig(config: { schemes: { network: string; client: unknown }[]; spendControls?: false | { maxAmountPerPayment?: string | false } }): {
      createPaymentPayload(paymentRequired: unknown): Promise<unknown>;
    };
  };
};
type CoreHttp = {
  decodePaymentRequiredHeader(header: string): unknown;
  encodePaymentSignatureHeader(payload: unknown): string;
};
type EvmClient = { ExactEvmScheme: new (signer: unknown) => unknown };

const requireHere = createRequire(import.meta.url);

function load(): { core: CoreClient; http: CoreHttp; evm: EvmClient; evmVersion: string } {
  const dir = process.env.X402_STANDARD_CLIENT_DIR;
  if (dir) {
    return {
      core: requireHere(join(dir, "core/dist/cjs/client/index.js")) as CoreClient,
      http: requireHere(join(dir, "core/dist/cjs/http/index.js")) as CoreHttp,
      evm: requireHere(join(dir, "evm/dist/cjs/exact/client/index.js")) as EvmClient,
      evmVersion: (requireHere(join(dir, "evm/package.json")) as { version: string }).version,
    };
  }
  return {
    core: requireHere("@x402/core/client") as CoreClient,
    http: requireHere("@x402/core/http") as CoreHttp,
    evm: requireHere("@x402/evm/exact/client") as EvmClient,
    evmVersion: (JSON.parse(readFileSync(join(dirname(requireHere.resolve("@x402/evm")), "../../package.json"), "utf8")) as { version: string }).version,
  };
}

const lib = load();

/** The @x402/evm version that signs in these tests. */
export const STANDARD_CLIENT_EVM_VERSION = lib.evmVersion;

/**
 * PAYMENT-REQUIRED (base64) → the standard client's PAYMENT-SIGNATURE (base64), signed by `account`.
 * spendControls defaults to false: the client's default $1 cap per payment would refuse Pro (49 USDC) before
 * signing. It is a client-side policy and does not change the signed authorization. Pass "default" to leave
 * the client's own default in place, or an object to set it.
 */
export async function standardPaymentSignature(
  paymentRequiredHeader: string,
  account: LocalAccount,
  spendControls: false | "default" | { maxAmountPerPayment?: string | false } = false,
): Promise<string> {
  const paymentRequired = lib.http.decodePaymentRequiredHeader(paymentRequiredHeader);
  const client = lib.core.x402Client.fromConfig({
    schemes: [{ network: "eip155:*", client: new lib.evm.ExactEvmScheme(account) }],
    ...(spendControls === "default" ? {} : { spendControls }),
  });
  const payload = await client.createPaymentPayload(paymentRequired);
  return lib.http.encodePaymentSignatureHeader(payload);
}

/** The EIP-3009 authorization inside a PAYMENT-SIGNATURE header. */
export function authorizationIn(paymentSignature: string): {
  from: string;
  to: string;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: string;
} {
  const p = JSON.parse(Buffer.from(paymentSignature, "base64").toString("utf8")) as {
    payload: { authorization: { from: string; to: string; value: string; validAfter: string; validBefore: string; nonce: string } };
  };
  return p.payload.authorization;
}
