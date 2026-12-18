export const route = {
  accepts: [
    {
      scheme: "exact",
      network: "eip155:8453",
      payTo: "0x1111111111111111111111111111111111111111",
      amount: "1000",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      extra: { name: "USD Coin", version: "2" },
    },
  ],
};