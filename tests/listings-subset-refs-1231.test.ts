import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/** 書き出した一覧だけを読む道具が、参照先を同じファイルの中で見つけられる。 */
for (const file of ["data/listings/pay-sh/openapi.json", "data/listings/openapi.json"]) {
  test(`${file}: 参照先が全部、同じファイルに在る`, () => {
    const doc = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const refs = new Set([...JSON.stringify(doc).matchAll(/"\$ref":"#\/([^"]+)"/g)].map((m) => m[1]!));
    assert.ok(refs.size > 0, "参照が1つも読めていない");
    const missing = [...refs].filter((ref) => {
      let at: unknown = doc;
      for (const part of ref.split("/")) at = (at as Record<string, unknown> | undefined)?.[part.replace(/~1/g, "/").replace(/~0/g, "~")];
      return at === undefined;
    });
    assert.deepEqual(missing, []);
  });
}
