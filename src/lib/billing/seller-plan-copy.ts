// ============================================================
// 売り手枠の払い方の文（公式クライアントの 1 ドル上限の外し方）。Pro の pro-usdc-copy.ts と同じ形で、額は段の定数から作る。
// 入口: sellerPlanClientCapSetting・sellerPlanClientCapNote・sellerPlanClientCapSnippet。
// 呼び手: 402 の説明（seller-plan-core）・/docs/api・/sellers/plan。
// ============================================================
import { SELLER_PLAN_TIERS } from "./seller-plan-tiers";

const DOLLARS = SELLER_PLAN_TIERS.map((tier) => `$${BigInt(tier.amountAtomic) / 1_000_000n}`);

/** spendControls の 1 行。額は 402 が示した段のドル（29・99・299）。 */
export function sellerPlanClientCapSetting(dollars: string = DOLLARS[0]!): string {
  return `spendControls: { maxAmountPerPayment: "${dollars}" }`;
}

export function sellerPlanClientCapNote(): string {
  return `The x402Client in @x402/core (used by @x402/fetch) refuses to sign a payment above $1 by default. Set the cap in the client config to the price in the 402, which is ${DOLLARS.slice(0, -1).join(", ")} or ${DOLLARS.at(-1)}. For the ${DOLLARS[0]} tier: ${sellerPlanClientCapSetting()}.`;
}

/** そのまま動くコード。tests/pay-snippets-1223.test.ts がこの設定で署名まで作る。 */
export function sellerPlanClientCapSnippet(): string {
  return [
    `import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";`,
    `import { ExactEvmScheme } from "@x402/evm/exact/client";`,
    ``,
    `// ${DOLLARS.join(", ")}: use the price in the 402 of your host.`,
    `const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {`,
    `  schemes: [{ network: "eip155:8453", client: new ExactEvmScheme(account) }],`,
    `  ${sellerPlanClientCapSetting()},`,
    `});`,
    ``,
    `const res = await fetchWithPayment("https://vet402.com/api/v1/billing/seller-plan?host=api.example.com", { method: "POST" });`,
  ].join("\n");
}
