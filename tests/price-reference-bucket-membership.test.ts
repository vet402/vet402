import { test } from "node:test";
import assert from "node:assert/strict";
import {
  endpointsForPriceCohort,
  matchesBucket,
  networkMatches,
  originsExclusiveToUseBucket,
} from "@/lib/price-reference/bucket-membership";
import type { CapabilityTag } from "@/lib/discovery/capability-tags";

test("network filter omits listings without network when filter is set", () => {
  assert.equal(networkMatches(null, "eip155:8453"), false);
  assert.equal(networkMatches("eip155:8453", "eip155:8453"), true);
  assert.equal(networkMatches("eip155:1", "eip155:8453"), false);
  assert.equal(networkMatches(null, null), true);
});

test("network filter normalizes aliases the same way as asset resolution", () => {
  assert.equal(networkMatches("base", "eip155:8453"), true);
  assert.equal(networkMatches("EIP155:8453", "eip155:8453"), true);
  const tags = new Map<string, Set<CapabilityTag>>([["b1", new Set<CapabilityTag>(["weather"])]]);
  const ep = {
    id: "b1",
    resourceUrl: "https://vendor.example/v1/weather",
    description: null,
    network: "base",
  };
  const cohort = endpointsForPriceCohort([ep], "weather", tags, "eip155:8453");
  assert.equal(cohort.length, 1);
});

test("out-of-vocab tag does not drop a valid weather tag on the same listing", () => {
  const tags = new Map<string, Set<CapabilityTag>>([
    ["b1", new Set(["weather", "weathr"] as unknown as CapabilityTag[])],
  ]);
  const ep = {
    id: "b1",
    resourceUrl: "https://vendor.example/v1/weather/forecast",
    description: null,
  };
  assert.equal(matchesBucket(ep, "weather", tags), true);
  assert.equal(matchesBucket(ep, "news-feed", tags), false);
});

test("curated multi-tag includes listing when requested use_bucket is present", () => {
  const tags = new Map<string, Set<CapabilityTag>>([["d1", new Set<CapabilityTag>(["weather", "news-feed"])]]);
  const ep = {
    id: "d1",
    resourceUrl: "https://vendor.example/v1/weather/forecast",
    description: null,
  };
  assert.equal(matchesBucket(ep, "weather", tags), true);
  assert.equal(matchesBucket(ep, "news-feed", tags), true);
  assert.equal(matchesBucket(ep, "translation", tags), false);
});

test("counterexample A: operator market-data tag blocks weather inference on forecast URL", () => {
  const tags = new Map<string, Set<CapabilityTag>>([["w-tagged", new Set<CapabilityTag>(["market-data"])]]);
  const ep = {
    id: "w-tagged",
    resourceUrl: "https://vendor.example/v1/weather/forecast",
    description: null,
  };
  assert.equal(matchesBucket(ep, "weather", tags), false);
  assert.equal(matchesBucket(ep, "market-data", tags), true);
});

test("counterexample B: operator embedding tag blocks exa web-search inference", () => {
  const tags = new Map<string, Set<CapabilityTag>>([["exa-tagged", new Set<CapabilityTag>(["embedding"])]]);
  const ep = {
    id: "exa-tagged",
    resourceUrl: "https://api.vendor.example/v1/exa/search",
    description: null,
  };
  assert.equal(matchesBucket(ep, "web-search", tags), false);
  assert.equal(matchesBucket(ep, "embedding", tags), true);
});

test("high1: tag read failure disables inference (counterexample A without curated rows)", () => {
  const tags = new Map<string, Set<CapabilityTag>>();
  const ep = {
    id: "w-tagged",
    resourceUrl: "https://vendor.example/v1/weather/forecast",
    description: null,
  };
  assert.equal(matchesBucket(ep, "weather", tags, { inferUntagged: false }), false);
  assert.equal(matchesBucket(ep, "weather", tags, { inferUntagged: true }), false);
});

test("high2: price cohort keeps weather listing on mixed-origin host", () => {
  const tags = new Map<string, Set<CapabilityTag>>();
  const endpoints = [
    { id: "w1", resourceUrl: "https://shop.example/v1/weather/forecast", description: "weather" },
    { id: "t1", resourceUrl: "https://shop.example/v1/translate", description: "translation API" },
    { id: "w2", resourceUrl: "https://pure.example/v1/weather/forecast", description: "weather" },
  ];
  const cohort = endpointsForPriceCohort(endpoints, "weather", tags, null);
  assert.equal(cohort.length, 0);
  assert.equal(cohort.some((e) => e.id === "w1"), false);
  assert.equal(cohort.some((e) => e.id === "w2"), false);
  assert.equal(cohort.some((e) => e.id === "t1"), false);
});

test("originsExclusive drops hosts that also list another use bucket", () => {
  const tags = new Map<string, Set<CapabilityTag>>();
  const endpoints = [
    { id: "w1", resourceUrl: "https://mixed.example/weather", description: null },
    { id: "t1", resourceUrl: "https://mixed.example/translate", description: "translation API" },
    { id: "w2", resourceUrl: "https://pure.example/weather", description: null },
  ];
  const exclusive = originsExclusiveToUseBucket(endpoints, "weather", tags);
  assert.equal(exclusive.has("https://mixed.example"), false);
  assert.equal(exclusive.has("https://pure.example"), false);
  assert.equal(matchesBucket(endpoints[0]!, "weather", tags), false);
  assert.equal(matchesBucket(endpoints[1]!, "weather", tags), false);
});