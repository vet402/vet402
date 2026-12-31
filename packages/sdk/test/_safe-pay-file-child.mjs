import { writeFileSync } from "node:fs";
import { safePay, createFilePaymentJournal } from "../dist/index.js";
import { world, payToOf } from "./_safe-pay-harness.mjs";

const args = JSON.parse(process.argv[2]);

const A = args.URL_A;
const B = args.URL_B;
const H = args.HASH ?? "f".repeat(64);
const allow = (i, over = {}) => ({ verdict: "ALLOW", amount: "10000", payTo: payToOf(i), hash: H, ...over });
const blockWith = (alts) => ({ verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: H, alternatives: alts });
const signal = args.SIGNAL_FILE;
const baseJournal = createFilePaymentJournal(args.JOURNAL_DIR);
let puts = 0;
const journal =
  args.KILL_AFTER_FIRST_PUT === "1" || args.FAIL_FIRST_PUT === "1"
    ? {
        ...baseJournal,
        ...Object.fromEntries(["put", "create"].map((write) => [write, async (...input) => {
          puts += 1;
          if (args.FAIL_FIRST_PUT === "1" && puts === 1) throw new Error("disk full");
          const written = await baseJournal[write](...input);
          if (args.KILL_AFTER_FIRST_PUT === "1" && puts === 1) process.kill(process.pid, "SIGKILL");
          return written;
        }])),
      }
    : baseJournal;
let signed = 0;
const base = world({
  [A]: blockWith([{ url: B, hash: H }]),
  [B]: allow(1, { paid: "fail500" }),
});
const signer = {
  address: base.signer.address,
  signTypedData: async (t) => {
    const signature = await base.signer.signTypedData(t);
    signed += 1;
    if (signal) writeFileSync(signal, String(signed));
    if (signed === 1 && args.KILL_AFTER_SIGN === "1") process.kill(process.pid, "SIGKILL");
    return signature;
  },
};
await safePay(A, undefined, {
  account: signer,
  fetch: base.fetchImpl,
  paymentJournal: journal,
  rpcUrl: args.RPC_URL ?? "https://rpc.example/base",
  chainCheckMs: 0,
});