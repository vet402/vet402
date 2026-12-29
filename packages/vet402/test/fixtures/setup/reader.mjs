// Stand-in for @vet402/sdk/wallet, which reads the wallet. The part that makes the wallet is the real one.
import { join } from "node:path";

export const walletPaths = (home) => {
  const root = join(home, ".vet402");
  const dir = join(root, "wallet");
  return { dir, keyFile: join(dir, "base.key"), wordsFile: join(dir, "words"), infoFile: join(dir, "wallet.json"), rulesFile: join(root, "spend-rules.json"), spendDir: join(root, "spend") };
};

export const readWalletStatus = async ({ keyFile, rulesPath, spendDir, rpcUrl }) => ({
  address: `0x${"a".repeat(40)}`,
  rails: [{ network: "eip155:8453", asset: "USDC", address: `0x${"a".repeat(40)}`, balance: rpcUrl === "bad" ? null : "3.42", balance_error: rpcUrl === "bad" ? "rpc_unreadable" : null }],
  limits: { per_payment_usd: "0.50", per_24h_usd: "2.00" },
  used_24h_usd: "0.00",
  can_spend_usd: "2.00",
  unconfirmed: null,
  problems: [],
  notes: [keyFile, rulesPath, spendDir],
});
export const formatWalletStatus = (s) => `Balance     ${s.rails[0].balance} USDC`;
