// One MCP server process as far as money goes: runs the steps it is given and prints one JSON line. The seller, vet402
// and the chain answer inside this process. The wallet writes one line per signature, and nothing merges two lines.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { earlierPaymentWorld } from "../../../sdk/test/_earlier-payment-world.mjs";
import { barrier } from "./buy-barrier.mjs";

const { dir, steps, env = {}, protectCallTimeoutMs, protect = true } = JSON.parse(process.argv[2]);
const at = (name) => join(dir, name);
const w = Object.assign(earlierPaymentWorld(), { seller: "ok" });
const fake = () => (existsSync(at("fake.json")) ? JSON.parse(readFileSync(at("fake.json"), "utf8")) : {});
const fetchHere = async (input, init) => {
  await barrier(dir);
  const f = fake();
  w.verdicts = f.verdict === undefined ? {} : { "": f.verdict, "eip155:8453": f.verdict };
  w.chain = f.chain ?? "broken";
  const paid = new Headers(init?.headers).get("payment-signature") !== null;
  if (paid && f.killAfterDirectSign) process.kill(process.pid, "SIGKILL");
  return w.fetch(input, init);
};
// The verdict is read with the fetch of the process.
globalThis.fetch = fetchHere;
const signer = {
  address: w.account.address,
  signTypedData: async (typed) => {
    if (typed.primaryType === "TransferWithAuthorization") appendFileSync(at("signatures.log"), "direct\n");
    return w.account.signTypedData(typed);
  },
};

const serverEnv = {
  HOME: dir, PATH: process.env["PATH"], VET402_BUY_ENTRY: "on", VET402_WALLET_FILE: at("wallet.key"), VET402_SPEND_DIR: at("spend"),
  VET402_SPEND_RULES: "off", VOUCH_SESSION_MAX_USD: "50", ...env,
};
const { runBuyTool, takeUndeliveredBuyAnswer } = await import("../../dist/buy-tool.js");
const { runSafePayTool } = await import("../../dist/safe-pay-tool.js");
const { runFindAndPayTool } = await import("../../dist/find-and-pay-tool.js");
const { sessionSpentTotal } = await import("../../dist/policy-env.js");
const { getSpendLedgerSetup, paymentCallStart } = await import("../../dist/spend-ledger-env.js");
const spendSetup = await getSpendLedgerSetup(serverEnv);
const entry = new URL("./protect-model/main.mjs", import.meta.url).pathname;

const tools = {
  buy: (input) => runBuyTool(input, {
    env: serverEnv, signer, fetch: fetchHere, spendSetup, protectCallTimeoutMs,
    ...(protect ? { protect: { entry, version: "9.9.9", configFile: at(".vet402/protect/config.json") } } : {}),
  }),
  safe_pay: async (input) => {
    const { callStart } = await paymentCallStart(spendSetup);
    return runSafePayTool({ ...input, fallback: "off" }, { env: serverEnv, signer, fetch: fetchHere, spendLedger: spendSetup.ledger, callStart });
  },
  find_and_pay: async (input) => {
    const { callStart } = await paymentCallStart(spendSetup);
    return runFindAndPayTool(input, { env: serverEnv, signer, fetch: fetchHere, spendLedger: spendSetup.ledger, spendSetup, callStart });
  },
  undelivered: async ({ off, ...input }) => takeUndeliveredBuyAnswer(input, off ? { ...serverEnv, VET402_BUY_ENTRY: "off" } : serverEnv),
  wait: (input) => wait(input.ms),
  /** Lets a held `protect_pay` answer, and goes on when that late answer is in this process. */
  late: async () => {
    writeFileSync(at("go-pay"), "");
    for (const end = Date.now() + 20_000; !existsSync(at("late-answer"));) {
      if (Date.now() > end) throw new Error("the late answer of protect_pay did not arrive in 20 seconds");
      await wait(3);
    }
  },
  write: async ({ file, text }) => writeFileSync(at(file), text),
};
const run = ([tool, input]) => tools[tool](input).then((out) => ({ out: out ?? null }), (e) => ({ error: String(e?.message ?? e) }));
const results = [];
for (const step of steps) {
  // A step inside a list runs together with the others in it.
  results.push(Array.isArray(step[0]) ? await Promise.all(step.map(run)) : await run(step));
  results.at(-1).session = sessionSpentTotal();
}
process.stdout.write(`${JSON.stringify(results.map((r) => (Array.isArray(r) ? { all: [...r], session: r.session } : r)))}\n`, () => process.exit(0));
