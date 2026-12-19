/** batchBudgetMs: 0 の売り手再試験シーン。origin/main は購入デッドライン判定で即 return し、依頼レーンには入らない。 */
export const BUDGET_ZERO_SELLER_RETEST_SCENE_NOW_MS = 1_735_689_600_000;

export const BUDGET_ZERO_SELLER_RETEST_CATALOG_ENTRY = {
  id: "char-seller-retest-skip",
  requestedOn: "2026-10-30",
  sellerDomain: "char-skip.example",
  url: "https://char-skip.example/retest",
  method: "GET",
  network: "eip155:8453",
  expiresOn: "2027-01-01",
  amountUnits: "3000",
} as const;

export type BudgetZeroSellerRetestFetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export function budgetZeroSellerRetestPayTo(payToFor: (n: number) => string): string {
  return payToFor(4);
}

export function budgetZeroSellerRetestRunOptions(input: {
  now: () => number;
  getPayerUsdcBalance: () => Promise<bigint>;
  payTo: string;
  fetchImpl: BudgetZeroSellerRetestFetchImpl;
}) {
  return {
    now: input.now,
    getPayerUsdcBalance: input.getPayerUsdcBalance,
    timeoutMs: 30_000,
    limit: 1,
    batchBudgetMs: 0,
    sellerRetestCatalog: [
      {
        ...BUDGET_ZERO_SELLER_RETEST_CATALOG_ENTRY,
        payTo: input.payTo,
      },
    ],
    fetchImpl: input.fetchImpl,
  };
}