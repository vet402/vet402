/**
 * One run of a scored forecast buyer. It connects the parts and decides nothing itself.
 * The caller brings the wallet, the network, the RPC and the anchor. This file reads no key.
 */
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { createFilePaymentJournal, safePay } from "../../packages/sdk/dist/index.js";
import { nextDayActions } from "../../packages/sdk/dist/scored-buyer/day.js";
import { scoredHistory } from "../../packages/sdk/dist/scored-buyer/history-file.js";
import { kindOf } from "../../packages/sdk/dist/scored-buyer/kind.js";
import { observeFromArchive } from "../../packages/sdk/dist/scored-buyer/observe-archive.js";
import { observeFromEcb } from "../../packages/sdk/dist/scored-buyer/observe-ecb.js";
import { forecastPayer } from "../../packages/sdk/dist/scored-buyer/pay-forecast.js";
import { paymentReader } from "../../packages/sdk/dist/scored-buyer/read-payment.js";
import { runScoredDay } from "../../packages/sdk/dist/scored-buyer/run-day.js";

const FIELDS = ["shapes", "role", "shops", "stations", "price_cap_units", "day_budget_units", "started_ms", "shares"];

function parts(config) {
  const fx = kindOf(config?.stations?.[0])?.name === "fx_reference";
  const folders = ["history_dir", "journal_dir", ...(fx ? [] : ["observations_dir"])];
  for (const key of [...folders, ...FIELDS]) if (config?.[key] === undefined) throw new Error(`config_missing_${key}`);
  for (const key of folders) if (!isAbsolute(config[key])) throw new Error(`config_not_absolute_${key}`);
  const { history_dir, journal_dir, observations_dir, shapes, ...day } = config;
  return { history_dir, journal_dir, observations_dir, shapes, day, fx };
}

/** What the next run would do. Nothing is paid, asked or written. */
export function planExample({ config, nowMs }) {
  const { history_dir, day } = parts(config);
  const { history, reviews } = scoredHistory({ folder: history_dir }).read();
  const last = reviews.at(-1);
  return nextDayActions({ config: { ...day, shares: last?.shares ?? day.shares, last_review_ms: last?.at_ms ?? day.started_ms }, history }, { nowMs: nowMs() });
}

/**
 * One run. `anchor(sha256)` says since when a public record holds that hash, or null while none does. Never answer it
 * from a clock: a forecast counts only when it was public before its day began. `fetchPublic` downloads the bank's file
 * for exchange rates. It is a plain fetch, apart from the one that pays.
 */
export async function runExample({ config, account, fetch, fetchPublic, rpc, anchor, nowMs }) {
  const { history_dir, journal_dir, observations_dir, shapes, day, fx } = parts(config);
  const given = { account, fetch, rpc, anchor, nowMs, ...(fx && { fetchPublic }) };
  for (const name of Object.keys(given)) if (!given[name]) throw new Error(`missing_${name}`);
  return runScoredDay({
    config: day,
    store: scoredHistory({ folder: history_dir }),
    deps: {
      ...forecastPayer({
        safePay,
        options: { account, fetch },
        journal: createFilePaymentJournal(journal_dir),
        readPayment: paymentReader({ rpc, nowMs }),
        role: day.role,
        shapes,
      }),
      anchor,
      observe: fx ? observeFromEcb({ fetch: fetchPublic, nowMs }) : observeFromArchive({ folder: observations_dir, nowMs }),
    },
    nowMs,
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [path, flag, ...more] = process.argv.slice(2);
  if (!path || flag !== "--plan" || more.length) {
    console.error("usage: node run-day.mjs <config.json> --plan");
    process.exit(2);
  }
  const plan = planExample({ config: JSON.parse(readFileSync(path, "utf8")), nowMs: () => Date.now() });
  console.log(JSON.stringify(plan, null, 2));
  process.exit(plan.ok ? 0 : 1);
}
