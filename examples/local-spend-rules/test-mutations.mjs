#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));

/** @type {{ id: string; why: string; file: string; edits: { find: string; replace: string }[]; expectFail: string }[]} */
const MUTATIONS = [
  {
    id: "abort",
    why: "blocked reserve no longer aborts payment creation",
    file: "src/hook.ts",
    edits: [
      {
        find: "    if (!reserve.allow) return { abort: true, reason: reserve.reason };",
        replace: "    if (!reserve.allow) return;",
      },
    ],
    expectFail: "max_per_tx blocks before signing",
  },
  {
    id: "perHost",
    why: "per-host cap sees a different host in spend intent",
    file: "src/hook.ts",
    edits: [
      {
        find: "      host: parsed.host,\n      resourceId: parsed.resourceId,\n      recommendation: null,",
        replace:
          '      host: "other.example",\n      resourceId: parsed.resourceId,\n      recommendation: null,',
      },
    ],
    expectFail: "host_max_per_day blocks before signing",
  },
  {
    id: "denyPayTo",
    why: "denyPayTo is not applied to spend intent payTo",
    file: "src/hook.ts",
    edits: [
      {
        find: "      payTo: parsed.payTo,\n      host: parsed.host,",
        replace:
          '      payTo: "0x2222222222222222222222222222222222222222",\n      host: parsed.host,',
      },
    ],
    expectFail: "deny_pay_to blocks before signing",
  },
  {
    id: "maxPerTxUsd",
    why: "ledger sees a tiny amountMicros regardless of the 402 requirement",
    file: "src/hook.ts",
    edits: [{ find: "    amountMicros: parsed.amountMicros,", replace: '    amountMicros: "1000",' }],
    expectFail: "max_per_tx blocks before signing",
  },
  {
    id: "maxPerDayUsd",
    why: "created payments are released so they do not count toward max_per_day",
    file: "src/hook.ts",
    edits: [{ find: "      outcome: CREATED_PAYMENT_OUTCOME,", replace: '      outcome: "released",' }],
    expectFail: "same resource url allows three payments until max_per_day",
  },
  {
    id: "maxCountPerHour",
    why: "created payments are released so they do not count toward hourly count",
    file: "src/hook.ts",
    edits: [{ find: "      outcome: CREATED_PAYMENT_OUTCOME,", replace: '      outcome: "released",' }],
    expectFail: "max_count_per_hour blocks before signing",
  },
  {
    id: "expiresAt",
    why: "reserve uses a far-future clock so expired rules still look fresh",
    file: "src/hook.ts",
    edits: [
      {
        find: "  const nowMs = services.clock();",
        replace: '  const nowMs = new Date("2099-01-01T00:00:00.000Z").getTime();',
      },
    ],
    expectFail: "rules_expired blocks before signing",
  },
  {
    id: "asset",
    why: "unknown USDC asset is accepted",
    file: "src/usdc-payment.ts",
    edits: [
      {
        find: "  if (!isKnownUsdcPayment(network, asset)) {",
        replace: "  if (false && !isKnownUsdcPayment(network, asset)) {",
      },
    ],
    expectFail: "unknown asset blocks before signing",
  },
  {
    id: "fixedReservationKey",
    why: "shared reservation key with pending unknown blocks repeat url",
    file: "src/hook.ts",
    edits: [
      {
        find: '  return randomBytes(32).toString("hex");',
        replace: '  return "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";',
      },
      { find: "      outcome: CREATED_PAYMENT_OUTCOME,", replace: '      outcome: "unknown",' },
    ],
    expectFail: "same resource url allows three payments until max_per_day",
  },
  {
    id: "failureRelease",
    why: "scheme failure does not release the reservation",
    file: "src/hook.ts",
    edits: [
      {
        find: '    await services.ledger.finishPayment({ nowMs: services.clock(), rowId, outcome: "released" });',
        replace: "    void rowId;",
      },
    ],
    expectFail: "payment creation failure releases the reservation",
  },
];

async function runTests() {
  return new Promise((resolve, reject) => {
    const child = spawn("npm", ["test"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

function testOutputShowsFailure(out, testName) {
  return out.includes("✖") && out.includes(testName);
}

async function main() {
  const baseline = await runTests();
  if (baseline.code !== 0) {
    console.error("baseline tests must pass before mutations");
    console.error(baseline.out);
    process.exit(1);
  }

  const survived = [];
  for (const mut of MUTATIONS) {
    const path = join(ROOT, mut.file);
    const original = await readFile(path, "utf8");
    let mutated = original;
    for (const edit of mut.edits) {
      if (!mutated.includes(edit.find)) {
        console.error(`mutation ${mut.id}: find string missing in ${mut.file}`);
        process.exit(1);
      }
      mutated = mutated.replace(edit.find, edit.replace);
    }
    await writeFile(path, mutated);
    try {
      const result = await runTests();
      const failedAsExpected = result.code !== 0 && testOutputShowsFailure(result.out, mut.expectFail);
      if (!failedAsExpected) {
        survived.push({ id: mut.id, why: mut.why, code: result.code, expectFail: mut.expectFail });
      }
    } finally {
      await writeFile(path, original);
    }
  }

  const diffCheck = await runTests();
  if (diffCheck.code !== 0) {
    console.error("tests not green after restoring mutations");
    process.exit(1);
  }

  if (survived.length > 0) {
    console.error("SURVIVED mutations (tests did not catch the break):");
    for (const s of survived) console.error(JSON.stringify(s));
    process.exit(1);
  }
  console.log(`all ${MUTATIONS.length} mutations caught by tests`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});