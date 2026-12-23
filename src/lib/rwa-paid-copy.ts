// ============================================================
// 有料の RWA（USDG・Robinhood Chain）の払い方の文とコード。公式クライアントに要る設定と、Permit2 の承認。
// 入口: rwaUsdgClientNote・rwaUsdgClientSnippet・rwaUsdgApproveSnippet。
// 呼び手: /docs/api。tests/pay-snippets-1223.test.ts がこのコードをそのまま動かし、docs/openapi.yaml と同じ文かも見る。
// ============================================================
import { RWA_PUBLIC_RPC_URL } from "../../packages/rwa/config";
import { PERMIT2, PRICE_ATOMIC, USDG, X402_NETWORK } from "../../packages/rwa/x402";

/** 承認の額。1 回 0.01 USDG を 100 回分（上限なしの承認は勧めない）。 */
const APPROVE_ATOMIC = "1_000_000";

export function rwaUsdgClientNote(): string {
  return `Two steps before the first payment in USDG. First, send one approve transaction to the USDG contract with spender ${PERMIT2} (Permit2). It needs a little ETH on Robinhood Chain for gas. An allowance of 1 USDG covers 100 calls. Second, add USDG to spendControls.allowedAssets, because the x402Client in @x402/core (used by @x402/fetch) signs only for the assets in its own default list until another asset is added.`;
}

export function rwaUsdgApproveSnippet(): string {
  return [
    `import { createWalletClient, erc20Abi, http } from "viem";`,
    ``,
    `const wallet = createWalletClient({ account, transport: http("${RWA_PUBLIC_RPC_URL}") });`,
    `const hash = await wallet.writeContract({`,
    `  chain: null,`,
    `  address: "${USDG}", // USDG`,
    `  abi: erc20Abi,`,
    `  functionName: "approve",`,
    `  args: ["${PERMIT2}", ${APPROVE_ATOMIC}n], // Permit2, 1 USDG`,
    `});`,
  ].join("\n");
}

export function rwaUsdgClientSnippet(): string {
  return [
    `import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";`,
    `import { ExactEvmScheme } from "@x402/evm/exact/client";`,
    ``,
    `const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {`,
    `  schemes: [{ network: "${X402_NETWORK}", client: new ExactEvmScheme(account) }],`,
    `  spendControls: {`,
    `    allowedAssets: [{ network: "${X402_NETWORK}", asset: "${USDG}", maxAmountPerPayment: "${PRICE_ATOMIC}" }],`,
    `  },`,
    `});`,
    ``,
    `const res = await fetchWithPayment("https://vet402.com/api/v1/rwa/paid/facts/0xE9B08727131E34010b34006c660D4c1B436EC25f");`,
  ].join("\n");
}
