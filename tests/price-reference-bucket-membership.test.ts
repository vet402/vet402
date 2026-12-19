import { test } from "node:test";
import assert from "node:assert/strict";
import {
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

test("originsExclusive drops hosts that also list another use bucket", () => {
  const tags = new Map<string, Set<CapabilityTag>>();
  const endpoints = [
    { id: "w1", resourceUrl: "https://mixed.example/weather", description: null },
    { id: "t1", resourceUrl: "https://mixed.example/translate", description: "translation API" },
    { id: "w2", resourceUrl: "https://pure.example/weather", description: null },
  ];
  const exclusive = originsExclusiveToUseBucket(endpoints, "weather", tags);
  assert.equal(exclusive.has("https://mixed.example"), false);
  assert.equal(exclusive.has("https://pure.example"), true);
  assert.equal(matchesBucket(endpoints[0]!, "weather", tags), true);
  assert.equal(matchesBucket(endpoints[1]!, "weather", tags), false);
});