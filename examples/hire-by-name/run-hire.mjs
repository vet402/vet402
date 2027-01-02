// An agent hires another one by name, and that one hires more inside the same limit. Who gets paid is fixed before, and read
// again right before signing. One ledger on disk holds the limit. Nothing is sent: the signature stays in the folder.
//
//   npm ci --prefix packages/sdk
//   npm run build --prefix packages/sdk
//   node examples/hire-by-name/run-hire.mjs
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remainingUnder } from "../../packages/sdk/dist/hire-by-name/nested-ledger.js";
import { beforeSigning, openSubcontract } from "../../packages/sdk/dist/hire-by-name/open-subcontract.js";
import { applyOp } from "../../packages/sdk/dist/hire-by-name/store.js";
import { ledgerFileStore } from "../../packages/sdk/dist/hire-by-name/store-file.js";

// viem comes with the SDK in this repository, so nothing else has to be installed.
const fromSdk = createRequire(new URL("../../packages/sdk/package.json", import.meta.url));
const { verifyMessage } = fromSdk("viem");
const { privateKeyToAccount } = fromSdk("viem/accounts");

const say = (step, more = {}) => console.log(JSON.stringify({ step, ...more }));
const { HIRE_BY_NAME_DIR: givenDir, HIRE_BY_NAME_KILL: killAt } = process.env;
/** For the test: the process ends here, as in a power cut. */
const powerCut = (at) => { if (killAt === at) process.kill(process.pid, "SIGKILL"); };

const dir = givenDir ?? mkdtempSync(join(tmpdir(), "hire-by-name-"));
process.on("exit", () => { if (!givenDir) rmSync(dir, { recursive: true, force: true }); });
const hiresFile = join(dir, "hires.json");
const signatureFile = join(dir, "signature.json");
/** A file is there whole or not at all. */
const put = (file, value) => { writeFileSync(`${file}.tmp`, JSON.stringify(value), { flush: true }); renameSync(`${file}.tmp`, file); };
/** Null when the file is missing or cannot be read. */
const read = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };

// A public test key of anvil.
const AGENT = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const MANDATE = "forecast-mandate";
const CAP = 1_000_000n;
const store = ledgerFileStore({ folder: join(dir, "ledger"), mandateId: MANDATE });
// A real caller reads both of these again for every step.
const facts = () => ({ now_ms: Date.now(), revocation: "active" });

/** What the seller answers now. `registered` is what was on file for the same name. */
const offer = (host, payTo) => ({ canonical_id: `host:${host}`, url: `https://${host}/v1`, network: "eip155:84532", asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", pay_to: payTo });
const WEATHER = offer("weather.example.com", `0x${"a1".repeat(20)}`);
const RADAR = offer("radar.example.com", `0x${"b2".repeat(20)}`);
const MAPS = offer("maps.example.com", `0x${"c3".repeat(20)}`);
const ALERTS = offer("alerts.example.com", `0x${"d4".repeat(20)}`);

const hire = async (by, parent, request_id, amount_atomic, seller) => {
  const r = await openSubcontract({ store, parent, request_id, amount_atomic, name: seller.canonical_id, seen: { registered: [seller], live: seller } }, facts());
  say("hire", { by, name: seller.canonical_id, amount_atomic, ...(r.ok ? { ok: true, pay_to: r.binding.pay_to } : r) });
  return r.ok ? { parent, request_id, hold_id: r.hold_id, binding: r.binding } : null;
};

// ---- The agent hires, and the hired one hires more ----

if (!existsSync(hiresFile)) {
  const created = await store.compareAndSwap(0, { v: 1, rev: 1, root: { mandate_id: MANDATE, cap_atomic: String(CAP), expires_at_ms: Date.now() + 86_400_000 }, holds: {} });
  if (!created) throw new Error("This folder holds a run that stopped before its hires were written, or one that is still going. Start in a new folder.");
  say("limit", { cap_atomic: String(CAP) });
  const weather = await hire("agent", "root", "weather", "400000", WEATHER);
  const radar = await hire("weather", weather.hold_id, "radar", "300000", RADAR);
  await hire("weather", weather.hold_id, "maps", "200000", MAPS);
  const alerts = await hire("weather", weather.hold_id, "alerts", "100000", ALERTS);
  // Another address is asked for now than the one that was fixed.
  const changed = await beforeSigning({ store, ...alerts, live: { ...ALERTS, pay_to: `0x${"e5".repeat(20)}` } }, facts());
  say("before_signing", { name: ALERTS.canonical_id, ...changed });
  put(hiresFile, { weather, radar });
} else say("resumed");
const { weather, radar } = read(hiresFile) ?? {};
if (!weather || !radar) throw new Error("hires.json cannot be read. Start in a new folder.");
const messageFor = (amount) => JSON.stringify(["example only", radar.hold_id, radar.binding.pay_to, amount]);

// ---- One signature for the one that is left ----

powerCut("before the signature is allowed");
const ready = await beforeSigning({ store, ...radar, live: RADAR }, facts());
if (ready.ok) {
  say("before_signing", { name: RADAR.canonical_id, ok: true, pay_to: ready.binding.pay_to, amount_atomic: ready.amount_atomic });
  const signature = await AGENT.signMessage({ message: messageFor(ready.amount_atomic) });
  powerCut("signed, and nothing written");
  put(signatureFile, signature);
  say("signed", { signatures: 1, sent: false });
  powerCut("signature written");
}
// It was allowed once before. Without the agent's signature on file nobody knows whether it was signed, so it is not signed again.
const before = (await store.read()).holds[radar.hold_id];
if (before.state === "signing") {
  const signature = read(signatureFile);
  const signed = signature !== null && await verifyMessage({ address: AGENT.address, message: messageFor(before.amount_atomic), signature }).catch(() => false);
  const op = { kind: signed ? "commit" : "settle_unknown", hold_id: radar.hold_id };
  say(op.kind, { ok: (await applyOp(store, op, facts())).ok });
}

// ---- What the ledger says ----

const end = await store.read();
const { state, amount_atomic } = end.holds[radar.hold_id];
const left = { root: remainingUnder(end, "root"), weather: remainingUnder(end, weather.hold_id) };
const match = left.root === CAP - 400_000n && left.weather === 400_000n - BigInt(amount_atomic);
say("ledger", { left_of_the_limit: String(left.root), left_of_the_hired_one: String(left.weather), radar: state, match });
process.exit(!match ? 1 : state === "committed" ? 0 : state === "unknown" ? 3 : 1);
