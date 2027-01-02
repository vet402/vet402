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
    throw new Error("usage: score.ts --dir <absolute-path> --purchases <json> --anchors <json> --out <json> [--now <ms>]");
  }
  if (!dir.startsWith("/")) {
    throw new Error("--dir must be an absolute path");
  }
  const purchases = JSON.parse(readFileSync(purchasesPath, "utf8")) as unknown;
  const anchors = JSON.parse(readFileSync(anchorsPath, "utf8")) as AnchorsMap;
  if (!Array.isArray(purchases)) throw new Error("purchases must be an array");
  return { dir, purchases, anchors, out, now_ms };
}

export async function main(argv: string[]): Promise<void> {
  const { dir, purchases, anchors, out, now_ms } = parseArgs(argv);
  const report = await buildScoreReport({ purchases, anchors, dir, now_ms });
  writeFileSync(out, stableJsonStringify(report), "utf8");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv).catch((e) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  });
}