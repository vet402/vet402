// Base Sepolia (eip155:84532): pays only when the check allows.
// Needs EVM_PRIVATE_KEY for a testnet wallet. Never put a mainnet key here.
// Usage: EVM_PRIVATE_KEY=0x... npm run testnet -- <x402 url on Base Sepolia>
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";
import { vet402Check, withCounterpartyCheck } from "./check.ts";

const url = process.argv[2];
const key = process.env.EVM_PRIVATE_KEY;
if (!url || !key) {
  console.error("usage: EVM_PRIVATE_KEY=0x... npm run testnet -- <x402 url>");
  process.exit(2);
}
const signer = privateKeyToAccount(key as `0x${string}`);
const client = withCounterpartyCheck(new x402Client().register("eip155:84532", new ExactEvmScheme(signer)), vet402Check);
const res = await wrapFetchWithPayment(fetch, client)(url);
console.log(`HTTP ${res.status}`);
console.log(await res.text());
