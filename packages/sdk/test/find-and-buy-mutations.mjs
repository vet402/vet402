#!/usr/bin/env node
/**
 * §10 find-and-buy mutation kills (one site at a time).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { run, RUN_TIMEOUT_MS } from "../test-mutations-runner.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const testFile = join(root, "test/find-and-buy.test.mjs");

const MUTATIONS = [
  {
    id: "quoted-accept-gate",
    file: "src/pay-or-refuse.ts",
    find: "  if (input.quotedAccept) {",
    replace: "  if (false && input.quotedAccept) {",
    tests: ["E quote bound", "F payTo change"],
  },
  {
    id: "delivered-job-block",
    file: "src/spend-ledger.ts",
    find: "    if (block !== null) {",
    replace: "    if (false && block !== null) {",
    tests: ["A2 same job after delivered"],
  },
  {
    id: "job-keys-empty",
    file: "src/find-and-buy.ts",
    find: "    jobKeys: [jobKey],",
    replace: "    jobKeys: [],",
    tests: ["B two processes same job"],
  },
  {
    id: "mark-consumed-skip-write",
    file: "src/file-find-buy-quote-store.ts",
    find: "      if (quote !== null) await this.write({ ...quote, consumed: true });",
    replace: "      void quoteId;",
    tests: ["J same quote_id second buy"],
  },
  {
    id: "ledger-required",
    file: "src/find-and-buy.ts",
    find: "  if (!options.spendLedger) {",
    replace: "  if (false && !options.spendLedger) {",
    tests: ["C buy without ledger"],
  },
  {
    id: "stop-after-sign",
    file: "src/find-and-buy.ts",
    find: "      const settled = finishPay(result, signed, false);\n      if (signed || signingStartedButPayUnconfirmed(paymentSigningStarted, result, signed)) {\n        finishPay(result, signed, true);\n        return settled;\n      }\n      if (\n        result.status === \"no_payment_required\"\n        || result.status === \"authorization_pending\"\n        || result.status === \"already_paid\"\n      ) {\n        finishPay(result, signed, true);\n        return settled;\n      }\n      const ledgerCheck = await jobLedgerReservationCheck(options.spendDir, jobKey);\n      if (ledgerCheck === \"unreadable\") {\n        if (paymentSigningStarted) {\n          const unreadableResult = {\n            ...result,\n            reasonCodes: result.reasonCodes.includes(\"spend_ledger_unreadable\")\n              ? result.reasonCodes\n              : [...result.reasonCodes, \"spend_ledger_unreadable\"],\n          };\n          return finishPay(unreadableResult, signed, true);\n        }\n        releaseSession(0n);\n        return refuseBuy([\"spend_ledger_unreadable\"], quoteBound);\n      }\n      const ledgerReserved = ledgerCheck === \"pending\";\n      if (!shouldTryNextFindBuyCandidate(result, quoteBound, ledgerReserved, paymentSigningStarted)) {\n        finishPay(result, signed, true);\n        return settled;\n      }",
    replace: "      const settled = finishPay(result, signed, false);\n      if (false && (signed || signingStartedButPayUnconfirmed(paymentSigningStarted, result, signed))) {\n        finishPay(result, signed, true);\n        return settled;\n      }\n      if (\n        result.status === \"no_payment_required\"\n        || result.status === \"authorization_pending\"\n        || result.status === \"already_paid\"\n      ) {\n        finishPay(result, signed, true);\n        return settled;\n      }\n      const ledgerCheck = await jobLedgerReservationCheck(options.spendDir, jobKey);\n      if (ledgerCheck === \"unreadable\") {\n        if (paymentSigningStarted) {\n          const unreadableResult = {\n            ...result,\n            reasonCodes: result.reasonCodes.includes(\"spend_ledger_unreadable\")\n              ? result.reasonCodes\n              : [...result.reasonCodes, \"spend_ledger_unreadable\"],\n          };\n          return finishPay(unreadableResult, signed, true);\n        }\n        releaseSession(0n);\n        return refuseBuy([\"spend_ledger_unreadable\"], quoteBound);\n      }\n      const ledgerReserved = ledgerCheck === \"pending\";\n      if (false && !shouldTryNextFindBuyCandidate(result, quoteBound, ledgerReserved, paymentSigningStarted)) {\n        finishPay(result, signed, true);\n        return settled;\n      }",
    tests: ["I first seller truncates"],
  },
  {
    id: "quote-calls-safepay",
    file: "src/find-and-buy.ts",
    find: "    const probe = await probeSellerQuote402(url, fetchFn, checkTimeoutMs);",
    replace: "    await safePay(url, undefined, { account: options.account, maxUsd: 1, fetch: fetchFn });\n    const probe = await probeSellerQuote402(url, fetchFn, checkTimeoutMs);",
    tests: ["D quote: no signTypedData"],
  },
  {
    id: "min-clamp-ceiling",
    file: "src/find-buy-ceiling.ts",
    find: "      effective: Math.min(requested, ceiling),",
    replace: "      effective: Math.max(requested, ceiling),",
    tests: ["resolveMaxPerTxUsd clamps input"],
  },
  {
    id: "min-quote-cap",
    file: "src/find-and-buy.ts",
    find: "    if (quoteCap < maxMicros) maxMicros = quoteCap;",
    replace: "    if (false && quoteCap < maxMicros) maxMicros = quoteCap;",
    tests: ["H maxUsd above quote: a dearer 402"],
  },
  {
    id: "signing-started-stop",
    file: "src/find-and-buy.ts",
    find: "  if (paymentSigningStarted) return false;",
    replace: "  if (false && paymentSigningStarted) return false;",
    tests: ["mid2 shouldTryNext false when payment signing started"],
  },
  {
    id: "quoted-accept-omit",
    file: "src/find-and-buy.ts",
    find: "        quotedAccept: acceptForPay,",
    replace: "",
    tests: ["E quote bound", "F payTo change"],
  },
  {
    id: "findbuy-on-pay",
    file: "src/find-and-buy.ts",
    find: "    findBuy,",
    replace: "",
    tests: ["A2 same job after delivered"],
  },
  {
    id: "session-hold-across-fallback",
    file: "src/find-and-buy.ts",
    find: "      const settled = finishPay(result, signed, false);",
    replace: "      const settled = finishPay(result, signed, true);",
    tests: ["high1 session reserve held across unsigned seller fallback"],
  },
  {
    id: "quote-exceeded-before-ceiling",
    file: "src/pay.ts",
    find: `  if (quoted !== undefined) {
    const offerMicros = readOfferMicros(first.headers.get("payment-required"), network);
    if (offerMicros !== null && offerMicros > BigInt(quoted.maxAmountMicros)) {
      return await refusedEarly("quote_exceeded");
    }
  }
  if (offer.amountUsd > maxUsd) return await refusedEarly("price_above_ceiling");`,
    replace: `  if (offer.amountUsd > maxUsd) return await refusedEarly("price_above_ceiling");
  if (quoted !== undefined) {
    const offerMicros = readOfferMicros(first.headers.get("payment-required"), network);
    if (offerMicros !== null && offerMicros > BigInt(quoted.maxAmountMicros)) {
      return await refusedEarly("quote_exceeded");
    }
  }`,
    tests: ["g2 pay dearer first 402 with quotedAccept"],
  },
  {
    id: "signing-ambiguous-settle",
    file: "src/find-and-buy.ts",
    find: "  if (ambiguous) {",
    replace: "  if (false && ambiguous) {",
    tests: [
      "g2 signing started safePay authorization_pending => may_have_paid keeps session",
      "i1 signing started, no signed attempt, zero spend: every payment state keeps the session budget",
    ],
  },
  {
    id: "signed-spend-micros-unknown-hold",
    file: "src/find-and-buy.ts",
    find: "    if (signingStartedUnmeasured || (signed && signedSpendMicrosUnknown(result))) {",
    replace: "    if (signingStartedUnmeasured || (false && signed && signedSpendMicrosUnknown(result))) {",
    tests: ["g2 signed spend micros unknown holds session"],
  },
  {
    id: "signing-started-unmeasured-hold",
    file: "src/find-and-buy.ts",
    find: "    const signingStartedUnmeasured = paymentSigningStarted && spentMicrosFromPay(result) === 0n;",
    replace: "    const signingStartedUnmeasured = false && paymentSigningStarted && spentMicrosFromPay(result) === 0n;",
    tests: ["i1 signing started, no signed attempt, zero spend: every payment state keeps the session budget"],
  },
];

async function runTests(nameFilter) {
  const args = ["--test", `--test-name-pattern=${nameFilter}`, "test/find-and-buy.test.mjs"];
  const { code, out, timedOut } = await run(process.execPath, args, { cwd: root, timeoutMs: RUN_TIMEOUT_MS });
  return { code, out, timedOut };
}

function read(path) {
  return readFileSync(join(root, path), "utf8");
}

function write(path, text) {
  writeFileSync(join(root, path), text, "utf8");
}

async function main() {
  const backups = new Map();
  const rows = [];
  for (const m of MUTATIONS) {
    const path = m.file;
    if (!backups.has(path)) backups.set(path, read(path));
    const src = read(path);
    if (!src.includes(m.find)) {
      rows.push({ id: m.id, kill: "STALE", detail: `find missing in ${path}` });
      continue;
    }
    write(path, src.replace(m.find, m.replace));
    await run("npm", ["run", "build"], { cwd: root, timeoutMs: 120_000 });
    let killed = true;
    for (const t of m.tests) {
      const r = await runTests(t);
      if (r.timedOut || r.code === 124) {
        rows.push({ id: m.id, kill: "TIMEOUT", detail: t });
        killed = false;
        break;
      }
      if (r.code === 0) {
        killed = false;
      }
    }
    rows.push({ id: m.id, kill: killed ? "KILL" : "SURVIVED", detail: m.tests.join(", ") });
    write(path, backups.get(path));
  }
  await run("npm", ["run", "build"], { cwd: root, timeoutMs: 120_000 });
  console.log("| mutation | result | tests |");
  console.log("|---|---|---|");
  for (const row of rows) {
    console.log(`| ${row.id} | ${row.kill} | ${row.detail} |`);
  }
  if (rows.some((r) => r.kill === "SURVIVED" || r.kill === "STALE")) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});