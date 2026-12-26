#!/usr/bin/env node
/**
 * sdk-s1 変異試験（フック・readDeclaredOutput）。1 か所ずつ壊し、関連試験が落ちることを確かめる。
 *
 *   node scripts/test-mutations-sdk-batch.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SDK_ROOT = join(ROOT, "packages/sdk");
const MCP_ROOT = join(ROOT, "packages/mcp-server");
const RUN_TIMEOUT_MS = 300_000;

const MUTATIONS = [
  {
    id: "S01",
    file: "packages/sdk/src/before-payment.ts",
    test: "test/before-payment.test.mjs",
    what: "optionOf から asset を比べない",
    find: "if (!compareNamedField(want.asset, row.asset, true)) return false;",
    replace: "if (/* MUTANT */ false) return false;",
  },
  {
    id: "S02",
    file: "packages/sdk/src/before-payment.ts",
    test: "test/before-payment.test.mjs",
    what: "読めない欄があっても一致させる",
    find: "if (typeof v !== \"string\") return { kind: \"unreadable\" };",
    replace: "if (typeof v !== \"string\") return { kind: \"missing\" }; /* MUTANT */",
  },
  {
    id: "S03",
    file: "packages/sdk/src/before-payment.ts",
    test: "test/before-payment.test.mjs",
    what: "true と null の混在をそのまま通す",
    find: "return rows.every((row) => row.terms_match === true) ? undefined : \"continue\";",
    replace: "return /* MUTANT */ rows.some((row) => row.terms_match === true) ? undefined : \"continue\";",
  },
  {
    id: "S04",
    file: "packages/sdk/src/before-payment.ts",
    test: "test/before-payment.test.mjs",
    what: "presign から ?network= を外す",
    find: ": `${apiBase}/check/presign?${new URLSearchParams({ network: selectedNetwork }).toString()}`;",
    replace: ": /* MUTANT */ `${apiBase}/check/presign`;",
  },
  {
    id: "S05",
    file: "packages/sdk/src/before-payment.ts",
    test: "test/before-payment.test.mjs",
    what: "network_unmatched を通す",
    find: "if (body.network_unmatched === true) {",
    replace: "if (/* MUTANT */ false && body.network_unmatched === true) {",
  },
  {
    id: "S06",
    file: "packages/sdk/src/safe-pay-delivery.ts",
    test: "test/safe-pay-receipt.test.mjs",
    what: "readDeclaredOutput の network 絞りを外す",
    find: "if (netCanon !== null) fits = accepts.filter((a) => rowNetwork(a) === netCanon);",
    replace: "if (/* MUTANT */ false && netCanon !== null) fits = accepts.filter((a) => rowNetwork(a) === netCanon);",
  },
  {
    id: "S07",
    file: "packages/sdk/src/before-payment.ts",
    test: "test/before-payment.test.mjs",
    what: "optionOf の amount 欄を読まない",
    find: "if (amount.kind === \"missing\") amount = readStringField(raw, \"maxAmountRequired\");",
    replace: "if (amount.kind === \"missing\") amount = readStringField(raw, \"amount\"); /* MUTANT */",
  },
  {
    id: "S08",
    what: "知らない網の 400 を onLookupError に流す",
    file: "packages/sdk/src/before-payment.ts",
    find: 'refused.error === "invalid_network"',
    replace: 'refused.error === "never"',
    test: "test/before-payment.test.mjs",
  },
  {
    id: "S09",
    file: "packages/sdk/src/payment-guard.ts",
    test: "test/answer-pending.test.mjs",
    what: "印を付けない",
    find: "const holdAck = ctx.holdUntilAcknowledged === true;",
    replace: "const holdAck = /* MUTANT */ false;",
  },
  {
    id: "S10",
    file: "packages/sdk/src/payment-guard.ts",
    test: "test/answer-pending.test.mjs",
    what: "complete が journal 記録に印を付けない",
    find: "...(holdAck ? { answerPending: true } : { answerPending: false }),",
    replace: "...(holdAck ? { answerPending: false } : { answerPending: false }), /* MUTANT */",
  },
  {
    id: "S11",
    file: "packages/mcp-server/src/payment-answer-ack.ts",
    test: "test/payment-answer-ack.test.mjs",
    what: "取り消しでも印を外す",
    find: "    }\n    return;\n  }\n  if (input.nonce !== null && input.paid) {\n    registerPaymentAck",
    replace:
      "    }\n    try {\n      const sdk = await loadAcknowledgeSdk();\n      if (sdk !== null && input.nonce !== null) {\n        await sdk.acknowledgePayment({ nonce: input.nonce, paymentJournal: input.paymentJournal, spendLedger: input.spendLedger as never });\n      }\n    } catch {}\n    return;\n  }\n  if (input.nonce !== null && input.paid) {\n    registerPaymentAck",
    package: "mcp",
  },
  {
    id: "S12",
    file: "packages/sdk/src/spend-ledger.ts",
    test: "test/spend-ledger.test.mjs",
    what: "台帳の側だけ印を見ない",
    find: "if (collision.state === \"settled\" && collision.delivered === true && collision.answerPending === true && !allowRepeatPayment) {",
    replace:
      "if (collision.state === \"settled\" && collision.delivered === true && /* MUTANT */ false && !allowRepeatPayment) {",
  },
  {
    id: "S13",
    file: "packages/mcp-server/src/payment-answer-ack.ts",
    test: "test/mcp-sdk-imports.test.mjs",
    what: "相対の道で ack を読む",
    find: 'import { loadAcknowledgeSdk } from "./sdk-can-hold.js";',
    replace:
      'async function loadAcknowledgeSdk() {\n  try {\n    return await import("../../sdk/dist/acknowledge-payment.js");\n  } catch {\n    return null;\n  }\n}\n/* MUTANT */ void loadAcknowledgeSdk;',
    package: "mcp",
  },
  {
    id: "S14",
    file: "packages/mcp-server/src/payment-answer-ack.ts",
    test: "test/payment-answer-ack-saved.test.mjs",
    what: "書き込みの失敗で印を外す",
    find: "    await send(message);\n    const rpcId = responseId(message);",
    replace:
      "    try {\n      await send(message);\n    } catch {\n      const rpcId = responseId(message);\n      if (rpcId !== undefined) {\n        const reg = pendingByRequestId.get(idKey(rpcId));\n        if (reg !== undefined) {\n          pendingByRequestId.delete(idKey(rpcId));\n          const sdk = await loadAcknowledgeSdk();\n          if (sdk !== null) await sdk.acknowledgePayment({ nonce: reg.nonce, paymentJournal: reg.paymentJournal, spendLedger: reg.spendLedger as never });\n        }\n      }\n      return;\n    }\n    const rpcId = responseId(message);",
    package: "mcp",
  },
  {
    id: "S15",
    file: "packages/mcp-server/src/sdk-can-hold.ts",
    test: "test/sdk-can-hold.test.mjs",
    what: "0.14.0 でも hold を付ける",
    find: "    cached =\n      typeof sdk.acknowledgePayment === \"function\" && typeof sdk.recordAnswerSavedPath === \"function\";",
    replace: "    cached = /* MUTANT */ true;",
    package: "mcp",
  },
  {
    id: "S16",
    file: "packages/sdk/src/find-and-buy.ts",
    test: "test/answer-pending-buy-find.test.mjs",
    what: "buyFindAndBuy の既定を true に戻す",
    find: "...(options.holdUntilAcknowledged === true ? { holdUntilAcknowledged: true } : {}),",
    replace: "holdUntilAcknowledged: true, /* MUTANT */",
  },
  {
    id: "S18",
    file: "packages/sdk/src/payment-guard.ts",
    test: "test/answer-pending-stdio.test.mjs",
    what: "控えを読む前に待たない",
    find: "  await waitBeforeReadingPaymentStores();\n  const own = memoryKey(ctx);",
    replace: "  /* MUTANT */ const own = memoryKey(ctx);",
    package: "mcp",
  },
  {
    id: "S19",
    file: "packages/mcp-server/src/payment-answer-ack.ts",
    test: "test/payment-answer-ack-saved.test.mjs",
    what: "応答を書く前に印を外す",
    find: "    try {\n      await send(message);\n      if (reg === undefined || key === undefined) return;\n      pendingByRequestId.delete(key);\n      const sdk = await loadAcknowledgeSdk();\n      if (sdk === null) return;\n      try {\n        await sdk.acknowledgePayment({",
    replace:
      "    try {\n      if (reg !== undefined && key !== undefined) {\n        pendingByRequestId.delete(key);\n        const sdkEarly = await loadAcknowledgeSdk();\n        if (sdkEarly !== null) {\n          try {\n            await sdkEarly.acknowledgePayment({ nonce: reg.nonce, paymentJournal: reg.paymentJournal, spendLedger: reg.spendLedger as never });\n          } catch {}\n        }\n      }\n      await send(message);\n      if (reg === undefined || key === undefined) return;\n      pendingByRequestId.delete(key);\n      const sdk = await loadAcknowledgeSdk();\n      if (sdk === null) return;\n      try {\n        await sdk.acknowledgePayment({",
    package: "mcp",
  },
  {
    id: "S20",
    file: "packages/mcp-server/src/payment-answer-ack.ts",
    test: "test/payment-answer-ack-saved.test.mjs",
    what: "短い本文を保存しない",
    find: "  return writeAnswerTextSnapshot(input.answerPreview, dir === undefined ? {} : { dir });",
    replace: "  return /* MUTANT */ null;",
    package: "mcp",
  },
  {
    id: "S21",
    file: "packages/mcp-server/src/payment-answer-ack.ts",
    test: "test/payment-answer-ack-saved.test.mjs",
    what: "abort を受けない",
    find: `  extra.signal.addEventListener(
    "abort",
    () => {
      void onAbort();
    },
    { once: true },
  );`,
    replace: "  /* MUTANT */ void extra.signal;",
    package: "mcp",
  },
  {
    id: "S22",
    file: "packages/sdk/src/session-spend-reserve.ts",
    test: "test/find-buy-ceiling.test.mjs",
    what: "換算できない額を通す",
    find: "      tryReserve() {\n        return false;\n      },\n      release() {},\n    };\n  }\n  let held = 0n;",
    replace:
      "      tryReserve() {\n        return true;\n      },\n      release() {},\n    };\n  }\n  let held = 0n;",
  },
  {
    id: "S23",
    file: "packages/sdk/src/find-buy-ceiling.ts",
    test: "test/find-buy-ceiling.test.mjs",
    what: "while を floor に戻す",
    find: "  while ((m + 1) / USDC_MICRO <= usd) m += 1;\n  while (m > 0 && m / USDC_MICRO > usd) m -= 1;",
    replace: "  /* MUTANT */ void usd;",
  },
  {
    id: "S24",
    file: "packages/sdk/src/terms-match.ts",
    test: "test/verified-terms.test.mjs",
    what: "stellar を戻す",
    find: '  // Stellar USDC is not held to 6 on-chain decimals the way EVM USDC is; comparing a 7-digit 402 to a 6-digit ledger would lie.\n  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp":',
    replace:
      '  "stellar:pubnet": "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",\n  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp":',
  },
  {
    id: "S25",
    file: "packages/sdk/src/safe-pay-delivery.ts",
    test: "test/safe-pay-receipt.test.mjs",
    what: "包みの見分けを外す",
    find: "  return isSchemaEnvelopeOnly(schema) ? null : schema;",
    replace: "  return /* MUTANT */ schema;",
  },
  {
    id: "S26",
    file: "packages/sdk/src/seller-lint.ts",
    test: "test/seller-lint.test.mjs",
    what: "本文の上限を外す",
    find: "maxBytes: SELLER_LINT_BODY_CAP_BYTES,",
    replace: "maxBytes: /* MUTANT */ SELLER_LINT_BODY_CAP_BYTES * 1_000_000,",
  },
  {
    id: "S27",
    file: "packages/python-sdk/src/vet402/spend_guard.py",
    test: "tests/test_spend_guard.py::test_daily_budget_micros_100_payments_of_001",
    what: "Python を float に戻す",
    find: "    while (m + 1) / _USD_MICRO <= usd:\n        m += 1\n    while m > 0 and m / _USD_MICRO > usd:\n        m -= 1",
    replace: "    pass  # MUTANT",
    python: true,
  },
];

