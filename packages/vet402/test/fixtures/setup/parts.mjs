// Stand-ins for the parts that make and read the wallet. The key and the words are random and exist only in the test's home.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const walletPaths = (home) => {
  const root = join(home, ".vet402");
  const dir = join(root, "wallet");
  return { dir, keyFile: join(dir, "base.key"), wordsFile: join(dir, "words"), infoFile: join(dir, "wallet.json"), rulesFile: join(root, "spend-rules.json"), spendDir: join(root, "spend") };
};

export async function createWallet(home) {
  const p = walletPaths(home);
  const kept = () => ({ status: "kept", address: JSON.parse(readFileSync(p.infoFile, "utf8")).address });
  if (existsSync(p.dir)) return kept();
  const tmp = `${p.dir}.${randomBytes(4).toString("hex")}`;
  mkdirSync(tmp, { mode: 0o700 });
  const address = `0x${randomBytes(20).toString("hex")}`;
  const put = (name, text) => writeFileSync(join(tmp, name), text, { mode: 0o600 });
  put("base.key", `0x${randomBytes(32).toString("hex")}\n`);
  put("words", `${Array.from({ length: 12 }, () => randomBytes(3).toString("hex")).join(" ")}\n`);
  put("wallet.json", JSON.stringify({ version: 1, address, createdAt: new Date().toISOString(), origin: "generated" }));
  try {
    renameSync(tmp, p.dir);
  } catch {
    rmSync(tmp, { recursive: true });
    return kept();
  }
  return { status: "created", address };
}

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
export const walletBackup = async (home, io) => (io.out.write(`backup ${home}\n`), 0);
export const walletRestore = async (home, io) => (io.out.write(`restore ${home}\n`), 0);
