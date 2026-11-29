import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
import { warningFor as warningForTs, withExtraWarningLines } from "../src/warning.ts";

const here = dirname(fileURLToPath(import.meta.url));
const samplesDir = join(here, "..", "demo", "sample-responses");

const browserModule = await import(pathToFileURL(join(here, "..", "demo", "warning.mjs")).href);
const { warningFor: warningForBrowser } = browserModule;

for (const name of readdirSync(samplesDir).filter((f) => f.endsWith(".json"))) {
  test(`demo warning.mjs matches src/warning.ts on ${name}`, () => {
    const sample = JSON.parse(readFileSync(join(samplesDir, name), "utf8")) as unknown;
    const a = warningForTs(sample);
    const b = warningForBrowser(sample);
    assert.deepEqual(b, a);
  });
}
// Crafted answers: the page and the CLI give the same screen, including the unsafe shapes.
test("demo warning.mjs matches src/warning.ts on crafted answers", () => {
  const base = JSON.parse(readFileSync(join(samplesDir, "allow.json"), "utf8")) as Record<string, unknown> & {
    accepts: Record<string, unknown>[];
  };
  const variants: unknown[] = [null, {}, "x"];
  const clone = () => JSON.parse(JSON.stringify(base)) as typeof base;
  let v = clone(); v.matching_accepts = [5]; variants.push(v);
  v = clone(); v.accepts = []; variants.push(v);
  v = clone(); delete v.accepts[0]!.reason_codes; variants.push(v);
  v = clone(); v.accepts[0]!.terms_match = "true"; variants.push(v);
  v = clone(); v.recommendation = "allow"; variants.push(v);
  for (const input of variants) assert.deepEqual(warningForBrowser(input), warningForTs(input));
  const { withExtraWarningLines: extraBrowser } = browserModule;
  const go = warningForTs(base);
  assert.deepEqual(extraBrowser(go, ["x"]), withExtraWarningLines(go, ["x"]));
});