function run(cmd, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    const pid = child.pid;
    let timedOut = false;
    let settled = false;
    const killTree = () => {
      if (pid === undefined) return;
      try {
        if (process.platform !== "win32") process.kill(-pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    };
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(timedOut ? 124 : code ?? 1);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, RUN_TIMEOUT_MS);
    child.on("close", (code) => finish(code));
    child.on("error", () => finish(1));
  });
}

async function main() {
  const originals = new Map();
  for (const file of new Set(MUTATIONS.map((m) => m.file))) {
    originals.set(file, await readFile(join(ROOT, file), "utf8"));
  }

  const buildCode = await run("npm", ["run", "build"], SDK_ROOT);
  if (buildCode !== 0) {
    console.error("baseline build failed", buildCode);
    process.exit(1);
  }

  let failed = 0;
  for (const mut of MUTATIONS) {
    const orig = originals.get(mut.file);
    if (!orig.includes(mut.find)) {
      console.error(`SKIP ${mut.id}: find string missing`);
      failed += 1;
      continue;
    }
    await writeFile(join(ROOT, mut.file), orig.replace(mut.find, mut.replace), "utf8");
    try {
      const pkgRoot = mut.package === "mcp" ? MCP_ROOT : SDK_ROOT;
      let b = 0;
      if (!mut.python) {
        b = await run("npm", ["run", "build"], pkgRoot);
        if (mut.package === "mcp") {
          const sb = await run("npm", ["run", "build"], SDK_ROOT);
          if (sb !== 0) {
            console.error(`BUILD_FAILED ${mut.id}: sdk build failed`);
            failed += 1;
            continue;
          }
        }
      }
      const testCwd = mut.package === "mcp" ? MCP_ROOT : SDK_ROOT;
      const t = mut.python
        ? await run("python3", ["-m", "pytest", mut.test, "-q"], join(ROOT, "packages/python-sdk"))
        : b === 0
          ? await run("node", ["--test", "--test-concurrency=2", mut.test], testCwd)
          : 1;
      if (b !== 0) {
        console.error(`BUILD_FAILED ${mut.id}: a mutant that does not build proves nothing`);
        failed += 1;
        continue;
      }
      const survived = t === 0;
      console.log(`${survived ? "SURVIVED" : "KILLED"} ${mut.id}: ${mut.what}`);
      if (survived) failed += 1;
    } finally {
      await writeFile(join(ROOT, mut.file), orig, "utf8");
    }
  }

  for (const [file, text] of originals) {
    const after = await readFile(join(ROOT, file), "utf8");
    if (after !== text) {
      console.error(`restore failed for ${file}`);
      await writeFile(join(ROOT, file), text, "utf8");
      failed += 1;
    }
  }
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});