import { test } from "node:test";
import assert from "node:assert/strict";
import { pageHost } from "@/lib/api/client-referer";

const h = (o: Record<string, string>) => new Headers(o);

test("pageHost: Origin first, hostname only", () => {
  assert.equal(pageHost(h({ origin: "https://Shop.Example.com:8443", referer: "https://other.example/x" })), "shop.example.com");
});
test("pageHost: Referer when Origin is missing or null, path and query dropped", () => {
  assert.equal(pageHost(h({ referer: "https://docs.example.com/a/b?key=secret#x" })), "docs.example.com");
  assert.equal(pageHost(h({ origin: "null", referer: "https://docs.example.com/p" })), "docs.example.com");
});
test("pageHost: none, IP hosts and junk become (none)", () => {
  assert.equal(pageHost(h({})), "(none)");
  assert.equal(pageHost(h({ referer: "https://192.168.1.10/x" })), "(none)");
  assert.equal(pageHost(h({ origin: "http://[::1]:3000" })), "(none)");
  assert.equal(pageHost(h({ referer: "not a url" })), "(none)");
  assert.equal(pageHost(h({ referer: "https://a.example/" + "x".repeat(2100) })), "(none)");
});
