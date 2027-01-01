// Scores archived observations against forecast purchase rows (no network).
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { buildScoreReport } from "../../src/lib/forecast/score-report.js";
import { stableJsonStringify } from "../../src/lib/forecast/stable-json.js";
import type { AnchorsMap } from "../../src/lib/forecast/types.js";

function parseArgs(argv: string[]): {
  dir: string;
  purchases: unknown[];
  anchors: AnchorsMap;
  out: string;
  now_ms: number;
} {
  let dir = "";
  let purchasesPath = "";
  let anchorsPath = "";
  let out = "";
  let now_ms = Date.now();
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dir") dir = argv[++i] ?? "";
    else if (a === "--purchases") purchasesPath = argv[++i] ?? "";
    else if (a === "--anchors") anchorsPath = argv[++i] ?? "";
    else if (a === "--out") out = argv[++i] ?? "";
    else if (a === "--now") {
      const n = Number(argv[++i]);
      if (Number.isInteger(n)) now_ms = n;
    }
  }
  if (!dir || !purchasesPath || !anchorsPath || !out) {
    throw new Error("usage: score.ts --dir <path> --purchases <json> --anchors <json> --out <json> [--now <ms>]");
  }
  const purchases = JSON.parse(readFileSync(purchasesPath, "utf8")) as unknown;
  const anchors = JSON.parse(readFileSync(anchorsPath, "utf8")) as AnchorsMap;
  if (!Array.isArray(purchases)) throw new Error("purchases must be an array");
  return { dir, purchases, anchors, out, now_ms };
}

export function main(argv: string[]): void {
  const { dir, purchases, anchors, out, now_ms } = parseArgs(argv);
  const report = buildScoreReport({ purchases, anchors, dir, now_ms, readText: (path) => readFileSync(path, "utf8") });
  writeFileSync(out, stableJsonStringify(report), "utf8");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv);
}