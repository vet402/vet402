// Loaded with --import into a real server process: one seller, vet402 and the chain are answered inside this process.
// The wallet file can be held back, which stands for a slow start of one call.
import { appendFileSync, existsSync, promises, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import { earlierPaymentWorld, URL_A } from "../../../sdk/test/_earlier-payment-world.mjs";

const dir = homedir();
// Settings come with the import, so this helper adds no environment variable names.
const settings = new URL(import.meta.url).searchParams;
const name = settings.get("name");
const w = Object.assign(earlierPaymentWorld(), { seller: "ok" });
// The USDC units of the wallet, when the test wrote them. "slow" does not answer.
const balanceFile = join(dir, "balance");
globalThis.fetch = async (input, init = {}) => {
  if (existsSync(balanceFile)) w.balance = readFileSync(balanceFile, "utf8");
  if (settings.get("slow") === "1") await wait(5 + Math.random() * 25);
  const paid = String(input) === URL_A ? new Headers(init.headers).get("payment-signature") : null;
  if (paid !== null) {
    w.signs = Number(`${process.pid}${(w.count = (w.count ?? 0) + 1)}`);
    appendFileSync(join(dir, "payments.log"), `${name}\n`);
  }
  return w.fetch(input, init);
};
const { open } = promises;
promises.open = async (path, ...rest) => {
  if (String(path) === process.env.VET402_WALLET_FILE && existsSync(join(dir, `hold-${name}`))) {
    writeFileSync(join(dir, `held-${name}`), "");
    while (existsSync(join(dir, `hold-${name}`))) await wait(2);
  }
  return open(path, ...rest);
};
syncBuiltinESMExports();
