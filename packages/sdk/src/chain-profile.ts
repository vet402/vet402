/**
 * Payment-chain profiles for `payOrRefuse` and `x402-pay`. (English header for judges. The Japanese
 * block below is the same content in our working language.)
 *
 * One row per chain the EVM rail can pay on. **`base` is the production default and its values are
 * the ones `pay-or-refuse.ts` / `x402-pay.ts` hard-coded before this file existed** — moving them
 * here must not change a single byte of what gets signed on Base mainnet. `base-sepolia` exists so
 * the ETHGlobal Tokyo 2026 demo can pay on testnet; it never attests to the production ledger.
 *
 * Primary sources (eth_call, 2026-09-25):
 *   - Base mainnet USDC 0x8335…2913: name() "USD Coin" / version() "2" (first checked 2026-08-22)
 *   - Base Sepolia USDC 0x036C…CF7e: name() "USDC" / version() "2"; chainId 0x14a34 (84532)
 * Primary source (eth_call, 2026-12-30):
 *   - Celo USDC 0xcebA…118C: name() "USDC" / version() "2"; chainId 0xa4ec (42220)
 *
 * `celo` is here so that records and ledger rows of that chain can be read. It is not a chain to pay on yet:
 * {@link profileFor} is the only door to a payment, and it does not open for a row whose `payable` is false.
 */
/**
 * 支払いチェーンの profile（`payOrRefuse` と `x402-pay` が引く定数表）。
 *
 * EVM のレールが払えるチェーンを1行ずつ。**`base` は本番の既定で、値はこのファイルができる前に
 * `pay-or-refuse.ts` / `x402-pay.ts` に直書きされていたものと同じ**——ここへ移しても、
 * Base メインネットで署名する中身は1バイトも変わってはいけない。`base-sepolia` は
 * ETHGlobal Tokyo 2026 のデモが testnet で払うための行で、本番の台帳へは attest しない。
 *
 * 一次確認（eth_call・2026-09-25）:
 *   - Base メインネット USDC 0x8335…2913: name() "USD Coin" / version() "2"（初回 2026-08-22）
 *   - Base Sepolia USDC 0x036C…CF7e: name() "USDC" / version() "2"・chainId 0x14a34（84532）
 *
 * **このファイルは何も import しない**（`pay-or-refuse.js` の静的グラフに入るので、
 * 支払いモジュールへの静的な辺を作らない・`test/no-static-payment-import.test.mjs`）。
 */

export const CHAIN_PROFILES = {
  base: {
    name: "base",
    /** CAIP-2。 */
    network: "eip155:8453",
    chainId: 8453,
    /** 正規 USDC。EIP-712 の verifyingContract もこれ。 */
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    /** USDC の EIP-712 ドメイン。**売り手からは取らない**（本番 2026-08-22 監査）。 */
    usdcEip712: { name: "USD Coin", version: "2" },
    /** x402 v1 の network スラッグ。 */
    v1Slug: "base",
    /** 決済した tx を本番の台帳（`/payments/x402`）へ attest するか。**試験用の網かどうかは `testnet` を見る**（別の事）。 */
    attest: true,
    /** 試験用の網か。false の網の支払いは、1つの上限に合算し、同じ頼みをほかの網とも突き合わせる。 */
    testnet: false,
    /** この版で支払いに使ってよいか。 */
    payable: true,
    /** ブロック間隔（秒）。logBlocks は遡る上限（ブロック数）で、1 回の eth_getLogs の幅ではない。1 回の幅は両端を含めて 2_000。 */
    blockSeconds: 0.2,
    logBlocks: 90_000,
  },
  "base-sepolia": {
    name: "base-sepolia",
    network: "eip155:84532",
    chainId: 84532,
    asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    usdcEip712: { name: "USDC", version: "2" },
    v1Slug: "base-sepolia",
    /** testnet の支払いは本番の台帳へ入れない。 */
    attest: false,
    testnet: true,
    payable: true,
    /** ブロック間隔（秒）。logBlocks は遡る上限（ブロック数）で、1 回の eth_getLogs の幅ではない。1 回の幅は両端を含めて 2_000。 */
    blockSeconds: 0.2,
    logBlocks: 90_000,
  },
  celo: {
    name: "celo",
    network: "eip155:42220",
    chainId: 42220,
    asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
    usdcEip712: { name: "USDC", version: "2" },
    v1Slug: "celo",
    /** 本番の受け口が Base しか受けない。上限への合算とは関係ない。 */
    attest: false,
    testnet: false,
    payable: false,
    blockSeconds: 1,
    // The public RPC reads 5000 blocks at a time. The head moves while the call is on its way.
    logBlocks: 4_900,
  },
} as const;

/** Every chain in the table, also the ones that are only read. */
export type KnownChainName = keyof typeof CHAIN_PROFILES;
export type ChainProfile = (typeof CHAIN_PROFILES)[KnownChainName];
/** The chains a payment can name. */
export type ChainProfileName = Extract<ChainProfile, { payable: true }>["name"];

/**
 * 呼び手の `network` から profile を引く。**省略は `"base"`**（今までの挙動）。
 * 知らない値は黙って既定へ落とさず throw する——`"base-sepoila"` の打ち間違いが本番 Base で
 * 払う呼び出しに化けるのが、ここで起き得る最悪の事故だから。
 */
export function profileFor(network: unknown): ChainProfile {
  if (network === undefined) return CHAIN_PROFILES.base;
  if (network === "base" || network === "base-sepolia") return CHAIN_PROFILES[network];
  throw new Error(
    `invalid_network: network must be "base" (default) or "base-sepolia", got ${JSON.stringify(network)}`,
  );
}

/**
 * A chain with real money that is not Base. A payment there needs its ledger row and a journal on disk before the
 * wallet is asked, and its order of writing differs from Base (`payment-guard.ts`).
 */
export function isMainnetBesidesBase(profile: ChainProfile): boolean {
  return !profile.testnet && profile.name !== "base";
}

/** CAIP-2 の network から profile を引く（知らなければ null）。記録を読む時と、v1 のスラッグを書く時に使う。**払ってよいかは言わない。** */
export function profileForCaip2(caip2: string): ChainProfile | null {
  return Object.values(CHAIN_PROFILES).find((p) => p.network === caip2) ?? null;
}
