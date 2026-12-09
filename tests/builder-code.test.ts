import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { builderCodeDataSuffix } from "../src/lib/chain/builder-code";

test("builder code suffix matches the ox/erc8021 Schema 0 example", () => {
  // ox の Attribution.toDataSuffix({ codes: ['baseapp', 'morpho'] }) の例の値
  assert.equal(
    builderCodeDataSuffix("baseapp,morpho"),
    "0x626173656170702c6d6f7270686f0e0080218021802180218021802180218021",
  );
});

test("builder code suffix is off when the code is unset or malformed", () => {
  assert.equal(builderCodeDataSuffix(""), undefined);
  assert.equal(builderCodeDataSuffix(undefined), undefined);
  assert.equal(builderCodeDataSuffix("Has Space"), undefined);
});

test("only vet402's own Base writes carry the suffix, never the x402 payment path", () => {
  assert.match(readFileSync("src/lib/chain/registry-hook.ts", "utf8"), /dataSuffix: builderCodeDataSuffix\(\)/);
  assert.match(readFileSync("scripts/erc8004-attest.ts", "utf8"), /dataSuffix: builderCodeDataSuffix\(\)/);
  for (const f of ["src/lib/observatory/x402-payer.ts", "src/lib/x402/base-usdc.ts"]) {
    assert.doesNotMatch(readFileSync(f, "utf8"), /builderCodeDataSuffix|dataSuffix/, f);
  }
});
