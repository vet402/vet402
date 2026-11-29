import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { warningFor, withExtraWarningLines } from "../src/warning.ts";

const here = dirname(fileURLToPath(import.meta.url));
const samplesDir = join(here, "..", "demo", "sample-responses");

function loadSample(name: string): unknown {
  return JSON.parse(readFileSync(join(samplesDir, name), "utf8")) as unknown;
}

test("BLOCK sample maps to stop", () => {
  const model = warningFor(loadSample("block.json"));
  assert.equal(model.level, "stop");
  assert.match(model.title, /BLOCK/);
  assert.equal(model.perAccept.length, 1);
  assert.match(model.perAccept[0]!.lines[0]!, /terms_match false \(payee_mismatch\)/);
});

test("WARN sample maps to caution, not go", () => {
  const model = warningFor(loadSample("warn.json"));
  assert.equal(model.level, "caution");
  assert.notEqual(model.level, "go");
});

test("ALLOW sample maps to go", () => {
  const model = warningFor(loadSample("allow.json"));
  assert.equal(model.level, "go");
  assert.equal(model.perAccept.length, 2);
});

test("broken presign body maps to caution", () => {
  const model = warningFor({ foo: 1 });
  assert.equal(model.level, "caution");
  assert.equal(model.perAccept.length, 0);
});

test("not_in_catalog with null recommendation stays caution", () => {
  const model = warningFor({
    resource_url: "https://api.example.com/x",
    recommendation: null,
    reason_codes: [],
    not_in_catalog: true,
    accepts: [
      {
        index: 0,
        readable: true,
        scheme: "exact",
        network: "eip155:1",
        asset: "0x",
        amount: "100",
        pay_to: "0x1",
        terms_match: null,
        reason_codes: ["resource_uncatalogued"],
      },
    ],
    matching_accepts: [],
  });
  assert.equal(model.level, "caution");
  assert.ok(model.lines.some((l) => l.includes("not in the catalog")));
});

test("mutation guard: BLOCK must not map to caution", () => {
  const block = warningFor(loadSample("block.json"));
  assert.equal(block.level, "stop", "if this fails, BLOCK no longer maps to stop in warning.ts");
});
test("ALLOW with no accept line matching the recorded terms is caution, not go", () => {
  const base = JSON.parse(readFileSync(new URL("../demo/sample-responses/allow.json", import.meta.url), "utf8")) as {
    accepts: { terms_match: boolean | null }[];
    matching_accepts: number[];
  };
  assert.equal(warningFor(base).level, "go");
  for (const a of base.accepts) a.terms_match = false;
  base.matching_accepts = [];
  assert.equal(warningFor(base).level, "caution");
});

test("extra policy lines turn a go screen into caution and keep stop as stop", () => {
  const allow = JSON.parse(readFileSync(new URL("../demo/sample-responses/allow.json", import.meta.url), "utf8"));
  const block = JSON.parse(readFileSync(new URL("../demo/sample-responses/block.json", import.meta.url), "utf8"));
  const go = warningFor(allow);
  assert.equal(go.level, "go");
  const moved = withExtraWarningLines(go, ["vet402 intent.json has no allow row on network x for accept 0."]);
  assert.equal(moved.level, "caution");
  assert.notEqual(moved.title, go.title);
  assert.equal(withExtraWarningLines(warningFor(block), ["x"]).level, "stop");
  assert.equal(withExtraWarningLines(go, []).level, "go");
});

test("go needs an accept that is both in matching_accepts and terms_match true", () => {
  const allow = () => JSON.parse(readFileSync(new URL("../demo/sample-responses/allow.json", import.meta.url), "utf8"));
  const a = allow();
  const go = warningFor(a);
  assert.equal(go.level, "go");
  assert.deepEqual(go.signAccepts, [0]);
  assert.ok(go.lines.includes("Sign only accept 0."));
  const missing = allow();
  missing.matching_accepts = [5];
  assert.equal(warningFor(missing).level, "caution", "index not in accepts");
  const empty = allow();
  empty.accepts = [];
  assert.equal(warningFor(empty).level, "caution", "no accepts");
  const mismatch = allow();
  mismatch.accepts[0].terms_match = false;
  mismatch.matching_accepts = [0];
  assert.equal(warningFor(mismatch).level, "caution", "listed but terms_match false");
});

test("an accept row with the wrong shape is an unreadable caution, not an exception", () => {
  const allow = JSON.parse(readFileSync(new URL("../demo/sample-responses/allow.json", import.meta.url), "utf8"));
  delete allow.accepts[0].reason_codes;
  const m = warningFor(allow);
  assert.equal(m.level, "caution");
  assert.match(m.title, /unreadable/);
  const strTrue = JSON.parse(readFileSync(new URL("../demo/sample-responses/allow.json", import.meta.url), "utf8"));
  strTrue.accepts[0].terms_match = "true";
  assert.equal(warningFor(strTrue).level, "caution");
  const nan = JSON.parse(readFileSync(new URL("../demo/sample-responses/allow.json", import.meta.url), "utf8"));
  nan.matching_accepts = [Number.NaN];
  assert.equal(warningFor(nan).level, "caution");
});
