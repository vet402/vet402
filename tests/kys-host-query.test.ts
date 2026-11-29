import { test } from "node:test";
import assert from "node:assert/strict";
import { parseKysHostQuery } from "@/lib/kys/host-query";

test("parseKysHostQuery rejects scheme, path, port, IP and whitespace", () => {
  assert.equal(parseKysHostQuery("https://shop.example"), null);
  assert.equal(parseKysHostQuery("shop.example/path"), null);
  assert.equal(parseKysHostQuery("shop.example:443"), null);
  assert.equal(parseKysHostQuery(" shop.example"), null);
  assert.equal(parseKysHostQuery("127.0.0.1"), null);
  assert.equal(parseKysHostQuery("::1"), null);
});

test("parseKysHostQuery normalizes host", () => {
  assert.equal(parseKysHostQuery("Shop.Example"), "shop.example");
});