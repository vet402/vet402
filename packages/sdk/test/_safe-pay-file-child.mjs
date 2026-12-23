import { writeFileSync } from "node:fs";
import { safePay, createFilePaymentJournal } from "../dist/index.js";
import { world, payToOf } from "./_safe-pay-harness.mjs";

const A = process.env.URL_A;
const B = process.env.URL_B;
const H = process.env.HASH ?? "f".repeat(64);
const allow = (i, over = {}) => ({ verdict: "ALLOW", amount: "10000", payTo: payToOf(i), hash: H, ...over });
const blockWith = (alts) => ({ verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: H, alternatives: alts });
const signal = process.env.SIGNAL_FILE;
const journal = createFilePaymentJournal(process.env.JOURNAL_DIR);
let signed = 0;
const base = world({
  [A]: blockWith([{ url: B, hash: H }]),
  [B]: allow(1, { paid: "fail500" }),
});
const signer = {
  address: base.signer.address,
  signTypedData: async (t) => {
    signed += 1;
    if (signal) writeFileSync(signal, String(signed));
    if (signed === 1 && process.env.KILL_AFTER_SIGN === "1") process.kill(process.pid, "SIGKILL");
    return base.signer.signTypedData(t);
  },
};
await safePay(A, undefined, {
  account: signer,
  fetch: base.fetchImpl,
  paymentJournal: journal,
  rpcUrl: process.env.RPC_URL ?? "https://rpc.example/base",
  chainCheckMs: 0,
});