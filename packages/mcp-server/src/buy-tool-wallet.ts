import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PAYER_KEY_ENV, WALLET_FILE_ENV } from "./payer.js";
import { SPEND_TEST_HOME_ENV } from "./spend-ledger-env.js";

function sameInode(a: string, b: string): boolean {
  try {
    const [x, y] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })];
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

function vet402Root(env: Record<string, string | undefined>): string {
  const testRoot = env[SPEND_TEST_HOME_ENV]?.trim() ?? "";
  if (testRoot !== "") return testRoot;
  const home = env.HOME?.trim() ?? "";
  if (home !== "") return join(home, ".vet402");
  return join(homedir(), ".vet402");
}

export function protectConfigPath(env: Record<string, string | undefined>): string {
  return join(vet402Root(env), "protect", "config.json");
}

/** Whether this server's wallet is the wallet Protect pays from. False when it cannot be told without reading key bytes. */
export function sameWalletAsProtect(env: Record<string, string | undefined>): boolean {
  const walletFile = env[WALLET_FILE_ENV]?.trim() ?? "";
  if (walletFile === "") {
    if ((env[PAYER_KEY_ENV]?.trim() ?? "") !== "") return false;
    return false;
  }
  try {
    const config = JSON.parse(readFileSync(protectConfigPath(env), "utf8")) as { payerKeyFile?: unknown };
    const payerKey = config.payerKeyFile;
    if (typeof payerKey !== "string" || payerKey.trim() !== payerKey || payerKey === "") return false;
    return sameInode(walletFile, payerKey);
  } catch {
    return false;
  }
}